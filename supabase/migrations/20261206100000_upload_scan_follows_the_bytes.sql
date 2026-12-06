-- A scan verdict is for the bytes that were scanned.
--
-- upload_scans is keyed by bucket and path. Until now the quarantine trigger only made an entry for a path it
-- had not seen (`on conflict do nothing`) and only ran on INSERT, so:
--   * a file removed and stored again under the same path kept the old entry's verdict, and
--   * a file replaced in place (its row updated to a new version) was never entered for a scan at all.
-- Either way an old `clean` could cover bytes nobody had scanned, and in a bucket whose mode is `enforce` the
-- read gate would then pass them.
--
-- Now: whenever bytes arrive under a path (a new row, or a row given a new version), an existing entry is put
-- back to `pending` and its scan details are cleared. What the entry says about who the file belongs to
-- (tenant_id, submission_id, declared_type) is kept: that is about the path, not the bytes.

create or replace function public.tg_storage_object_quarantine()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public', 'pg_catalog'
as $function$
declare
  v_mode text; v_url text; v_key text; v_ext text; v_tenant uuid; v_head text;
begin
  select mode into v_mode from public.upload_scan_policy where bucket = new.bucket_id;
  if v_mode is null or v_mode = 'off' then return new; end if;

  v_ext := lower(nullif(substring(new.name from '\.([A-Za-z0-9]+)$'), ''));

  -- Most buckets key objects as '{tenant_id}/...'.
  v_head := split_part(new.name, '/', 1);
  begin
    if v_head ~ '^[0-9a-fA-F-]{36}$' then
      select id into v_tenant from public.tenants where id = v_head::uuid;
    end if;
  exception when others then v_tenant := null;
  end;

  -- Otherwise fall back to whoever uploaded it.
  if v_tenant is null and new.owner is not null then
    select p.tenant_id into v_tenant from public.profiles p where p.id = new.owner;
  end if;

  insert into public.upload_scans as s (bucket, path, tenant_id, declared_type, scan_status, created_at)
  values (new.bucket_id, new.name, v_tenant, v_ext, 'pending', now())
  on conflict (bucket, path) do update
     set scan_status = 'pending', scan_engine = null, scan_detail = null, detected_type = null,
         sha256 = null, size_bytes = null, scanned_at = null
   where s.scan_status <> 'pending';

  -- Fire-and-forget. A scanner that is down must not block the upload: the read gate already refuses
  -- anything that is not 'clean', and the sweeper retries. Failing the INSERT would lose the file
  -- rather than quarantine it.
  begin
    select decrypted_secret into v_url from vault.decrypted_secrets where name = 'supabase_url';
    select decrypted_secret into v_key from vault.decrypted_secrets where name = 'service_role_key';
    if v_url is not null and v_key is not null then
      perform net.http_post(
        url := v_url || '/functions/v1/scan-upload',
        body := jsonb_build_object('bucket', new.bucket_id, 'path', new.name),
        headers := jsonb_build_object('Content-Type','application/json',
                                      'Authorization','Bearer ' || v_key));
    end if;
  exception when others then null;
  end;

  return new;
end $function$;

-- The same when a stored file is given new bytes in place.
drop trigger if exists trg_storage_object_requarantine on storage.objects;
create trigger trg_storage_object_requarantine
  after update of version on storage.objects
  for each row
  when (old.version is distinct from new.version)
  execute function public.tg_storage_object_quarantine();

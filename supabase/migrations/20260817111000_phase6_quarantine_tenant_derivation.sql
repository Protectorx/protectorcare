-- upload_scans.tenant_id was NOT NULL because the only writer (submit-form) always knew the tenant.
-- Now that coverage hangs off storage.objects, the writer often does NOT: a service-role write, an
-- offline replay, or any path whose object key is not tenant-prefixed. Refusing to record a scan row
-- in those cases would mean the least attributable files — exactly the ones most worth scanning —
-- are the ones that silently skip quarantine.
--
-- So tenancy becomes best-effort and the quarantine record becomes unconditional. Attribution is
-- derived from the object key's leading segment, then from the uploader's profile.
alter table public.upload_scans alter column tenant_id drop not null;

comment on column public.upload_scans.tenant_id is
  'Best-effort attribution. NULL means the object key was not tenant-prefixed and the uploader could '
  'not be resolved — the scan still happens, because an unattributable upload is the last thing that '
  'should escape quarantine.';

create or replace function public.tg_storage_object_quarantine()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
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

  insert into public.upload_scans (bucket, path, tenant_id, declared_type, scan_status, created_at)
  values (new.bucket_id, new.name, v_tenant, v_ext, 'pending', now())
  on conflict (bucket, path) do nothing;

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
end $$;

-- The hardening migration's removal trigger could abort the very write it exists to protect.
--
-- audit_logs.tenant_id is NOT NULL, but upload_scans.tenant_id is deliberately nullable
-- (20260817111000): an unattributable upload must still be scanned. So for an infected object in a
-- public bucket whose scan row has no tenant, the audit insert raised NOT NULL, which — because this
-- is an AFTER trigger — rolled back the object deletion AND scan-upload's own verdict write. The
-- scan row stayed 'pending', the infected file stayed CDN-served, and nothing was logged. The
-- backstop failed on exactly the least attributable upload, the one most worth stopping.
--
-- Same lesson as 20260628002100 (tg_audit_row): a trigger that rides on another write must never
-- abort it. The delete and the audit insert are now guarded independently — the 'infected' verdict
-- on upload_scans is the primary durable record and nothing may roll it back.
create or replace function public.tg_remove_infected_public_object()
returns trigger language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_public boolean;
begin
  if new.scan_status <> 'infected' then return new; end if;
  if coalesce(old.scan_status::text,'') = 'infected' then return new; end if;
  select b.public into v_public from storage.buckets b where b.id = new.bucket;
  if not coalesce(v_public,false) then return new; end if;

  begin
    delete from storage.objects where bucket_id = new.bucket and name = new.path;
  exception when others then
    raise warning 'infected public object %/% could NOT be removed: % %',
      new.bucket, new.path, sqlerrm, sqlstate;
  end;

  -- Best-effort: an unattributed infected object (tenant_id null) cannot satisfy audit_logs'
  -- NOT NULL tenant_id, and the upload_scans row itself (status/engine/detail) is the record
  -- that must survive regardless.
  begin
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    values (new.tenant_id, null, 'infected_public_object_removed', 'storage_object', null,
            jsonb_build_object('bucket', new.bucket, 'path', new.path,
                               'engine', new.scan_engine, 'detail', new.scan_detail,
                               'why', 'a public bucket is served by CDN without RLS, so the read gate cannot bind — removal is the only enforcement'));
  exception when others then
    raise warning 'removed infected public object %/% but the audit insert failed: % %',
      new.bucket, new.path, sqlerrm, sqlstate;
  end;
  return new;
end $$;

do $$
begin
  if position('exception when others' in
       lower(pg_get_functiondef('public.tg_remove_infected_public_object()'::regprocedure))) = 0 then
    raise exception 'the infected-removal trigger is not exception-safe';
  end if;
  if not exists (select 1 from pg_trigger t join pg_class c on c.oid=t.tgrelid
                  where c.relname='upload_scans' and t.tgname='trg_remove_infected_public_object') then
    raise exception 'the infected-public-object removal trigger is missing';
  end if;
end $$;

-- E2E #17: PRTCAS → Form submissions → "Release (manual review)" of a public reimbursement receipt
-- always failed with "Couldn't release the file." (23502: null value in column tenant_id of relation
-- audit_logs).
--
-- Cause: two writers race for the same upload_scans row. Since 20260817110000 the storage trigger
-- (tg_storage_object_quarantine) records every new intake-uploads object first — and for a public
-- submit-form upload it cannot attribute it: the key is 'claims/{submission}/…' (not tenant-prefixed)
-- and the service-role upload has no owner. submit-form's own insert of the attributed row then hit
-- the (bucket, path) primary key and failed unchecked, so tenant_id AND submission_id stayed NULL.
-- release_quarantined_upload() wrote audit_logs.tenant_id from that NULL.
--
-- Fix:
--   1. release_quarantined_upload() derives the tenant: the scan row's own tenant, else the form
--      submission it belongs to (submission_id, or for intake-uploads the submission id in the key),
--      else — intake-uploads holds only platform-level public submissions — the PRTCAS platform
--      tenant. Authorisation uses that tenant (platform_admin, or a company_admin of it), the scan row
--      is repaired with the derived attribution, and the audit row is always written against a tenant
--      (an unattributable object elsewhere is recorded against the platform tenant whose admin
--      released it). If no tenant can be found at all, the release refuses with a clear message
--      instead of failing on a constraint.
--   2. Existing intake-uploads scan rows are re-attributed from their submission.
--   3. submit-form (edge function, same change) now upserts the attribution onto the trigger's row
--      instead of a blind insert, and logs a failure instead of ignoring it.

-- ── attribution of a scan row ─────────────────────────────────────────────────────────────────────
create or replace function public._upload_scan_submission(_bucket text, _path text, _submission uuid)
returns uuid
language sql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
  -- intake-uploads keys are '{ndis-intake|claims}/{submission id}/{random}.{ext}' (submit-form).
  select coalesce(
    _submission,
    case when _bucket = 'intake-uploads'
          and split_part(_path, '/', 2) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
         then (select fs.id from public.form_submissions fs where fs.id = split_part(_path, '/', 2)::uuid)
    end);
$$;
revoke all on function public._upload_scan_submission(text, text, uuid) from public, anon, authenticated;

comment on function public._upload_scan_submission(text, text, uuid) is
  'E2E #17: the form submission an upload belongs to — the recorded submission_id, else (intake-uploads) the submission id in the object key, when that submission exists.';

create or replace function public._upload_scan_tenant(_bucket text, _path text, _tenant uuid, _submission uuid)
returns uuid
language sql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
  select coalesce(
    _tenant,
    (select fs.tenant_id from public.form_submissions fs
      where fs.id = public._upload_scan_submission(_bucket, _path, _submission)),
    -- intake-uploads holds only platform-level public submissions (claims, NDIS intake): PRTCAS.
    case when _bucket = 'intake-uploads' then public._prtcas_tenant_id() end);
$$;
revoke all on function public._upload_scan_tenant(text, text, uuid, uuid) from public, anon, authenticated;

comment on function public._upload_scan_tenant(text, text, uuid, uuid) is
  'E2E #17: the tenant an upload belongs to — the scan row''s own tenant, else its form submission''s tenant, else (intake-uploads, platform-level public submissions only) the PRTCAS platform tenant. NULL when none applies.';

-- ── manual release ────────────────────────────────────────────────────────────────────────────────
-- Latest definition: 20260726160000. Changed: the tenant is derived (above) for the authorisation
-- check, the scan row's attribution and the audit row; search_path also pins pg_catalog.
create or replace function public.release_quarantined_upload(_bucket text, _path text)
returns void
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  v_row public.upload_scans;
  v_submission uuid;
  v_tenant uuid;        -- the tenant the file belongs to (NULL when it cannot be attributed)
  v_audit_tenant uuid;  -- the tenant the release is recorded against
begin
  select * into v_row from public.upload_scans where bucket = _bucket and path = _path;
  if v_row.path is null then raise exception 'not found'; end if;
  v_submission := public._upload_scan_submission(_bucket, _path, v_row.submission_id);
  v_tenant := public._upload_scan_tenant(_bucket, _path, v_row.tenant_id, v_row.submission_id);
  if not (public.has_role(v_uid, 'platform_admin'::app_role)
          or (v_tenant is not null
              and v_tenant = public.get_user_tenant_id(v_uid)
              and public.has_role(v_uid, 'company_admin'::app_role))) then
    raise exception 'forbidden';
  end if;
  if v_row.scan_status = 'infected' then
    raise exception 'cannot release an infected file';
  end if;
  -- An object nobody can attribute is released by a platform admin: record it against the platform.
  v_audit_tenant := coalesce(v_tenant, public._prtcas_tenant_id());
  if v_audit_tenant is null then
    raise exception 'cannot record this release: the file has no tenant and no platform tenant is configured';
  end if;

  update public.upload_scans
     set scan_status   = 'clean',
         scan_engine   = 'manual_release:' || coalesce(v_uid::text, 'unknown'),
         scan_detail   = 'released after manual review',
         scanned_at    = now(),
         tenant_id     = coalesce(tenant_id, v_tenant),
         submission_id = coalesce(submission_id, v_submission)
   where bucket = _bucket and path = _path;

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (v_audit_tenant, v_uid, 'upload_quarantine_manual_release', 'upload_scans', coalesce(v_row.submission_id, v_submission),
          jsonb_build_object('bucket', _bucket, 'path', _path, 'prev_status', v_row.scan_status,
                             'attributed_tenant', v_tenant));
end;
$$;
revoke all on function public.release_quarantined_upload(text, text) from public, anon;
grant execute on function public.release_quarantined_upload(text, text) to authenticated;

-- ── repair existing intake-uploads rows ───────────────────────────────────────────────────────────
update public.upload_scans s
   set tenant_id     = coalesce(s.tenant_id, fs.tenant_id),
       submission_id = coalesce(s.submission_id, fs.id)
  from public.form_submissions fs
 where s.bucket = 'intake-uploads'
   and (s.tenant_id is null or s.submission_id is null)
   and split_part(s.path, '/', 2) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
   and fs.id = split_part(s.path, '/', 2)::uuid;

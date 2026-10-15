-- WORKER APP → Profile → Other documents: the worker uploads a document from the phone (driver
-- licence, car insurance, rego, visa, signed contract, anything else) — Worker.dc.html docs.canUpload.
--
-- * The file goes up through the worker-mobile-document-upload edge function (PIN-session checked,
--   PDF / JPG / PNG only, 10 MB, magic bytes checked) into the private compliance-docs bucket under
--   {tenant}/{employee}/worker-uploads/…, the bucket print-document already signs document_compliance
--   files from. The storage quarantine trigger (20260817110000) queues every object for the AV scan.
-- * worker_mobile_add_document (service role only, so a worker can't point a row at someone else's
--   file) records the document_compliance row as 'pending_review', never blocking shifts, and tells
--   the managers. A manager opens it from the employee file and ticks it off
--   (verify_document_compliance), which makes it 'valid'.
-- * worker_mobile_get_profile now returns each document's id, whether it has a file, whether it
--   was checked and the scan state, so the phone can say "Awaiting manager check" honestly.

alter table public.document_compliance
  add column if not exists source text,
  add column if not exists ai_read jsonb,
  add column if not exists ai_read_at timestamptz,
  add column if not exists file_type text,
  add column if not exists file_size integer;

comment on column public.document_compliance.source is
  'Who put the row here: null = staff (web), ''worker_mobile'' = the worker from the phone app.';

-- Document kinds a worker may file from the phone. Screening, police checks and qualifications have
-- their own flows (screening_records, employee_qualifications) and are deliberately not here.
create or replace function public._worker_document_types()
returns text[] language sql immutable set search_path to 'public', 'pg_catalog' as $$
  select array['drivers_licence', 'car_insurance', 'vehicle_registration', 'visa', 'employment_contract', 'other']::text[];
$$;
revoke all on function public._worker_document_types() from public, anon;
grant execute on function public._worker_document_types() to authenticated, service_role;

create or replace function public.worker_mobile_add_document(
  _session_token text, _document_type text, _document_name text, _file_path text,
  _file_type text, _file_size integer, _issued_date date default null, _expiry_date date default null,
  _ai_read jsonb default null
) returns uuid language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare _session record; v_id uuid; v_today date; v_name text := btrim(coalesce(_document_name, '')); v_exp date; v_iss date;
        v_who text;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  if _document_type is null or not (_document_type = any (public._worker_document_types())) then raise exception 'invalid_document_type'; end if;
  if length(v_name) < 2 or length(v_name) > 120 then raise exception 'invalid_document_name'; end if;
  if _file_type is null or _file_type not in ('application/pdf', 'image/jpeg', 'image/png') then raise exception 'invalid_file_type'; end if;
  if _file_size is null or _file_size <= 0 or _file_size > 10 * 1024 * 1024 then raise exception 'invalid_file_size'; end if;
  -- The file must be this worker's own upload, already in storage.
  if _file_path is null or position('..' in _file_path) > 0
     or _file_path not like (_session.tenant_id::text || '/' || _session.employee_id::text || '/worker-uploads/%') then
    raise exception 'invalid_file_path';
  end if;
  if not exists (select 1 from storage.objects o where o.bucket_id = 'compliance-docs' and o.name = _file_path) then
    raise exception 'file_not_uploaded';
  end if;
  if exists (select 1 from public.document_compliance d where d.file_path = _file_path) then raise exception 'file_already_filed'; end if;

  v_today := (now() at time zone public.tenant_tz(_session.tenant_id))::date;
  -- Dates the worker typed win; the AI read only fills what they left blank.
  v_exp := _expiry_date;
  v_iss := _issued_date;
  if v_exp is null then begin v_exp := nullif(_ai_read->>'expiry_date', '')::date; exception when others then v_exp := null; end; end if;
  if v_iss is null then begin v_iss := nullif(_ai_read->>'issue_date', '')::date; exception when others then v_iss := null; end; end if;
  if v_exp is not null and (v_exp < v_today - 3650 or v_exp > v_today + 36500) then
    if _expiry_date is not null then raise exception 'invalid_expiry'; end if;
    v_exp := null;
  end if;
  if v_iss is not null and (v_iss > v_today + 1 or v_iss < v_today - 36500) then
    if _issued_date is not null then raise exception 'invalid_issue_date'; end if;
    v_iss := null;
  end if;

  insert into public.document_compliance (tenant_id, employee_id, document_type, document_name, issued_date, expiry_date,
                                          file_path, status, blocks_shifts, source, ai_read, ai_read_at, file_type, file_size)
  values (_session.tenant_id, _session.employee_id, _document_type, v_name, v_iss, v_exp,
          _file_path, 'pending_review', false, 'worker_mobile', _ai_read, case when _ai_read is not null then now() end,
          _file_type, _file_size)
  returning id into v_id;

  select full_name into v_who from public.employees where id = _session.employee_id;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (_session.tenant_id, (select user_id from public.employees where id = _session.employee_id), 'worker_document_uploaded',
          'document_compliance', v_id, jsonb_build_object('type', _document_type, 'name', v_name, 'expiry_date', v_exp,
          'file_type', _file_type, 'file_size', _file_size, 'via', 'worker_mobile', 'ai_read', _ai_read is not null));
  perform public._notify_tenant_managers(_session.tenant_id, 'Document uploaded',
    coalesce(v_who, 'A worker') || ' uploaded ' || v_name
      || coalesce(' (expires ' || to_char(v_exp, 'DD Mon YYYY') || ')', '') || ' — check it and tick it off.',
    'info', '/hr/employees/' || _session.employee_id || '?tab=documents');
  return v_id;
end $$;
revoke all on function public.worker_mobile_add_document(text, text, text, text, text, integer, date, date, jsonb) from public, anon, authenticated;
grant execute on function public.worker_mobile_add_document(text, text, text, text, text, integer, date, date, jsonb) to service_role;

-- Manager tick-off of a document's details. A worker's upload becomes 'valid' only here.
create or replace function public.verify_document_compliance(_document_id uuid)
returns jsonb language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare d record; v_uid uuid := auth.uid();
begin
  select * into d from public.document_compliance where id = _document_id;
  if d.id is null or v_uid is null or d.tenant_id is distinct from public.get_user_tenant_id(v_uid) or not public.is_tenant_staff(v_uid) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  update public.document_compliance
     set verified_by = v_uid, verified_at = now(),
         status = case when status = 'pending_review' then 'valid' else status end,
         updated_at = now()
   where id = d.id;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
  values (d.tenant_id, v_uid, 'document_verified', 'document_compliance', d.id,
          jsonb_build_object('status', d.status), jsonb_build_object('expiry_date', d.expiry_date, 'ai_read', d.ai_read));
  return jsonb_build_object('id', d.id, 'status', case when d.status = 'pending_review' then 'valid' else d.status end, 'verified', true);
end $$;
revoke all on function public.verify_document_compliance(uuid) from public, anon;
grant execute on function public.verify_document_compliance(uuid) to authenticated;

-- Same employee file as 20260927200000, VOLATILE (it validates the phone session, which writes), and
-- the documents carry id / has_file / verified / source / scan so the phone can show their state.
create or replace function public.worker_mobile_get_profile(_session_token text)
returns jsonb language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare _session record; e record; m record; v_today date; v_super numeric; v_programs jsonb; v_quals jsonb; v_docs jsonb;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  v_today := (now() at time zone public.tenant_tz(_session.tenant_id))::date;
  select * into e from public.employees where id = _session.employee_id;
  select classification_level, pay_point, employment_type into m from public.schads_worker_mapping
   where employee_id = e.id and status = 'confirmed' order by updated_at desc limit 1;

  select coalesce(jsonb_agg(distinct case c.segment when 'aged_care' then 'Aged Care' when 'childcare' then 'Early Learning' else 'NDIS' end), '[]'::jsonb)
    into v_programs
    from public.client_shifts s join public.clients c on c.id = s.client_id
   where s.employee_id = e.id and s.shift_date >= v_today - 183;

  select coalesce((pe.breakdown_json->>'superRate')::numeric, 0.12) into v_super
    from public.payroll_entries pe join public.payroll_runs pr on pr.id = pe.payroll_run_id
   where pe.employee_id = e.id and pr.approved_at is not null order by pr.period_end desc limit 1;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', q.id, 'type', q.qualification_type::text, 'number', q.qualification_number,
           'issue_date', q.issue_date, 'expiry_date', q.expiry_date, 'has_file', q.document_url is not null,
           'days', case when q.expiry_date is not null then q.expiry_date - v_today end,
           'ai_read', q.ai_read, 'verified', q.verified_at is not null)
         order by q.expiry_date nulls last), '[]'::jsonb)
    into v_quals
    from public.employee_qualifications q where q.employee_id = e.id and q.deleted_at is null;

  select coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'name', d.document_name, 'type', d.document_type, 'expiry_date', d.expiry_date,
           'issued_date', d.issued_date, 'status', d.status, 'verified', d.verified_at is not null,
           'has_file', d.file_path is not null, 'source', d.source, 'uploaded_at', d.created_at,
           'scan', (select s.scan_status from public.upload_scans s where s.bucket = 'compliance-docs' and s.path = d.file_path))
         order by d.created_at desc, d.document_name), '[]'::jsonb)
    into v_docs
    from public.document_compliance d where d.employee_id = e.id;

  return jsonb_build_object(
    'full_name', e.full_name, 'job_position', e.position, 'address', e.address,
    'date_of_birth', e.date_of_birth, 'phone', e.phone, 'email', e.email,
    'employment_type', coalesce(m.employment_type, e.schads_employment_type),
    'schads', case when m.classification_level is not null then 'SCHADS L' || m.classification_level || coalesce('.' || m.pay_point, '') end,
    'programs', v_programs,
    'bank_bsb', e.bank_bsb, 'bank_mask', e.bank_account_number_mask, 'bank_name', e.bank_account_name,
    'super_fund', e.super_fund_name, 'super_usi_mask', e.super_usi_mask, 'super_member_mask', e.super_member_number_mask,
    'employer_super', coalesce(v_super, 0.12), 'voluntary_super_pct', coalesce(e.voluntary_super_pct, 0),
    'emergency', jsonb_strip_nulls(jsonb_build_object('name', e.emergency_contact_name, 'phone', e.emergency_contact_phone,
                   'relationship', e.emergency_contact_relationship)),
    'qualifications', v_quals, 'documents', v_docs, 'today', v_today);
end; $$;
revoke all on function public.worker_mobile_get_profile(text) from public;
grant execute on function public.worker_mobile_get_profile(text) to anon, authenticated;

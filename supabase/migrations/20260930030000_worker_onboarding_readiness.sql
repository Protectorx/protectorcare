-- Worker gaps: welcome → onboarding → first-shift readiness, end to end.
--
-- What was missing (see the PR for the full audit):
--   1. No tax file number declaration anywhere. Payroll withheld every worker as an Australian
--      resident claiming the tax-free threshold, whatever their situation, and there was nowhere
--      for a worker (phone or web) or a manager (paper form) to record one.
--   2. A worker who onboarded from the phone invite never reached Onboarding approvals: only the
--      web portal set onboarding_status = 'submitted'. Because rostering suggestions, capacity and
--      the screening gate only consider 'approved' workers, phone-onboarded workers were invisible.
--      Managers were never notified of a web submission either, and "changes requested" told
--      nobody.
--   3. No readiness view: nothing told a new worker (or their manager) what was still missing
--      before a first shift — PIN, details, emergency contact, bank, tax, screening, approval.
--   4. Phone workers could not add an emergency contact or address (web workers could), and could
--      only upload against qualifications a manager had already created.
--   5. Recruitment → HR hand-over ran in the browser after the stage update, matched existing
--      employees by name, swallowed failures (console only) and never linked the applicant to the
--      employee, so the invite could not follow. Applicants (candidate PII) were readable by every
--      tenant member, workers included.

-- ─────────────────────────────────────────────────────────────────────────────────────────────
-- 1. Tax file number declarations
-- ─────────────────────────────────────────────────────────────────────────────────────────────
create table if not exists public.employee_tax_declarations (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  employee_id uuid not null references public.employees(id) on delete cascade,
  -- provided: a TFN is on file · applied: applied for one (28 days, then no-TFN withholding)
  -- under_18 / pensioner: ATO exemptions · not_provided: declined to quote (no-TFN withholding)
  tfn_status text not null check (tfn_status in ('provided', 'applied', 'under_18', 'pensioner', 'not_provided')),
  tfn_enc bytea,
  tfn_mask text,
  residency text not null check (residency in ('resident', 'foreign', 'working_holiday')),
  claims_tax_free_threshold boolean not null,
  has_study_loan boolean not null default false,
  signed_name text not null check (length(btrim(signed_name)) >= 2),
  declared_at timestamptz not null default now(),
  -- When a TFN was first declared as applied-for. Carried forward while the worker keeps declaring
  -- 'applied', so re-signing the form can't restart the ATO's 28-day window.
  tfn_applied_at timestamptz,
  source text not null check (source in ('worker_mobile', 'worker_web', 'staff_paper')),
  recorded_by uuid,
  superseded_at timestamptz,
  created_at timestamptz not null default now(),
  constraint etd_tfn_only_when_provided check ((tfn_status = 'provided') = (tfn_enc is not null)),
  constraint etd_foreign_no_threshold check (residency = 'resident' or not claims_tax_free_threshold)
);
create unique index if not exists etd_one_current on public.employee_tax_declarations(employee_id) where superseded_at is null;
create index if not exists etd_tenant on public.employee_tax_declarations(tenant_id);

alter table public.employee_tax_declarations enable row level security;
-- Reads: tenant staff only (payroll needs the flags). The worker reads their own through the RPCs,
-- which return the mask only. There are no write policies: every write goes through the RPCs below.
drop policy if exists etd_staff_read on public.employee_tax_declarations;
create policy etd_staff_read on public.employee_tax_declarations for select to authenticated
  using (public.is_tenant_staff(auth.uid()) and tenant_id = public.get_user_tenant_id(auth.uid()));
drop policy if exists staff_write_etd_block on public.employee_tax_declarations;
create policy staff_write_etd_block on public.employee_tax_declarations as restrictive for all to authenticated
  using (public.is_tenant_staff(auth.uid())) with check (false);
revoke all on public.employee_tax_declarations from anon, authenticated;
-- The ciphertext never leaves the database: grant the readable columns only.
grant select (id, tenant_id, employee_id, tfn_status, tfn_mask, residency, claims_tax_free_threshold, has_study_loan,
              signed_name, declared_at, tfn_applied_at, source, recorded_by, superseded_at, created_at)
  on public.employee_tax_declarations to authenticated;

select public._attach_auditor_write_block();

-- ATO TFN check digit: 9-digit weights 1,4,3,7,5,8,6,9,10; legacy 8-digit weights 10,7,8,4,6,3,5,1.
create or replace function public._tfn_valid(_tfn text)
returns boolean language plpgsql immutable set search_path to 'pg_catalog' as $$
declare d text := regexp_replace(coalesce(_tfn, ''), '[\s-]', '', 'g'); w int[]; s int := 0; i int;
begin
  if d !~ '^\d{8,9}$' then return false; end if;
  -- The ATO's placeholder codes are statuses, not numbers.
  if d in ('000000000', '111111111', '333333333', '444444444', '987654321') then return false; end if;
  w := case length(d) when 9 then array[1,4,3,7,5,8,6,9,10] else array[10,7,8,4,6,3,5,1] end;
  for i in 1..length(d) loop s := s + substr(d, i, 1)::int * w[i]; end loop;
  return s % 11 = 0;
end $$;

-- Shared writer: validates, supersedes the current declaration, stores the TFN encrypted.
create or replace function public._record_tax_declaration(
  _tenant uuid, _employee uuid, _tfn text, _tfn_status text, _residency text, _claims_threshold boolean,
  _study_loan boolean, _signed_name text, _source text, _recorded_by uuid
) returns jsonb language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare v_digits text := regexp_replace(coalesce(_tfn, ''), '[\s-]', '', 'g'); v_id uuid; v_mask text; v_applied_at timestamptz;
begin
  if _tfn_status not in ('provided', 'applied', 'under_18', 'pensioner', 'not_provided') then raise exception 'invalid_tfn_status'; end if;
  if _residency not in ('resident', 'foreign', 'working_holiday') then raise exception 'invalid_residency'; end if;
  if _claims_threshold is null then raise exception 'threshold_answer_required'; end if;
  if _residency <> 'resident' and _claims_threshold then raise exception 'threshold_residents_only'; end if;
  if length(btrim(coalesce(_signed_name, ''))) < 2 then raise exception 'signature_required'; end if;
  if _tfn_status = 'provided' then
    if not public._tfn_valid(v_digits) then raise exception 'invalid_tfn'; end if;
    v_mask := '••• ••• ' || right(v_digits, 3);
  elsif v_digits <> '' then
    raise exception 'tfn_given_with_exemption';
  end if;

  if _tfn_status = 'applied' then
    select case when d.tfn_status = 'applied' then coalesce(d.tfn_applied_at, d.declared_at) end into v_applied_at
      from public.employee_tax_declarations d where d.employee_id = _employee and d.superseded_at is null;
    v_applied_at := coalesce(v_applied_at, now());
  end if;
  update public.employee_tax_declarations set superseded_at = now()
   where employee_id = _employee and superseded_at is null;
  insert into public.employee_tax_declarations
    (tenant_id, employee_id, tfn_status, tfn_enc, tfn_mask, residency, claims_tax_free_threshold, has_study_loan,
     signed_name, source, recorded_by, tfn_applied_at)
  values (_tenant, _employee, _tfn_status,
          case when _tfn_status = 'provided' then pgp_sym_encrypt(v_digits, public._pii_key()) end, v_mask,
          _residency, _claims_threshold, coalesce(_study_loan, false), btrim(_signed_name), _source, _recorded_by, v_applied_at)
  returning id into v_id;
  -- Audit without the number.
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (_tenant, _recorded_by, 'tax_declaration_recorded', 'employee', _employee,
          jsonb_build_object('declaration_id', v_id, 'tfn_status', _tfn_status, 'residency', _residency,
                             'claims_tax_free_threshold', _claims_threshold, 'has_study_loan', coalesce(_study_loan, false), 'source', _source));
  return public._tax_declaration_json(_employee);
end $$;
revoke all on function public._record_tax_declaration(uuid, uuid, text, text, text, boolean, boolean, text, text, uuid) from public, anon, authenticated;

create or replace function public._tax_declaration_json(_employee uuid)
returns jsonb language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select jsonb_build_object('tfn_status', d.tfn_status, 'tfn_mask', d.tfn_mask, 'residency', d.residency,
           'claims_tax_free_threshold', d.claims_tax_free_threshold, 'has_study_loan', d.has_study_loan,
           'signed_name', d.signed_name, 'declared_at', d.declared_at, 'tfn_applied_at', d.tfn_applied_at, 'source', d.source)
    from public.employee_tax_declarations d
   where d.employee_id = _employee and d.superseded_at is null
$$;
revoke all on function public._tax_declaration_json(uuid) from public, anon, authenticated;

-- Phone
create or replace function public.worker_mobile_get_tax_declaration(_session_token text)
returns jsonb language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare _session record;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  return public._tax_declaration_json(_session.employee_id);
end $$;
revoke all on function public.worker_mobile_get_tax_declaration(text) from public;
grant execute on function public.worker_mobile_get_tax_declaration(text) to anon, authenticated;

create or replace function public.worker_mobile_submit_tax_declaration(
  _session_token text, _tfn text, _tfn_status text, _residency text, _claims_threshold boolean,
  _study_loan boolean, _signed_name text
) returns jsonb language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare _session record;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  return public._record_tax_declaration(_session.tenant_id, _session.employee_id, _tfn, _tfn_status, _residency,
    _claims_threshold, _study_loan, _signed_name, 'worker_mobile',
    (select user_id from public.employees where id = _session.employee_id));
end $$;
revoke all on function public.worker_mobile_submit_tax_declaration(text, text, text, text, boolean, boolean, text) from public;
grant execute on function public.worker_mobile_submit_tax_declaration(text, text, text, text, boolean, boolean, text) to anon, authenticated;

-- Web worker portal (signed in; their own employee record)
create or replace function public.get_my_tax_declaration()
returns jsonb language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_emp uuid := public.my_employee_id();
begin
  if v_emp is null then raise exception 'not_a_worker'; end if;
  return public._tax_declaration_json(v_emp);
end $$;
revoke all on function public.get_my_tax_declaration() from public, anon;
grant execute on function public.get_my_tax_declaration() to authenticated;

create or replace function public.submit_my_tax_declaration(
  _tfn text, _tfn_status text, _residency text, _claims_threshold boolean, _study_loan boolean, _signed_name text
) returns jsonb language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare v_emp uuid := public.my_employee_id(); v_tenant uuid;
begin
  if v_emp is null then raise exception 'not_a_worker'; end if;
  select tenant_id into v_tenant from public.employees where id = v_emp;
  return public._record_tax_declaration(v_tenant, v_emp, _tfn, _tfn_status, _residency, _claims_threshold,
    _study_loan, _signed_name, 'worker_web', auth.uid());
end $$;
revoke all on function public.submit_my_tax_declaration(text, text, text, boolean, boolean, text) from public, anon;
grant execute on function public.submit_my_tax_declaration(text, text, text, boolean, boolean, text) to authenticated;

-- Staff: record a paper TFN declaration handed in by the worker.
create or replace function public.staff_record_tax_declaration(
  _employee_id uuid, _tfn text, _tfn_status text, _residency text, _claims_threshold boolean, _study_loan boolean, _signed_name text
) returns jsonb language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare e record;
begin
  select id, tenant_id into e from public.employees where id = _employee_id and deleted_at is null;
  if e.id is null or not public.is_tenant_staff(auth.uid()) or e.tenant_id is distinct from public.get_user_tenant_id(auth.uid()) then
    raise exception 'not allowed';
  end if;
  return public._record_tax_declaration(e.tenant_id, e.id, _tfn, _tfn_status, _residency, _claims_threshold,
    _study_loan, _signed_name, 'staff_paper', auth.uid());
end $$;
revoke all on function public.staff_record_tax_declaration(uuid, text, text, text, boolean, boolean, text) from public, anon;
grant execute on function public.staff_record_tax_declaration(uuid, text, text, text, boolean, boolean, text) to authenticated;

-- ─────────────────────────────────────────────────────────────────────────────────────────────
-- 2. Readiness: what a worker still needs before their first shift
-- ─────────────────────────────────────────────────────────────────────────────────────────────
create or replace function public._worker_readiness(_employee uuid)
returns jsonb language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare e record; v_today date; v_gap text; v_tax jsonb; v_bank_pending boolean; v_super_pending boolean;
        v_expired int; v_quals int; v_next record; v_items jsonb; v_ready boolean;
begin
  select * into e from public.employees where id = _employee;
  if e.id is null then return null; end if;
  v_today := (now() at time zone public.tenant_tz(e.tenant_id))::date;
  v_gap := public.worker_compliance_gap(e.id, v_today);
  v_tax := public._tax_declaration_json(e.id);
  select exists (select 1 from public.profile_change_requests r where r.employee_id = e.id and r.field_section = 'bank' and r.status = 'pending'),
         exists (select 1 from public.profile_change_requests r where r.employee_id = e.id and r.field_section = 'super' and r.status = 'pending')
    into v_bank_pending, v_super_pending;
  select count(*) filter (where q.expiry_date < v_today), count(*) into v_expired, v_quals
    from public.employee_qualifications q where q.employee_id = e.id and q.deleted_at is null;
  select s.id, s.shift_date, s.start_time into v_next
    from public.client_shifts s
   where s.employee_id = e.id and s.shift_date >= v_today and coalesce(s.status, '') not in ('cancelled', 'completed')
   order by s.shift_date, s.start_time limit 1;

  v_items := jsonb_build_array(
    jsonb_build_object('key', 'app', 'label', 'Worker app set up', 'required', false,
      'done', exists (select 1 from public.worker_mobile_credentials c where c.employee_id = e.id) or e.user_id is not null),
    jsonb_build_object('key', 'details', 'label', 'Personal details', 'required', true,
      'done', e.date_of_birth is not null and nullif(btrim(e.phone), '') is not null and nullif(btrim(e.email), '') is not null,
      'detail', nullif(concat_ws(', ',
                  case when e.date_of_birth is null then 'date of birth' end,
                  case when nullif(btrim(e.phone), '') is null then 'mobile' end,
                  case when nullif(btrim(e.email), '') is null then 'email' end), '')),
    jsonb_build_object('key', 'emergency', 'label', 'Emergency contact', 'required', true,
      'done', nullif(btrim(e.emergency_contact_name), '') is not null and nullif(btrim(e.emergency_contact_phone), '') is not null),
    jsonb_build_object('key', 'bank', 'label', 'Bank account for pay', 'required', true,
      'done', e.bank_bsb is not null and e.bank_account_number_mask is not null,
      'pending', v_bank_pending),
    jsonb_build_object('key', 'super', 'label', 'Super fund (optional — else the employer’s default fund)', 'required', false,
      'done', nullif(btrim(e.super_fund_name), '') is not null, 'pending', v_super_pending),
    jsonb_build_object('key', 'tax', 'label', 'Tax file number declaration', 'required', true,
      'done', v_tax is not null, 'detail', v_tax->>'tfn_status'),
    jsonb_build_object('key', 'screening', 'label', 'Screening & compliance documents', 'required', true,
      'done', v_gap is null and v_expired = 0,
      'detail', coalesce(replace(v_gap, 'the worker''s ', 'your '),
                         case when v_expired > 0 then v_expired || ' qualification' || case when v_expired = 1 then '' else 's' end || ' expired' end)),
    jsonb_build_object('key', 'approval', 'label', 'Approved by your manager', 'required', true,
      'done', e.onboarding_status = 'approved', 'detail', e.onboarding_status::text)
  );
  select bool_and((i->>'done')::boolean) into v_ready
    from jsonb_array_elements(v_items) i where (i->>'required')::boolean;

  return jsonb_build_object(
    'employee_id', e.id, 'full_name', e.full_name,
    'onboarding_status', e.onboarding_status, 'submitted_at', e.onboarding_submitted_at,
    'approved_at', e.onboarding_approved_at, 'changes_requested', case when e.onboarding_status = 'rejected' then e.onboarding_rejection_reason end,
    'items', v_items, 'ready', coalesce(v_ready, false), 'qualifications_on_file', v_quals,
    'next_shift', case when v_next.id is not null then jsonb_build_object('id', v_next.id, 'date', v_next.shift_date, 'start_time', v_next.start_time) end);
end $$;
revoke all on function public._worker_readiness(uuid) from public, anon, authenticated;

create or replace function public.worker_mobile_get_readiness(_session_token text)
returns jsonb language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare _session record;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  return public._worker_readiness(_session.employee_id);
end $$;
revoke all on function public.worker_mobile_get_readiness(text) from public;
grant execute on function public.worker_mobile_get_readiness(text) to anon, authenticated;

create or replace function public.get_my_readiness()
returns jsonb language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_emp uuid := public.my_employee_id();
begin
  if v_emp is null then raise exception 'not_a_worker'; end if;
  return public._worker_readiness(v_emp);
end $$;
revoke all on function public.get_my_readiness() from public, anon;
grant execute on function public.get_my_readiness() to authenticated;

-- Staff: readiness for one or many workers in their tenant.
create or replace function public.get_workers_readiness(_employee_ids uuid[])
returns setof jsonb language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_tenant uuid := public.get_user_tenant_id(auth.uid());
begin
  if not public.is_tenant_staff(auth.uid()) or v_tenant is null then raise exception 'not allowed'; end if;
  if coalesce(array_length(_employee_ids, 1), 0) > 500 then raise exception 'too_many'; end if;
  return query
    select public._worker_readiness(e.id) from public.employees e
     where e.id = any(_employee_ids) and e.tenant_id = v_tenant and e.deleted_at is null;
end $$;
revoke all on function public.get_workers_readiness(uuid[]) from public, anon;
grant execute on function public.get_workers_readiness(uuid[]) to authenticated;

-- ─────────────────────────────────────────────────────────────────────────────────────────────
-- 3. Submitting onboarding for approval, and the manager's decision
-- ─────────────────────────────────────────────────────────────────────────────────────────────
-- The worker field guard refuses a signed-in worker changing anything but contact details. Sending
-- onboarding for approval (and filling in a MISSING date of birth) is the worker's own step, so it
-- is allowed — but only through the RPCs below, which mark the transaction; a direct UPDATE of the
-- same columns is still refused. Without this, submit_my_onboarding (web) and the phone RPCs called
-- with a signed-in worker's JWT failed on the guard.
create or replace function public.employees_worker_field_guard()
returns trigger language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_emp uuid := public.my_employee_id();
        safe text[] := array['phone','email','address','emergency_contact_name','emergency_contact_phone','emergency_contact_relationship','updated_at'];
begin
  if v_emp is null or v_emp <> new.id or public.is_tenant_staff(auth.uid()) then return new; end if;
  if current_setting('app.voluntary_super_rpc', true) = 'on' then
    safe := safe || array['voluntary_super_pct', 'voluntary_super_changed_at'];
  end if;
  if current_setting('app.worker_onboarding_rpc', true) = 'on' then
    safe := safe || array['onboarding_status', 'onboarding_submitted_at', 'date_of_birth'];
  end if;
  if (to_jsonb(old) - safe) is distinct from (to_jsonb(new) - safe) then
    raise exception 'workers can self-edit only contact details; bank, super and employment changes need a manager or a change request';
  end if;
  return new;
end; $$;
revoke execute on function public.employees_worker_field_guard() from public, anon, authenticated;

create or replace function public._submit_onboarding(_employee uuid, _actor uuid, _via text)
returns jsonb language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare e record;
begin
  select * into e from public.employees where id = _employee for update;
  if e.id is null then raise exception 'not_found'; end if;
  if e.onboarding_status in ('submitted', 'approved') then
    return jsonb_build_object('status', e.onboarding_status, 'changed', false);
  end if;
  perform set_config('app.worker_onboarding_rpc', 'on', true);
  update public.employees
     set onboarding_status = 'submitted', onboarding_submitted_at = now(), updated_at = now()
   where id = e.id;
  perform set_config('app.worker_onboarding_rpc', 'off', true);
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (e.tenant_id, _actor, 'worker_onboarding_submitted', 'employee', e.id,
          jsonb_build_object('via', _via, 'previous_status', e.onboarding_status));
  perform public._notify_tenant_managers(e.tenant_id, 'Onboarding ready for review',
    coalesce(e.full_name, 'A worker') || ' has finished onboarding' ||
      case when e.onboarding_status = 'rejected' then ' after your requested changes' else '' end || ' — review and approve.',
    'info', '/hr/onboarding-approvals');
  return jsonb_build_object('status', 'submitted', 'changed', true);
end $$;
revoke all on function public._submit_onboarding(uuid, uuid, text) from public, anon, authenticated;

create or replace function public.worker_mobile_submit_onboarding(_session_token text)
returns jsonb language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare _session record;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  return public._submit_onboarding(_session.employee_id,
    (select user_id from public.employees where id = _session.employee_id), 'worker_mobile');
end $$;
revoke all on function public.worker_mobile_submit_onboarding(text) from public;
grant execute on function public.worker_mobile_submit_onboarding(text) to anon, authenticated;

create or replace function public.submit_my_onboarding()
returns jsonb language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare v_emp uuid := public.my_employee_id();
begin
  if v_emp is null then raise exception 'not_a_worker'; end if;
  return public._submit_onboarding(v_emp, auth.uid(), 'worker_web');
end $$;
revoke all on function public.submit_my_onboarding() from public, anon;
grant execute on function public.submit_my_onboarding() to authenticated;

-- Approve, or send back with a reason. The worker is told either way (notification when they have
-- a web login; the phone shows it on Today through the readiness card).
create or replace function public.review_worker_onboarding(_employee_id uuid, _decision text, _reason text default null)
returns jsonb language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare e record; v_uid uuid := auth.uid();
begin
  select * into e from public.employees where id = _employee_id and deleted_at is null for update;
  if e.id is null or not public.is_tenant_staff(v_uid) or e.tenant_id is distinct from public.get_user_tenant_id(v_uid) then
    raise exception 'not allowed';
  end if;
  if _decision not in ('approve', 'changes') then raise exception 'invalid_decision'; end if;
  if _decision = 'changes' and length(btrim(coalesce(_reason, ''))) < 10 then raise exception 'reason_required'; end if;

  if _decision = 'approve' then
    update public.employees
       set onboarding_status = 'approved', onboarding_approved_at = now(), onboarding_approved_by = v_uid,
           onboarding_rejection_reason = null, is_active = true, updated_at = now()
     where id = e.id;
  else
    update public.employees
       set onboarding_status = 'rejected', onboarding_rejection_reason = btrim(_reason), updated_at = now()
     where id = e.id;
  end if;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
  values (e.tenant_id, v_uid, case when _decision = 'approve' then 'worker_onboarding_approved' else 'worker_onboarding_changes_requested' end,
          'employee', e.id, jsonb_build_object('onboarding_status', e.onboarding_status),
          jsonb_build_object('reason', nullif(btrim(coalesce(_reason, '')), ''), 'readiness', public._worker_readiness(e.id)->'items'));
  if e.user_id is not null then
    insert into public.notifications (tenant_id, user_id, title, message, type, link)
    values (e.tenant_id, e.user_id,
            case when _decision = 'approve' then 'Onboarding approved' else 'Changes needed to your onboarding' end,
            case when _decision = 'approve' then 'You’re approved to work — shifts can now be offered to you.'
                 else btrim(_reason) end,
            case when _decision = 'approve' then 'success' else 'warning' end, '/worker');
  end if;
  return public._worker_readiness(e.id);
end $$;
revoke all on function public.review_worker_onboarding(uuid, text, text) from public, anon;
grant execute on function public.review_worker_onboarding(uuid, text, text) to authenticated;

-- ─────────────────────────────────────────────────────────────────────────────────────────────
-- 4. Phone self-service the web portal already had: contact details, adding a qualification
-- ─────────────────────────────────────────────────────────────────────────────────────────────
create or replace function public.worker_mobile_update_contact(
  _session_token text, _address text, _ec_name text, _ec_relationship text, _ec_phone text
) returns void language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare _session record; v_keep_contact boolean;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  if nullif(btrim(_ec_name), '') is not null and length(btrim(_ec_name)) < 2 then raise exception 'invalid_contact_name'; end if;
  if nullif(btrim(_ec_phone), '') is not null and regexp_replace(_ec_phone, '[^\d+]', '', 'g') !~ '^(\+?61|0)\d{9}$' then
    raise exception 'invalid_contact_phone';
  end if;
  -- All three contact fields null = leave the emergency contact as it is (an address-only change).
  -- Empty strings clear it.
  v_keep_contact := _ec_name is null and _ec_phone is null and _ec_relationship is null;
  if not v_keep_contact and (nullif(btrim(_ec_name), '') is null) <> (nullif(btrim(_ec_phone), '') is null) then raise exception 'contact_name_and_phone'; end if;
  if length(coalesce(_address, '')) > 300 or length(coalesce(_ec_relationship, '')) > 60 then raise exception 'too_long'; end if;
  if v_keep_contact and nullif(btrim(_address), '') is null then raise exception 'nothing_to_change'; end if;
  -- employees_audit_contact_change logs what changed.
  update public.employees
     set address = coalesce(nullif(btrim(_address), ''), address),
         emergency_contact_name = case when v_keep_contact then emergency_contact_name else nullif(btrim(_ec_name), '') end,
         emergency_contact_relationship = case when v_keep_contact then emergency_contact_relationship else nullif(btrim(_ec_relationship), '') end,
         emergency_contact_phone = case when v_keep_contact then emergency_contact_phone else nullif(btrim(_ec_phone), '') end,
         updated_at = now()
   where id = _session.employee_id;
end $$;
revoke all on function public.worker_mobile_update_contact(text, text, text, text, text) from public;
grant execute on function public.worker_mobile_update_contact(text, text, text, text, text) to anon, authenticated;

-- Personal details the readiness checklist asks for (mobile, email, a missing date of birth). The
-- phone had no way to add them after the invite, so 'Personal details' could never be ticked off
-- when the invite skipped the mobile number. A date of birth already on file changes only through a
-- manager (it's identity), so this fills it in only when it's missing.
create or replace function public._worker_set_details(_employee uuid, _phone text, _email text, _date_of_birth date)
returns void language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare e record; v_today date;
begin
  select * into e from public.employees where id = _employee and deleted_at is null for update;
  if e.id is null then raise exception 'not_found'; end if;
  v_today := (now() at time zone public.tenant_tz(e.tenant_id))::date;
  if _phone is not null and regexp_replace(_phone, '\D', '', 'g') !~ '^(0|61)?4\d{8}$' then raise exception 'invalid_phone'; end if;
  if _email is not null then
    if btrim(_email) !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' or length(_email) > 254 then raise exception 'invalid_email'; end if;
    if exists (select 1 from public.employees x where lower(x.email) = lower(btrim(_email)) and x.id <> e.id
                 and x.tenant_id = e.tenant_id and x.deleted_at is null) then
      raise exception 'email_in_use';
    end if;
  end if;
  if _date_of_birth is not null then
    if e.date_of_birth is not null and e.date_of_birth <> _date_of_birth then raise exception 'dob_on_file'; end if;
    if _date_of_birth > v_today - interval '15 years' or _date_of_birth < date '1900-01-01' then raise exception 'invalid_dob'; end if;
  end if;
  if _phone is null and _email is null and _date_of_birth is null then raise exception 'nothing_to_change'; end if;
  perform set_config('app.worker_onboarding_rpc', 'on', true);
  update public.employees
     set phone = coalesce(btrim(_phone), phone), email = coalesce(btrim(_email), email),
         date_of_birth = coalesce(date_of_birth, _date_of_birth), updated_at = now()
   where id = e.id;
  perform set_config('app.worker_onboarding_rpc', 'off', true);
  if _date_of_birth is not null and e.date_of_birth is null then
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    values (e.tenant_id, e.user_id, 'worker_date_of_birth_added', 'employee', e.id, jsonb_build_object('date_of_birth', _date_of_birth));
  end if;
end $$;
revoke all on function public._worker_set_details(uuid, text, text, date) from public, anon, authenticated;

create or replace function public.worker_mobile_update_details(_session_token text, _phone text, _email text, _date_of_birth date)
returns void language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare _session record;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  perform public._worker_set_details(_session.employee_id, nullif(btrim(_phone), ''), nullif(btrim(_email), ''), _date_of_birth);
end $$;
revoke all on function public.worker_mobile_update_details(text, text, text, date) from public;
grant execute on function public.worker_mobile_update_details(text, text, text, date) to anon, authenticated;

-- Web portal: phone and email are already self-editable there; this fills a missing date of birth.
create or replace function public.set_my_date_of_birth(_date_of_birth date)
returns void language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare v_emp uuid := public.my_employee_id();
begin
  if v_emp is null then raise exception 'not_a_worker'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  if _date_of_birth is null then raise exception 'invalid_dob'; end if;
  perform public._worker_set_details(v_emp, null, null, _date_of_birth);
end $$;
revoke all on function public.set_my_date_of_birth(date) from public, anon;
grant execute on function public.set_my_date_of_birth(date) to authenticated;

-- The certificate-upload notification pointed managers at /staff-compliance, which isn't a page.
-- Same function (20260927200000), link fixed to the worker's employee file, where the tick-off is.
create or replace function public.worker_mobile_set_qualification_ai_read(_session_token text, _qualification_id uuid, _read jsonb)
returns void language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare _session record; q record; v_exp date; v_iss date;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  select * into q from public.employee_qualifications where id = _qualification_id and deleted_at is null;
  if q.id is null or q.employee_id <> _session.employee_id then raise exception 'Qualification not found or not yours'; end if;
  begin v_exp := nullif(_read->>'expiry_date', '')::date; exception when others then v_exp := null; end;
  begin v_iss := nullif(_read->>'issue_date', '')::date; exception when others then v_iss := null; end;
  update public.employee_qualifications
     set ai_read = _read, ai_read_at = now(), verified_by = null, verified_at = null,
         expiry_date = case when v_exp is not null and (expiry_date is null or v_exp > expiry_date) then v_exp else expiry_date end,
         issue_date = coalesce(v_iss, issue_date),
         qualification_number = coalesce(qualification_number, nullif(btrim(_read->>'number'), '')),
         updated_at = now()
   where id = q.id;
  perform public._notify_tenant_managers(_session.tenant_id, 'Certificate uploaded',
    (select full_name from public.employees where id = q.employee_id) || ' uploaded a ' || replace(q.qualification_type::text, '_', ' ')
      || coalesce(' (AI read: expires ' || to_char(v_exp, 'DD Mon YYYY') || ')', '') || ' — tick it off when checked.',
    'info', '/hr/employees/' || q.employee_id);
end; $$;
revoke all on function public.worker_mobile_set_qualification_ai_read(text, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.worker_mobile_set_qualification_ai_read(text, uuid, jsonb) to service_role;

-- A certificate the manager hasn't put on file yet: the worker adds it, then uploads the file with
-- the existing upload function. It waits for a manager tick like any upload.
create or replace function public.worker_mobile_add_qualification(
  _session_token text, _type text, _expiry_date date, _number text default null
) returns uuid language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare _session record; v_id uuid; v_type public.qualification_type_enum; v_today date;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  begin v_type := _type::public.qualification_type_enum; exception when others then raise exception 'invalid_qualification_type'; end;
  v_today := (now() at time zone public.tenant_tz(_session.tenant_id))::date;
  if _expiry_date is null or _expiry_date < v_today - 3650 or _expiry_date > v_today + 36500 then raise exception 'invalid_expiry'; end if;
  if exists (select 1 from public.employee_qualifications q where q.employee_id = _session.employee_id
               and q.qualification_type = v_type and q.deleted_at is null) then
    raise exception 'qualification_exists';
  end if;
  insert into public.employee_qualifications (tenant_id, employee_id, qualification_type, qualification_number, expiry_date, notes)
  values (_session.tenant_id, _session.employee_id, v_type, nullif(btrim(_number), ''), _expiry_date, 'Added by the worker from the app')
  returning id into v_id;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (_session.tenant_id, (select user_id from public.employees where id = _session.employee_id), 'worker_qualification_added',
          'employee_qualification', v_id, jsonb_build_object('type', _type, 'expiry_date', _expiry_date, 'via', 'worker_mobile'));
  perform public._notify_tenant_managers(_session.tenant_id, 'Qualification added',
    (select full_name from public.employees where id = _session.employee_id) || ' added ' || replace(_type, '_', ' ')
      || ' (expires ' || to_char(_expiry_date, 'DD Mon YYYY') || ') — tick it off when checked.',
    'info', '/hr/employees/' || _session.employee_id);
  return v_id;
end $$;
revoke all on function public.worker_mobile_add_qualification(text, text, date, text) from public;
grant execute on function public.worker_mobile_add_qualification(text, text, date, text) to anon, authenticated;

-- ─────────────────────────────────────────────────────────────────────────────────────────────
-- 5. Recruitment → worker hand-over, on the server
-- ─────────────────────────────────────────────────────────────────────────────────────────────
alter table public.applicants add column if not exists employee_id uuid references public.employees(id) on delete set null;
alter table public.applicants add column if not exists hired_at timestamptz;

-- Candidate CV details are for managers, not for every tenant member.
drop policy if exists applicants_staff_only on public.applicants;
create policy applicants_staff_only on public.applicants as restrictive for all to authenticated
  using (public.is_tenant_staff(auth.uid())) with check (public.is_tenant_staff(auth.uid()));

create or replace function public.hire_applicant(_applicant_id uuid)
returns jsonb language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare a record; v_uid uuid := auth.uid(); v_tenant uuid := public.get_user_tenant_id(auth.uid());
        v_emp uuid; v_created boolean := false; v_title text; v_dept text; v_linked uuid; e record;
begin
  if v_tenant is null or not public.is_tenant_staff(v_uid) then raise exception 'not allowed'; end if;
  select * into a from public.applicants where id = _applicant_id for update;
  if a.id is null or a.tenant_id is distinct from v_tenant then raise exception 'not allowed'; end if;

  v_emp := a.employee_id;
  if v_emp is not null and not exists (select 1 from public.employees x where x.id = v_emp and x.deleted_at is null) then
    v_emp := null;
  end if;
  -- Same person already on staff (by email) — link instead of duplicating.
  if v_emp is null and nullif(btrim(a.email), '') is not null then
    select x.id into v_emp from public.employees x
     where x.tenant_id = v_tenant and x.deleted_at is null and lower(x.email) = lower(btrim(a.email))
     order by x.created_at limit 1;
  end if;
  if v_emp is null then
    if a.job_position_id is not null then
      select title, department into v_title, v_dept from public.job_positions where id = a.job_position_id and tenant_id = v_tenant;
    end if;
    insert into public.employees (tenant_id, full_name, email, phone, position, department, hire_date, is_active, onboarding_status)
    values (v_tenant, btrim(a.name), nullif(btrim(a.email), ''), nullif(btrim(a.phone), ''), v_title, v_dept,
            (now() at time zone public.tenant_tz(v_tenant))::date, true, 'not_started')
    returning id into v_emp;
    v_created := true;
  end if;

  update public.applicants set stage = 'hired', employee_id = v_emp, hired_at = coalesce(hired_at, now()), updated_at = now()
   where id = a.id;
  v_linked := public.link_employee_to_user(v_emp);   -- null when there is no matching login
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (v_tenant, v_uid, 'applicant_hired', 'applicant', a.id,
          jsonb_build_object('employee_id', v_emp, 'employee_created', v_created, 'linked_user_id', v_linked));
  select id, full_name, email, user_id into e from public.employees where id = v_emp;
  return jsonb_build_object('employee_id', e.id, 'full_name', e.full_name, 'email', e.email, 'created', v_created,
                            'has_login', e.user_id is not null);
end $$;
revoke all on function public.hire_applicant(uuid) from public, anon;
grant execute on function public.hire_applicant(uuid) to authenticated;

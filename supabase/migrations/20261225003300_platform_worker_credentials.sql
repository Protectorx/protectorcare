-- C19: workers' credentials and how they were checked, shown on the platform from 1 January 2027.
--
-- The rule: NDIS (Provider Registration and Practice Standards) Rules 2018, compilation of 1 July 2026 (F2018L00631),
-- s 13D(5)-(6), read 24 December 2026 on legislation.gov.au. A provider registered for an NDIS digital platform service
-- must check, and display on the platform, for each person who offers supports through it and each person they engage:
--   (d) that the person holds the credentials or qualifications the platform states for them;
--   (e) for an individual, that they hold a clearance to work with people with disability (an NDIS worker screening
--       clearance that is in force);
--   (f) general information about how the credentials are checked.
-- s 32(5) applies the condition from 1 January 2027. Banning orders, (6)(a)-(c), are 20261224112800 (C18); keeping
-- uncleared platform workers off NDIS supports is 20261223235300 (C17).
--
-- 1. How each credential was checked: employee_qualifications and document_compliance gain verification_method.
-- 2. A credential shows as checked only when staff checked it:
--    - only verify_employee_qualification and verify_document_compliance write the check (verified_by, verified_at,
--      verification_method). Until now a worker could write it on their own rows (worker_self_scope);
--    - a change to what was checked (the type, number, state, dates, document or file, or the AI read), bringing back
--      a removed qualification, or sending a document back for review, clears it.
-- 3. The verify functions require how it was checked, refuse a staff member's own credential and an expired one, and
--    refuse a credential that changed after staff opened it (_seen, its updated_at as the screen read it).
--    record_screening_verification refuses a staff member's own clearance, and records which check it was (_source): the
--    NDIS Worker Screening Database, or an aged care check (a police certificate or a clearance).
-- 4. worker_credentials(shift): the worker's clearance and credentials, for the participant, their family, their
--    coordinator and office staff. Status, dates and the checker's name only; never numbers or documents. A credential
--    is checked only with a method recorded. A clearance counts as confirmed only when office staff other than the
--    worker recorded it from the NDIS Worker Screening Database; one imported from a document, recorded as an aged care
--    check, or recorded by the worker, shows as on record, not confirmed.
-- 5. Data change (section 5): every check recorded before this migration is cleared, with an audit entry holding what it
--    was. None of them can be vouched for: a worker could write one on their own rows, or change what was checked after
--    it, and none recorded how it was checked. Staff check them again; nothing that blocks rostering reads them.

-- ── 1. how it was checked ────────────────────────────────────────────────────────────────────────────────────────
alter table public.employee_qualifications add column if not exists verification_method text;
alter table public.document_compliance add column if not exists verification_method text;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'employee_qualifications_verification_method_ck') then
    alter table public.employee_qualifications add constraint employee_qualifications_verification_method_ck
      check (verification_method is null or verification_method in ('sighted_original', 'issuer_register', 'issuer_confirmed'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'document_compliance_verification_method_ck') then
    alter table public.document_compliance add constraint document_compliance_verification_method_ck
      check (verification_method is null or verification_method in ('sighted_original', 'issuer_register', 'issuer_confirmed'));
  end if;
end $$;
comment on column public.employee_qualifications.verification_method is
  'How staff checked it: sighted_original (the original certificate or card), issuer_register (the issuer''s public register) '
  'or issuer_confirmed (confirmed with the issuer). Null on checks recorded before 25 December 2026. Written only by '
  'verify_employee_qualification.';
comment on column public.document_compliance.verification_method is
  'How staff checked it (see employee_qualifications.verification_method). Written only by verify_document_compliance.';

-- ── 2. only staff record a check, and a change clears it ─────────────────────────────────────────────────────────
-- The verify functions set app.credential_verification to the row's id for their own update. Any other write from a
-- client session may clear a check but not record or alter one. Server-side writes (no auth.uid(): the service role,
-- migrations) are not refused, as for screening_records. A change to what was checked clears the check whoever makes
-- it; a migration that moves files must say so and re-check, or disable this trigger for its own update.
create or replace function public.tg_credential_verification_guard()
returns trigger language plpgsql set search_path to 'public', 'pg_catalog' as $$
declare
  v_verifying boolean := coalesce(current_setting('app.credential_verification', true), '') = new.id::text;
  v_changed boolean := false;
begin
  if v_verifying then return new; end if;
  if tg_op = 'UPDATE' then
    if tg_table_name = 'employee_qualifications' then
      v_changed := (new.tenant_id, new.employee_id, new.qualification_type, new.qualification_number, new.issuing_state,
                    new.issue_date, new.expiry_date, new.document_url, new.ai_read)
                   is distinct from
                   (old.tenant_id, old.employee_id, old.qualification_type, old.qualification_number, old.issuing_state,
                    old.issue_date, old.expiry_date, old.document_url, old.ai_read)
                   -- a qualification staff removed (add_employee_qualification removes the one it replaces) comes back
                   -- unchecked
                   or (old.deleted_at is not null and new.deleted_at is null);
    else
      v_changed := (new.tenant_id, new.employee_id, new.document_type, new.document_name, new.issued_date, new.expiry_date,
                    new.file_path, new.file_bucket, new.ai_read)
                   is distinct from
                   (old.tenant_id, old.employee_id, old.document_type, old.document_name, old.issued_date, old.expiry_date,
                    old.file_path, old.file_bucket, old.ai_read)
                   -- a document sent back for review is not checked any more
                   or (new.status = 'pending_review' and old.status is distinct from 'pending_review');
      -- the verify function compares updated_at with what the screen read (employee_qualifications has its own touch)
      if v_changed then new.updated_at := now(); end if;
    end if;
  end if;
  if new.verified_at is null or v_changed then
    -- not checked, or what was checked has changed
    new.verified_at := null; new.verified_by := null; new.verification_method := null;
  elsif auth.uid() is not null
        and (tg_op = 'INSERT'
             or (new.verified_at, new.verified_by, new.verification_method)
                is distinct from (old.verified_at, old.verified_by, old.verification_method)) then
    raise exception 'staff record a credential check with verify_employee_qualification or verify_document_compliance; it can''t be written directly'
      using errcode = '42501';
  end if;
  return new;
end $$;
revoke all on function public.tg_credential_verification_guard() from public, anon, authenticated;

drop trigger if exists trg_credential_verification_guard on public.employee_qualifications;
create trigger trg_credential_verification_guard before insert or update on public.employee_qualifications
  for each row execute function public.tg_credential_verification_guard();
drop trigger if exists trg_credential_verification_guard on public.document_compliance;
create trigger trg_credential_verification_guard before insert or update on public.document_compliance
  for each row execute function public.tg_credential_verification_guard();

-- ── 3. recording a check ─────────────────────────────────────────────────────────────────────────────────────────
-- Office staff of the worker's organisation (not auditors) record how they checked it. Another staff member checks a
-- staff member's own credential, and an expired one is renewed, not checked. _method is required: a call without it
-- (the one-argument form from before this change) is refused with invalid_method rather than "function not found".
-- _seen is the row's updated_at as the staff member's screen read it: a credential that changed since (a new document
-- from the phone, a new expiry) is refused with credential_changed, so a check never covers something staff didn't see.
drop function if exists public.verify_employee_qualification(uuid);
drop function if exists public.verify_employee_qualification(uuid, text);
create or replace function public.verify_employee_qualification(_qualification_id uuid, _method text default null,
                                                                _seen timestamptz default null)
returns void language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare q record; v_uid uuid := auth.uid();
begin
  select * into q from public.employee_qualifications where id = _qualification_id and deleted_at is null;
  if q.id is null or v_uid is null or q.tenant_id is distinct from public.get_user_tenant_id(v_uid)
     or not public.is_tenant_staff(v_uid) or public.current_user_is_auditor() then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if _method is null or _method not in ('sighted_original', 'issuer_register', 'issuer_confirmed') then
    raise exception 'invalid_method' using errcode = '22023';
  end if;
  if exists (select 1 from public.employees e where e.id = q.employee_id and e.user_id = v_uid) then
    raise exception 'own_credential: another staff member checks your own credentials' using errcode = '42501';
  end if;
  if q.expiry_date < (now() at time zone public.tenant_tz(q.tenant_id))::date then
    raise exception 'credential_expired: record the renewed credential instead' using errcode = '22023';
  end if;
  if _seen is not null and q.updated_at is distinct from _seen then
    raise exception 'credential_changed: it changed after you opened it; reload and check it again' using errcode = '40001';
  end if;
  perform set_config('app.credential_verification', q.id::text, true);
  update public.employee_qualifications set verified_by = v_uid, verified_at = now(), verification_method = _method where id = q.id;
  perform set_config('app.credential_verification', '', true);
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (q.tenant_id, v_uid, 'qualification_verified', 'employee_qualification', q.id,
          jsonb_build_object('expiry_date', q.expiry_date, 'ai_read', q.ai_read, 'method', _method));
end $$;
revoke all on function public.verify_employee_qualification(uuid, text, timestamptz) from public, anon;
grant execute on function public.verify_employee_qualification(uuid, text, timestamptz) to authenticated, service_role;

drop function if exists public.verify_document_compliance(uuid);
drop function if exists public.verify_document_compliance(uuid, text);
create or replace function public.verify_document_compliance(_document_id uuid, _method text default null,
                                                             _seen timestamptz default null)
returns jsonb language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare d record; v_uid uuid := auth.uid();
begin
  select * into d from public.document_compliance where id = _document_id;
  if d.id is null or v_uid is null or d.tenant_id is distinct from public.get_user_tenant_id(v_uid)
     or not public.is_tenant_staff(v_uid) or public.current_user_is_auditor() then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if _method is null or _method not in ('sighted_original', 'issuer_register', 'issuer_confirmed') then
    raise exception 'invalid_method' using errcode = '22023';
  end if;
  if exists (select 1 from public.employees e where e.id = d.employee_id and e.user_id = v_uid) then
    raise exception 'own_credential: another staff member checks your own documents' using errcode = '42501';
  end if;
  if d.expiry_date < (now() at time zone public.tenant_tz(d.tenant_id))::date then
    raise exception 'credential_expired: record the renewed document instead' using errcode = '22023';
  end if;
  if _seen is not null and d.updated_at is distinct from _seen then
    raise exception 'credential_changed: it changed after you opened it; reload and check it again' using errcode = '40001';
  end if;
  perform set_config('app.credential_verification', d.id::text, true);
  update public.document_compliance
     set verified_by = v_uid, verified_at = now(), verification_method = _method,
         status = case when status = 'pending_review' then 'valid' else status end,
         updated_at = now()
   where id = d.id;
  perform set_config('app.credential_verification', '', true);
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
  values (d.tenant_id, v_uid, 'document_verified', 'document_compliance', d.id,
          jsonb_build_object('status', d.status),
          jsonb_build_object('expiry_date', d.expiry_date, 'ai_read', d.ai_read, 'method', _method));
  return jsonb_build_object('id', d.id, 'status', case when d.status = 'pending_review' then 'valid' else d.status end, 'verified', true);
end $$;
revoke all on function public.verify_document_compliance(uuid, text, timestamptz) from public, anon;
grant execute on function public.verify_document_compliance(uuid, text, timestamptz) to authenticated, service_role;

-- A staff member's own clearance is recorded by another staff member too, and the record says which check it was:
-- ndiswsd_portal (the NDIS Worker Screening Database, the default) or aged_care_check (the aged care screening panel:
-- a police certificate or a clearance). The live definition (20261029130000) with those two changes; a ninth argument,
-- so the eight-argument form is replaced and its grants given again.
drop function if exists public.record_screening_verification(uuid, text, text, text, date, text, text, text);
create or replace function public.record_screening_verification(_employee uuid, _state text, _check_number text default null,
  _application_number text default null, _expiry date default null, _outcome text default null,
  _risk_assessed_role text default null, _notes text default null, _source text default 'ndiswsd_portal')
returns uuid language plpgsql security definer set search_path to 'public', 'pg_catalog' as $function$
declare v_uid uuid := auth.uid(); v_tenant uuid; v_id uuid;
begin
  if v_uid is null or not public.is_tenant_staff(v_uid) then
    raise exception 'only tenant staff may record a screening verification' using errcode = '42501';
  end if;
  select e.tenant_id into v_tenant from public.employees e where e.id = _employee;
  if v_tenant is null or v_tenant is distinct from public.get_user_tenant_id(v_uid) then
    raise exception 'worker not found in your organisation' using errcode = '42501';
  end if;
  if exists (select 1 from public.employees e where e.id = _employee and e.user_id = v_uid) then
    raise exception 'own_credential: another staff member records your own screening clearance' using errcode = '42501';
  end if;
  if _state not in ('cleared', 'in_process_s14', 'interim_bar', 'suspended', 'excluded', 'expired') then
    raise exception 'unknown screening state %', _state using errcode = '22023';
  end if;
  if _source is null or _source not in ('ndiswsd_portal', 'aged_care_check') then
    raise exception 'unknown screening source %', _source using errcode = '22023';
  end if;
  -- "Cleared" is a registry fact, not an opinion: it demands the check number
  -- and expiry from the Worker Screening Database as recorded evidence.
  if _state = 'cleared' and (coalesce(btrim(_check_number), '') = '' or _expiry is null) then
    raise exception 'a CLEARED verification requires the NDISWSD check number and its expiry date'
      using errcode = '22023';
  end if;

  perform set_config('app.screening_verification', 'on', true);

  insert into public.screening_records
    (tenant_id, employee_id, state, check_number, application_number, outcome,
     risk_assessed_role, expiry_date, verified_at, verified_by, source, notes)
  values
    (v_tenant, _employee, _state, nullif(btrim(_check_number), ''), nullif(btrim(_application_number), ''),
     _outcome, _risk_assessed_role, _expiry, now(), v_uid, _source, _notes)
  on conflict (tenant_id, employee_id) do update
     set state = excluded.state,
         check_number = coalesce(excluded.check_number, public.screening_records.check_number),
         application_number = coalesce(excluded.application_number, public.screening_records.application_number),
         outcome = excluded.outcome,
         risk_assessed_role = coalesce(excluded.risk_assessed_role, public.screening_records.risk_assessed_role),
         expiry_date = excluded.expiry_date,
         verified_at = now(),
         verified_by = excluded.verified_by,
         source = excluded.source,
         notes = excluded.notes,
         updated_at = now()
  returning id into v_id;

  perform set_config('app.screening_verification', 'off', true);

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (v_tenant, v_uid, 'screening_verification_recorded', 'screening_records', v_id,
          jsonb_build_object('employee_id', _employee, 'state', _state,
                             'check_number', _check_number, 'expiry', _expiry));
  return v_id;
end $function$;
revoke all on function public.record_screening_verification(uuid, text, text, text, date, text, text, text, text) from public, anon;
grant execute on function public.record_screening_verification(uuid, text, text, text, date, text, text, text, text) to authenticated, service_role;

-- ── 4. what the participant sees ─────────────────────────────────────────────────────────────────────────────────
-- Compliance documents that are credentials (the rest are insurance, licences, visas and contracts). The worker
-- screening clearance is shown from screening_records, not from these.
create or replace function public._credential_document_types()
returns text[] language sql immutable set search_path to 'pg_catalog' as $$
  select array['first_aid_cpr', 'manual_handling', 'working_with_children', 'ahpra_registration', 'cert_iii', 'cert_iv',
               'police_check']::text[];
$$;
revoke all on function public._credential_document_types() from public, anon, authenticated;

-- The name of the staff member who checked it, for the participant: never their email address.
create or replace function public._credential_checker_name(_uid uuid)
returns text language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select coalesce((select nullif(btrim(p.full_name), '') from public.profiles p where p.id = _uid), 'A staff member');
$$;
revoke all on function public._credential_checker_name(uuid) from public, anon, authenticated;

-- For the worker on a visit, or the one it is being offered to: their worker screening clearance, then each credential
-- with whether it is checked, when, by whom, how, and when it expires.
--   clearance:  cleared (a cleared record in force that office staff other than the worker recorded from the NDIS
--               Worker Screening Database), unconfirmed (a cleared record in force imported from a document, recorded
--               as an aged care check, or recorded by the worker), expired, or not_cleared (no record, or any other
--               state, without saying which);
--   credential: verified (staff checked it, saying how, and it hasn't expired), expired, or not_verified (stated, not
--               checked).
-- Who may see it: as worker_banning_order_checks (20261224112800).
create or replace function public.worker_credentials(_shift uuid)
returns table (kind text, code text, status text, checked_on date, checked_by text, method text, expires_on date)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); s record; v record; v_ok boolean := false; v_emp uuid; v_today date; v_tz text;
begin
  if v_uid is null then raise exception 'unauthenticated' using errcode = '42501'; end if;
  select cs.id, cs.tenant_id, cs.client_id, cs.employee_id into s from public.client_shifts cs where cs.id = _shift;
  if s.id is null then raise exception 'not found' using errcode = '42704'; end if;
  if public.is_tenant_staff(v_uid) and not public.current_user_is_auditor()
     and public.get_user_tenant_id(v_uid) is not distinct from s.tenant_id then
    v_ok := true;
  else
    select * into v from public._mportal_viewer();
    if v.vrole in ('participant', 'family') and v.vclient is not distinct from s.client_id then
      v_ok := true;
    elsif v.vrole = 'coordinator' and v.vtenant is not distinct from s.tenant_id
          and exists (select 1 from public.coordinator_assignments ca
                       where ca.user_id = v_uid and ca.client_id = s.client_id and ca.is_active) then
      v_ok := true;
    end if;
  end if;
  if not v_ok then raise exception 'not authorised' using errcode = '42501'; end if;
  v_emp := coalesce(s.employee_id,
                    (select o.offered_to_employee_id from public.shift_offers o
                      where o.shift_id = s.id and o.status = 'pending' order by o.offered_at desc limit 1));
  if v_emp is null then return; end if;
  v_tz := public.tenant_tz(s.tenant_id);
  v_today := (now() at time zone v_tz)::date;
  return query
    with clearance as (
      select r.state, r.expiry_date, r.verified_at, r.verified_by, r.source
        from public.screening_records r
       where r.employee_id = v_emp
       order by r.verified_at desc
       limit 1
    ), c as (
      select case when x.state = 'cleared' and (x.expiry_date is null or x.expiry_date >= v_today)
                       and x.source = 'ndiswsd_portal' and x.verified_by is not null
                       and not exists (select 1 from public.employees e where e.id = v_emp and e.user_id = x.verified_by)
                    then 'cleared'
                  when x.state = 'cleared' and (x.expiry_date is null or x.expiry_date >= v_today) then 'unconfirmed'
                  when x.state in ('cleared', 'expired') then 'expired'
                  else 'not_cleared' end as st, x.*
        from (select 1) one left join clearance x on true
    ), quals as (
      select q.qualification_type::text as code, q.expiry_date, q.verified_at, q.verified_by, q.verification_method,
             case when q.expiry_date < v_today then 'expired'
                  when q.verified_at is not null and q.verified_by is not null and q.verification_method is not null then 'verified'
                  else 'not_verified' end as st
        from public.employee_qualifications q
       where q.employee_id = v_emp and q.deleted_at is null and q.qualification_type <> 'ndis_worker_screening'
    ), docs as (
      select distinct on (d.document_type)
             d.document_type as code, d.expiry_date, d.verified_at, d.verified_by, d.verification_method,
             case when d.expiry_date < v_today then 'expired'
                  when d.verified_at is not null and d.verified_by is not null and d.verification_method is not null
                       and d.status is distinct from 'pending_review' then 'verified'
                  else 'not_verified' end as st
        from public.document_compliance d
       where d.employee_id = v_emp and d.document_type = any (public._credential_document_types())
       order by d.document_type,
                (d.verified_at is not null and d.verified_by is not null and d.verification_method is not null
                 and d.status is distinct from 'pending_review' and (d.expiry_date is null or d.expiry_date >= v_today)) desc,
                d.expiry_date desc nulls first, d.created_at desc
    )
    select 'clearance'::text, 'ndis_worker_screening'::text, c.st,
           case when c.st = 'cleared' then (c.verified_at at time zone v_tz)::date end,
           case when c.st = 'cleared' then public._credential_checker_name(c.verified_by) end,
           case when c.st = 'cleared' then 'screening_database' end,
           case when c.st in ('cleared', 'unconfirmed', 'expired') then c.expiry_date end
      from c
    union all
    select x.kind, x.code, x.st,
           case when x.st = 'verified' then (x.verified_at at time zone v_tz)::date end,
           case when x.st = 'verified' then public._credential_checker_name(x.verified_by) end,
           case when x.st = 'verified' then x.verification_method end,
           x.expiry_date
      from (select 'qualification'::text as kind, quals.* from quals
            union all
            select 'document'::text, docs.* from docs) x;
end; $$;
revoke all on function public.worker_credentials(uuid) from public, anon;
grant execute on function public.worker_credentials(uuid) to authenticated;
comment on function public.worker_credentials(uuid) is
  'NDIS Provider Registration Rules s 13D(6)(d)-(e) display (from 1 January 2027): the clearance and credentials of the '
  'worker on a visit, or the one it is offered to, with how each was checked. Office staff of the organisation (not '
  'auditors), the participant, their family and their coordinator with an active assignment.';

-- ── 5. checks recorded before this migration ──────────────────────────────────────────────────────────────────────
-- None of them can be vouched for: a worker could write a check on their own rows, or change what was checked after
-- it (a new expiry, a new document), and none recorded how it was checked. Every check from before this migration has
-- no method, and every check from now on has one (the verify functions require it), so clearing the checks with no
-- method clears exactly those, and running it again clears nothing checked since. Each cleared check gets an audit
-- entry holding what it was, so the history stays with auditors. Cleared checks show as not checked until staff check
-- them again; nothing that blocks rostering reads them. The owner counts them first (PR description).
create or replace function public._clear_unguarded_credential_checks()
returns jsonb language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_q int; v_d int;
begin
  with old as (
    select q.id, q.tenant_id, q.verified_at, q.verified_by from public.employee_qualifications q
     where q.verified_at is not null and q.verification_method is null
       for update
  ), upd as (
    update public.employee_qualifications q set verified_at = null, verified_by = null
      from old where q.id = old.id
    returning q.id
  )
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
  select o.tenant_id, null, 'qualification_check_cleared', 'employee_qualification', o.id,
         jsonb_build_object('verified_at', o.verified_at, 'verified_by', o.verified_by),
         jsonb_build_object('reason', 'recorded before checks were guarded (20261225003300); check it again')
    from old o join upd u on u.id = o.id;
  get diagnostics v_q = row_count;
  with old as (
    select d.id, d.tenant_id, d.verified_at, d.verified_by from public.document_compliance d
     where d.verified_at is not null and d.verification_method is null
       for update
  ), upd as (
    update public.document_compliance d set verified_at = null, verified_by = null
      from old where d.id = old.id
    returning d.id
  )
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
  select o.tenant_id, null, 'document_check_cleared', 'document_compliance', o.id,
         jsonb_build_object('verified_at', o.verified_at, 'verified_by', o.verified_by),
         jsonb_build_object('reason', 'recorded before checks were guarded (20261225003300); check it again')
    from old o join upd u on u.id = o.id;
  get diagnostics v_d = row_count;
  return jsonb_build_object('qualifications', v_q, 'documents', v_d);
end $$;
revoke all on function public._clear_unguarded_credential_checks() from public, anon, authenticated, service_role;

do $$
declare r jsonb;
begin
  r := public._clear_unguarded_credential_checks();
  raise notice 'C19: credential checks from before the guard cleared: %', r;
end $$;

-- Sleepover period edge cases Q65B leaves (20261229014400_sleepover-edges, board task Q76).
-- Runs in CI against a database built from migrations; everything is rolled back, acting as real logins.
--
-- Pins:
--   E1  two open periods with the same start on one shift (a direct staff write) block each other: closing either is
--       refused saying so; void_sleepover_period (a manager, a reason, audited) deletes one, after which the other
--       closes normally
--   E2  a shift's times edited so a period's start is at or after the shift's end: the end is refused with what to do
--       (fix the shift's times, or void the period); the void deletes it
--   E3  the overlap refusal says what blocks the end: an earlier open period (end that one first, no later than this
--       one's start — and that advice works), a covered start (void it), and the nearest later period's bound is one
--       the end is then accepted at
--   E4  the pay run lists a covered open period for review as sleepover_period_covered, naming it, and the approval
--       refusal names it; after the void it is not listed
--   E5  hygiene: void_sleepover_period is refused for a worker, an auditor, a short reason, another tenant's manager
--       and a closed period; a login cannot forge the audit row; the function is not callable by anon

\set ON_ERROR_STOP on
begin;

create function pg_temp.as_login(p_uid uuid, p_aal text default 'aal2') returns void language plpgsql as $f$
begin
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated', 'aal', p_aal)::text, true);
end $f$;
create function pg_temp.as_owner() returns void language plpgsql as $f$
begin
  perform set_config('role', 'postgres', true);
  perform set_config('request.jwt.claims', '', true);
end $f$;
-- a statement as a login: '' when it ran, else its error message
create function pg_temp.try_as(p_uid uuid, p_sql text, p_aal text default 'aal2') returns text language plpgsql as $f$
begin
  perform pg_temp.as_login(p_uid, p_aal);
  execute p_sql;
  perform pg_temp.as_owner();
  return '';
exception when others then
  perform pg_temp.as_owner();
  return coalesce(sqlerrm, '<null>');
end $f$;

do $suite$
declare
  v_t uuid; v_t2 uuid; v_mgr uuid := gen_random_uuid(); v_mgr2 uuid := gen_random_uuid();
  v_emp_u uuid := gen_random_uuid(); v_aud uuid := gen_random_uuid(); v_other uuid := gen_random_uuid();
  v_e1 uuid; v_c uuid; v_tz text; v_p0 date; v_p1 date; v_today date; v_plan date; v_s uuid;
  r jsonb; c jsonb; v_txt text; v_sp uuid; v_sp2 uuid; v_run uuid; v_day date; v_n int;
  fails text := '';
begin
  -- ---- fixtures (as the owner) ----------------------------------------------------------------------------------
  insert into public.tenants (name, slug, timezone) values ('SPE', 'spe-' || substr(md5(random()::text), 1, 8), 'Australia/Sydney') returning id into v_t;
  insert into public.tenants (name, slug, timezone) values ('SPE other', 'spe2-' || substr(md5(random()::text), 1, 8), 'Australia/Sydney') returning id into v_t2;
  -- SEC6 (20261226060300): payroll's data needs the module switched on and in the plan
  update public.tenants set plan = 'enterprise' where id in (v_t, v_t2);
  insert into public.tenant_modules (tenant_id, module_id, is_enabled)
  select x.tid, y.mid, true from unnest(array[v_t, v_t2]) as x(tid), unnest(public.plan_default_modules('enterprise')) as y(mid)
  on conflict (tenant_id, module_id) do update set is_enabled = true;
  v_tz := public.tenant_tz(v_t);
  v_today := (now() at time zone v_tz)::date;
  -- the fortnight that ended three Sundays ago (a run is generated only once its period has ended, Q53)
  v_p0 := date_trunc('week', v_today)::date - 28;
  v_p1 := v_p0 + 13;
  v_plan := CASE WHEN public._payroll_income_year(v_p1) = public._payroll_income_year(v_today) THEN v_p1 ELSE v_today END;
  insert into auth.users (id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, aud, role)
  select u, 'spe-' || substr(md5(random()::text), 1, 10) || '@example.test', crypt('x', gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated', 'authenticated'
    from unnest(array[v_mgr, v_mgr2, v_emp_u, v_aud, v_other]) u;
  insert into public.profiles (id, tenant_id, full_name)
  values (v_mgr, v_t, 'SPE Manager'), (v_mgr2, v_t, 'SPE Manager Two'), (v_emp_u, v_t, 'SPE Worker'),
         (v_aud, v_t, 'SPE Auditor'), (v_other, v_t2, 'SPE Other Manager')
  on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role)
  values (v_mgr, 'manager'), (v_mgr2, 'manager'), (v_emp_u, 'employee'), (v_aud, 'auditor'), (v_other, 'manager')
  on conflict do nothing;
  insert into public.employees (tenant_id, user_id, full_name, is_active, schads_level, schads_pay_point, schads_employment_type, weekly_capacity_hours)
  values (v_t, v_emp_u, 'SPE Worker', true, 2, 1, 'part_time', 38) returning id into v_e1;
  insert into public.clients (tenant_id, name, segment) values (v_t, 'SPE Participant', 'ndis') returning id into v_c;
  delete from public.schads_pay_rates where tenant_id = v_t;
  insert into public.schads_pay_rates (tenant_id, classification_level, pay_point, description, base_hourly_rate,
    saturday_multiplier, sunday_multiplier, public_holiday_multiplier, evening_loading, night_loading,
    overtime_first_2h_multiplier, overtime_after_2h_multiplier, sleepover_allowance, broken_shift_allowance,
    is_active, effective_from, stream, employment_type, source)
  values (v_t, 2, 1, 'SPE L2.1', 36.22, 1.5, 2, 2.5, 0.125, 0.15, 1.5, 2, 62.87, 21.81, true, '2025-01-01', 'sacs', 'full_time_part_time', 'award_default');
  delete from public.public_holidays where holiday_date between '2026-05-01' and v_today + 90;

  -- a sleepover night on v_day, with its 9-hour attendance, so the run works it out
  -- (the closed period rows a manager logged are direct writes: SEC2's guard and clamp run for workers only, and the
  -- close-only lifecycle lets a staff write close a period; overlapping open ones are the rare states under test)

  -- ---- E1 duplicate open periods with the same start ----------------------------------------------------------------
  v_day := v_p0 + 1;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, is_sleepover)
  values (v_t, v_c, v_e1, v_day, '22:00', '07:00', 'completed', true) returning id into v_s;
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours)
  values (v_t, v_c, v_e1, v_s, (v_day + time '22:00') at time zone v_tz, ((v_day + 1) + time '07:00') at time zone v_tz, 9);
  perform pg_temp.as_login(v_mgr);
  insert into public.sleepover_periods (tenant_id, shift_id, employee_id, start_ts, source)
  values (v_t, v_s, v_e1, ((v_day + 1) + time '02:00') at time zone v_tz, 'manual') returning id into v_sp;
  insert into public.sleepover_periods (tenant_id, shift_id, employee_id, start_ts, source)
  values (v_t, v_s, v_e1, ((v_day + 1) + time '02:00') at time zone v_tz, 'manual') returning id into v_sp2;
  perform pg_temp.as_owner();
  -- neither can be closed: whichever is ended overlaps the other (they start together)
  v_txt := pg_temp.try_as(v_mgr, format('select public.record_sleepover_period_end(%L, %L, %L)', v_sp, ((v_day + 1) + time '02:30') at time zone v_tz, 'Duplicated by a re-tap'));
  if v_txt not like 'sleepover_period_overlaps: another open period on the shift starts at the same time%' then
    fails := fails || coalesce('[E1a closing one of a same-start pair: ' || coalesce(v_txt, 'accepted') || '] ', '[E1a failure (message had a NULL part)]');
  end if;
  v_txt := pg_temp.try_as(v_mgr, format('select public.record_sleepover_period_end(%L, %L, %L)', v_sp2, ((v_day + 1) + time '02:30') at time zone v_tz, 'Duplicated by a re-tap'));
  if v_txt not like 'sleepover_period_overlaps: another open period on the shift starts at the same time%' then
    fails := fails || coalesce('[E1b closing the other of the pair: ' || coalesce(v_txt, 'accepted') || '] ', '[E1b failure (message had a NULL part)]');
  end if;
  -- the run lists the night (one of the pair is named)
  perform pg_temp.as_login(v_mgr);
  c := public.preview_payroll_run(v_p0, v_p1, v_today);
  perform pg_temp.as_owner();
  select count(*) into v_n from jsonb_array_elements(c->'entries') x, jsonb_array_elements(x->'pay_needs_review') y
   where y->>'reason' = 'sleepover_period_open' and y->>'shift_id' = v_s::text;
  if v_n <> 1 then
    fails := fails || coalesce(format('[E1c the night with the pair is not listed once: %s] ', c->'entries'), '[E1c failure (message had a NULL part)]');
  end if;
  -- a manager voids one (audited); the other then closes normally
  v_txt := pg_temp.try_as(v_mgr, format('select public.void_sleepover_period(%L, %L)', v_sp, 'Same start as the re-tap: voiding the duplicate'));
  if v_txt <> '' or exists (select 1 from public.sleepover_periods where id = v_sp) then
    fails := fails || coalesce('[E1d the void: ' || coalesce(v_txt, 'row remains') || '] ', '[E1d failure (message had a NULL part)]');
  end if;
  if (select count(*) from public.audit_logs where entity_id = v_sp and action = 'sleepover_period_voided' and old_data->>'id' = v_sp::text
        and new_data->>'reason' = 'Same start as the re-tap: voiding the duplicate') <> 1 then
    fails := fails || coalesce('[E1e the void was not audited] ', '[E1e failure (message had a NULL part)]');
  end if;
  v_txt := pg_temp.try_as(v_mgr, format('select public.record_sleepover_period_end(%L, %L, %L)', v_sp2, ((v_day + 1) + time '02:30') at time zone v_tz, 'Ending the real one'));
  if v_txt <> '' or (select end_ts from public.sleepover_periods where id = v_sp2) is distinct from ((v_day + 1) + time '02:30') at time zone v_tz then
    fails := fails || coalesce('[E1f the survivor did not close: ' || coalesce(v_txt, 'wrong end') || '] ', '[E1f failure (message had a NULL part)]');
  end if;

  -- ---- E2 a shift edited so the period's start is at or after its end ------------------------------------------------
  v_day := v_p0 + 2;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, is_sleepover)
  values (v_t, v_c, v_e1, v_day, '22:00', '07:00', 'completed', true) returning id into v_s;
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours)
  values (v_t, v_c, v_e1, v_s, (v_day + time '22:00') at time zone v_tz, ((v_day + 1) + time '07:00') at time zone v_tz, 9);
  insert into public.sleepover_periods (tenant_id, shift_id, employee_id, start_ts, source)
  values (v_t, v_s, v_e1, ((v_day + 1) + time '02:00') at time zone v_tz, 'manual') returning id into v_sp;
  -- the shift's times are edited: it now ends at 01:00, before the period's start
  update public.client_shifts set end_time = '01:00' where id = v_s;
  v_txt := pg_temp.try_as(v_mgr, format('select public.record_sleepover_period_end(%L, %L, %L)', v_sp, ((v_day + 1) + time '02:30') at time zone v_tz, 'Ending after the edit'));
  if v_txt not like 'sleepover_period_off_shift: the shift now ends at %, at or before this period''s start%or void the period%' then
    fails := fails || coalesce('[E2a an unclosable period was not told apart: ' || coalesce(v_txt, 'accepted') || '] ', '[E2a failure (message had a NULL part)]');
  end if;
  v_txt := pg_temp.try_as(v_mgr, format('select public.void_sleepover_period(%L, %L)', v_sp, 'Shift shortened past its start; voiding'));
  if v_txt <> '' or exists (select 1 from public.sleepover_periods where id = v_sp) then
    fails := fails || coalesce('[E2b the void of the off-shift period: ' || coalesce(v_txt, 'row remains') || '] ', '[E2b failure (message had a NULL part)]');
  end if;

  -- ---- E3 the overlap refusal says what blocks the end ---------------------------------------------------------------
  -- (a) an earlier open period: end that one first (no later than this one's start), then this one closes
  v_day := v_p0 + 3;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, is_sleepover)
  values (v_t, v_c, v_e1, v_day, '22:00', '07:00', 'completed', true) returning id into v_s;
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours)
  values (v_t, v_c, v_e1, v_s, (v_day + time '22:00') at time zone v_tz, ((v_day + 1) + time '07:00') at time zone v_tz, 9);
  insert into public.sleepover_periods (tenant_id, shift_id, employee_id, start_ts, source)
  values (v_t, v_s, v_e1, ((v_day + 1) + time '01:00') at time zone v_tz, 'manual') returning id into v_sp;
  insert into public.sleepover_periods (tenant_id, shift_id, employee_id, start_ts, source)
  values (v_t, v_s, v_e1, ((v_day + 1) + time '02:00') at time zone v_tz, 'manual') returning id into v_sp2;
  v_txt := pg_temp.try_as(v_mgr, format('select public.record_sleepover_period_end(%L, %L, %L)', v_sp2, ((v_day + 1) + time '03:00') at time zone v_tz, 'Ending the later one first'));
  if v_txt not like 'sleepover_period_overlaps: another period on the shift is still open from %01:00%, before this one''s start: end that one first%'
     or v_txt like '%end it no later than%' then
    fails := fails || coalesce('[E3a the earlier open period was not named: ' || coalesce(v_txt, 'accepted') || '] ', '[E3a failure (message had a NULL part)]');
  end if;
  v_txt := pg_temp.try_as(v_mgr, format('select public.record_sleepover_period_end(%L, %L, %L)', v_sp, ((v_day + 1) + time '02:00') at time zone v_tz, 'Ending the earlier one first'));
  if v_txt <> '' then
    fails := fails || coalesce('[E3b the earlier one did not end at this one''s start: ' || v_txt || '] ', '[E3b failure (message had a NULL part)]');
  end if;
  v_txt := pg_temp.try_as(v_mgr, format('select public.record_sleepover_period_end(%L, %L, %L)', v_sp2, ((v_day + 1) + time '03:00') at time zone v_tz, 'Now the later one'));
  if v_txt <> '' then
    fails := fails || coalesce('[E3c the later one did not close after: ' || v_txt || '] ', '[E3c failure (message had a NULL part)]');
  end if;
  -- (b) a covered start: void it, and log a correction period for any time past the closed one's end
  v_day := v_p0 + 4;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, is_sleepover)
  values (v_t, v_c, v_e1, v_day, '22:00', '07:00', 'completed', true) returning id into v_s;
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours)
  values (v_t, v_c, v_e1, v_s, (v_day + time '22:00') at time zone v_tz, ((v_day + 1) + time '07:00') at time zone v_tz, 9);
  insert into public.sleepover_periods (tenant_id, shift_id, employee_id, start_ts, end_ts, source)
  values (v_t, v_s, v_e1, ((v_day + 1) + time '04:00') at time zone v_tz, ((v_day + 1) + time '05:00') at time zone v_tz, 'manual');
  insert into public.sleepover_periods (tenant_id, shift_id, employee_id, start_ts, source)
  values (v_t, v_s, v_e1, ((v_day + 1) + time '04:30') at time zone v_tz, 'manual') returning id into v_sp;
  v_txt := pg_temp.try_as(v_mgr, format('select public.record_sleepover_period_end(%L, %L, %L)', v_sp, ((v_day + 1) + time '04:45') at time zone v_tz, 'Ending the covered one'));
  if v_txt not like 'sleepover_period_overlaps: this period''s start lies inside a closed period on the shift%void it (void_sleepover_period)%' then
    fails := fails || coalesce('[E3d a covered period was not told apart: ' || coalesce(v_txt, 'accepted') || '] ', '[E3d failure (message had a NULL part)]');
  end if;
  -- the correction path the message names: void the covered one, log a new period for the time past the closed one's end
  v_txt := pg_temp.try_as(v_mgr, format('select public.void_sleepover_period(%L, %L)', v_sp, 'Covered by the closed correction; voiding'));
  if v_txt <> '' then
    fails := fails || coalesce('[E3e the covered period did not void: ' || v_txt || '] ', '[E3e failure (message had a NULL part)]');
  end if;
  perform pg_temp.as_login(v_mgr);
  insert into public.sleepover_periods (tenant_id, shift_id, employee_id, start_ts, end_ts, source)
  values (v_t, v_s, v_e1, ((v_day + 1) + time '05:00') at time zone v_tz, ((v_day + 1) + time '05:30') at time zone v_tz, 'manual');
  perform pg_temp.as_owner();
  -- (c) the nearest later period's bound is one the end is accepted at
  v_day := v_p0 + 5;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, is_sleepover)
  values (v_t, v_c, v_e1, v_day, '22:00', '07:00', 'completed', true) returning id into v_s;
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours)
  values (v_t, v_c, v_e1, v_s, (v_day + time '22:00') at time zone v_tz, ((v_day + 1) + time '07:00') at time zone v_tz, 9);
  insert into public.sleepover_periods (tenant_id, shift_id, employee_id, start_ts, source)
  values (v_t, v_s, v_e1, ((v_day + 1) + time '01:00') at time zone v_tz, 'manual') returning id into v_sp;
  insert into public.sleepover_periods (tenant_id, shift_id, employee_id, start_ts, end_ts, source)
  values (v_t, v_s, v_e1, ((v_day + 1) + time '03:00') at time zone v_tz, ((v_day + 1) + time '04:00') at time zone v_tz, 'manual');
  v_txt := pg_temp.try_as(v_mgr, format('select public.record_sleepover_period_end(%L, %L, %L)', v_sp, ((v_day + 1) + time '03:30') at time zone v_tz, 'Overlapping the closed one'));
  if v_txt not like 'sleepover_period_overlaps%end it no later than %03:00%' then
    fails := fails || coalesce('[E3f the later bound was not suggested: ' || coalesce(v_txt, 'accepted') || '] ', '[E3f failure (message had a NULL part)]');
  end if;
  v_txt := pg_temp.try_as(v_mgr, format('select public.record_sleepover_period_end(%L, %L, %L)', v_sp, ((v_day + 1) + time '03:00') at time zone v_tz, 'Ending at the suggested bound'));
  if v_txt <> '' or (select end_ts from public.sleepover_periods where id = v_sp) is distinct from ((v_day + 1) + time '03:00') at time zone v_tz then
    fails := fails || coalesce('[E3g the suggested bound was refused: ' || coalesce(v_txt, 'wrong end') || '] ', '[E3g failure (message had a NULL part)]');
  end if;

  -- ---- E4 the pay run lists a covered open period, naming it, and the approval says why ----------------------------
  v_day := v_p0 + 6;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, is_sleepover)
  values (v_t, v_c, v_e1, v_day, '22:00', '07:00', 'completed', true) returning id into v_s;
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours)
  values (v_t, v_c, v_e1, v_s, (v_day + time '22:00') at time zone v_tz, ((v_day + 1) + time '07:00') at time zone v_tz, 9);
  insert into public.sleepover_periods (tenant_id, shift_id, employee_id, start_ts, end_ts, source)
  values (v_t, v_s, v_e1, ((v_day + 1) + time '02:00') at time zone v_tz, ((v_day + 1) + time '03:00') at time zone v_tz, 'manual');
  insert into public.sleepover_periods (tenant_id, shift_id, employee_id, start_ts, source)
  values (v_t, v_s, v_e1, ((v_day + 1) + time '02:30') at time zone v_tz, 'manual') returning id into v_sp;
  perform pg_temp.as_login(v_mgr);
  c := public.preview_payroll_run(v_p0, v_p1, v_today);
  perform pg_temp.as_owner();
  select count(*) into v_n from jsonb_array_elements(c->'entries') x, jsonb_array_elements(x->'pay_needs_review') y
   where y->>'reason' = 'sleepover_period_covered' and y->>'sleepover_period_id' = v_sp::text;
  if v_n <> 1 then
    fails := fails || coalesce(format('[E4a the covered period was not listed, naming it: %s] ', c->'entries'), '[E4a failure (message had a NULL part)]');
  end if;
  -- it is not a sleepover_period_open item, and nothing else about that night is listed twice
  select count(*) into v_n from jsonb_array_elements(c->'entries') x, jsonb_array_elements(x->'pay_needs_review') y
   where y->>'shift_id' = v_s::text;
  if v_n <> 1 then
    fails := fails || coalesce(format('[E4b the night''s review items are not exactly one: %s] ', c->'entries'), '[E4b failure (message had a NULL part)]');
  end if;
  -- the run is not approved while it stands; the refusal names it and what to do
  v_txt := pg_temp.try_as(v_mgr, format('select public.generate_payroll_run(%L, %L, %L)', v_p0, v_p1, v_plan));
  if v_txt <> '' then
    fails := fails || coalesce('[E4c the run did not generate: ' || v_txt || '] ', '[E4c failure (message had a NULL part)]');
  end if;
  select id into v_run from public.payroll_runs where tenant_id = v_t and period_start = v_p0 and status = 'draft' order by created_at desc limit 1;
  v_txt := pg_temp.try_as(v_mgr2, format('select public.approve_payroll_run(%L)', v_run));
  if v_txt not like 'PAYROLL_NEEDS_REVIEW:%void it%' then
    fails := fails || coalesce('[E4d the approval was not refused naming the covered period: ' || coalesce(v_txt, 'approved') || '] ', '[E4d failure (message had a NULL part)]');
  end if;
  -- resolved: void the covered period and the run is clean
  v_txt := pg_temp.try_as(v_mgr, format('select public.void_sleepover_period(%L, %L)', v_sp, 'Covered by the closed one; voiding'));
  if v_txt <> '' then
    fails := fails || coalesce('[E4e the covered period did not void: ' || v_txt || '] ', '[E4e failure (message had a NULL part)]');
  end if;
  v_txt := pg_temp.try_as(v_mgr, format('select public.generate_payroll_run(%L, %L, %L, %L)', v_p0, v_p1, v_plan, v_run));
  if v_txt <> '' then
    fails := fails || coalesce('[E4f the run did not regenerate: ' || v_txt || '] ', '[E4f failure (message had a NULL part)]');
  end if;
  select id into v_run from public.payroll_runs where tenant_id = v_t and period_start = v_p0 and status = 'draft' order by created_at desc limit 1;
  perform pg_temp.as_login(v_mgr);
  c := public.preview_payroll_run(v_p0, v_p1, v_today);
  perform pg_temp.as_owner();
  select count(*) into v_n from jsonb_array_elements(c->'entries') x, jsonb_array_elements(x->'pay_needs_review') y
   where y->>'shift_id' = v_s::text;
  if v_n <> 0 then
    fails := fails || coalesce(format('[E4g the resolved night is still listed: %s] ', c->'entries'), '[E4g failure (message had a NULL part)]');
  end if;
  v_txt := pg_temp.try_as(v_mgr2, format('select public.approve_payroll_run(%L)', v_run));
  if v_txt <> '' then
    fails := fails || coalesce('[E4h the resolved run did not approve: ' || v_txt || '] ', '[E4h failure (message had a NULL part)]');
  end if;

  -- ---- E5 hygiene ----------------------------------------------------------------------------------------------------
  -- a fresh open period for the hygiene checks
  v_day := v_p0 + 8;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, is_sleepover)
  values (v_t, v_c, v_e1, v_day, '22:00', '07:00', 'completed', true) returning id into v_s;
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours)
  values (v_t, v_c, v_e1, v_s, (v_day + time '22:00') at time zone v_tz, ((v_day + 1) + time '07:00') at time zone v_tz, 9);
  insert into public.sleepover_periods (tenant_id, shift_id, employee_id, start_ts, source)
  values (v_t, v_s, v_e1, ((v_day + 1) + time '02:00') at time zone v_tz, 'manual') returning id into v_sp2;
  v_txt := pg_temp.try_as(v_emp_u, format('select public.void_sleepover_period(%L, %L)', v_sp2, 'A worker may not void'));
  if v_txt not like 'forbidden%' then
    fails := fails || coalesce('[E5a a worker voided a period: ' || coalesce(v_txt, 'accepted') || '] ', '[E5a failure (message had a NULL part)]');
  end if;
  v_txt := pg_temp.try_as(v_aud, format('select public.void_sleepover_period(%L, %L)', v_sp2, 'An auditor may not void'));
  if v_txt not like 'auditor_read_only%' then
    fails := fails || coalesce('[E5b an auditor voided a period: ' || coalesce(v_txt, 'accepted') || '] ', '[E5b failure (message had a NULL part)]');
  end if;
  v_txt := pg_temp.try_as(v_other, format('select public.void_sleepover_period(%L, %L)', v_sp2, 'Another tenant''s manager'));
  if v_txt not like '%not found%' then
    fails := fails || coalesce('[E5c another tenant''s manager voided a period: ' || coalesce(v_txt, 'accepted') || '] ', '[E5c failure (message had a NULL part)]');
  end if;
  v_txt := pg_temp.try_as(v_mgr, format('select public.void_sleepover_period(%L, %L)', v_sp2, 'Voiding with a proper reason stated'));
  if v_txt <> '' or exists (select 1 from public.sleepover_periods where id = v_sp2) then
    fails := fails || coalesce('[E5d the void with a proper reason: ' || coalesce(v_txt, 'row remains') || '] ', '[E5d failure (message had a NULL part)]');
  end if;
  -- a closed period is not voided: corrections are new rows
  v_day := v_p0 + 7;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, is_sleepover)
  values (v_t, v_c, v_e1, v_day, '22:00', '07:00', 'completed', true) returning id into v_s;
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours)
  values (v_t, v_c, v_e1, v_s, (v_day + time '22:00') at time zone v_tz, ((v_day + 1) + time '07:00') at time zone v_tz, 9);
  insert into public.sleepover_periods (tenant_id, shift_id, employee_id, start_ts, end_ts, source)
  values (v_t, v_s, v_e1, ((v_day + 1) + time '02:00') at time zone v_tz, ((v_day + 1) + time '02:30') at time zone v_tz, 'manual') returning id into v_sp;
  v_txt := pg_temp.try_as(v_mgr, format('select public.void_sleepover_period(%L, %L)', v_sp, 'Voiding a closed one'));
  if v_txt not like 'sleepover_period_closed%' then
    fails := fails || coalesce('[E5e a closed period was voided: ' || coalesce(v_txt, 'accepted') || '] ', '[E5e failure (message had a NULL part)]');
  end if;
  v_txt := pg_temp.try_as(v_mgr, format('select public.void_sleepover_period(%L, %L)', v_sp, 'x'));
  if v_txt not like 'attendance_fix_reason_required%' then
    fails := fails || coalesce('[E5f a short reason was accepted: ' || coalesce(v_txt, 'accepted') || '] ', '[E5f failure (message had a NULL part)]');
  end if;
  -- the audit action is the server's: a login cannot write one
  v_txt := pg_temp.try_as(v_mgr, format('insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id) values (%L, %L, %L, %L, %L)', v_t, v_mgr, 'sleepover_period_voided', 'sleepover_period', v_sp));
  if v_txt = '' then
    fails := fails || coalesce('[E5g a login forged a sleepover_period_voided audit row] ', '[E5g failure (message had a NULL part)]');
  end if;
  if has_function_privilege('anon', 'public.void_sleepover_period(uuid, text)', 'execute') then
    fails := fails || coalesce('[E5h the void is callable by anon] ', '[E5h failure (message had a NULL part)]');
  end if;

  if fails is distinct from '' then raise exception 'sleepover_period_edges_regression FAIL: %', coalesce(fails, '<a failure message contained NULL; see the suite>'); end if;
  raise notice 'sleepover_period_edges_regression PASS';
end $suite$;

rollback;

-- Payroll lock, corrections and server-side shift pay (20260929050000_payroll_lock_server_pay). Runs in
-- CI against a database built from migrations; everything is rolled back.
--
-- Pins:
--   P  completing a shift prices shift_pay on the server from the award data (no browser, no fallback)
--   R  no determinable rate -> pay_status 'needs_review' at $0 with the reason + a manager notification;
--      recalculate_shift_pay (staff only) prices it once the classification is fixed
--   W  workers cannot INSERT/UPDATE/DELETE shift_pay; they still SELECT their own row
--   L  approved/paid runs and their entries are immutable outside correct_payroll_entry
--   N  a draft run with unpriced hours (pay_needs_review) cannot be approved
--   C  correct_payroll_entry: staff only, reason required, in place on an approved run (audit row,
--      run totals, super record), a next-run adjustment on a paid run (history untouched)
--   A  apply_payroll_adjustments folds pending adjustments into a draft run; discard_payroll_run_draft
--      releases them again
--   F  mismatch flags: a worker on their own entry, never someone else's; staff dismiss with a note
--   E  pay uses the award rate as at the shift date (a later increase does not reach it); a worker with
--      no SCHADS level goes to review (R1), never a default level
--   G  a worker cannot re-roster/reclassify their own shift, change its support item / service type,
--      approve / authorise / unlock it, insert it already completed or priced, or approve
--      their own hours overrun
--   H  server pay sums only the shift worker's own attendance and caps unapproved hours at the roster;
--      a worker cannot attach attendance to a colleague's shift
--   S  a manager/admin on the payroll cannot correct their own entry
--   V  new writing functions are VOLATILE SECURITY DEFINER with a pinned search_path

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_mgr uuid; v_admin uuid; v_emp uuid; v_emp2 uuid; v_e1 uuid; v_e2 uuid; v_c uuid;
  v_d date; v_s1 uuid; v_s2 uuid; v_tz text;
  v_run uuid; v_run2 uuid; v_run3 uuid; v_pe uuid; v_pe2 uuid; v_pe_other uuid; v_flag uuid;
  v_emp_mgr uuid; v_run_s uuid; v_pe_mgr uuid;
  v_j jsonb; v_n int; v_num numeric; v_txt text;
  fails text := '';
begin
  -- ---- fixtures -----------------------------------------------------------------------------
  insert into public.tenants (name, slug, timezone) values ('PLK', 'plk-' || substr(md5(random()::text),1,8), 'Australia/Sydney') returning id into v_t;
  v_tz := public.tenant_tz(v_t);
  v_mgr := gen_random_uuid(); v_admin := gen_random_uuid(); v_emp := gen_random_uuid(); v_emp2 := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 'plk-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'
    from unnest(array[v_mgr, v_admin, v_emp, v_emp2]) u;
  insert into public.profiles (id, tenant_id, full_name)
  values (v_mgr, v_t, 'PLK Manager'), (v_admin, v_t, 'PLK Admin'), (v_emp, v_t, 'PLK Worker'), (v_emp2, v_t, 'PLK Worker Two')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role)
  values (v_mgr, 'manager'), (v_admin, 'company_admin'), (v_emp, 'employee'), (v_emp2, 'employee')
  on conflict do nothing;
  insert into public.employees (tenant_id, user_id, full_name, is_active, schads_level, schads_pay_point, schads_employment_type)
  values (v_t, v_emp, 'PLK Worker', true, 2, 1, 'part_time') returning id into v_e1;
  insert into public.employees (tenant_id, user_id, full_name, is_active)
  values (v_t, v_emp2, 'PLK Worker Two', true) returning id into v_e2;
  insert into public.clients (tenant_id, name, segment) values (v_t, 'PLK Participant', 'ndis') returning id into v_c;

  -- deterministic award data: exactly one SACS FT/PT L2.1 row, $40/h
  delete from public.schads_pay_rates where tenant_id = v_t;
  insert into public.schads_pay_rates (tenant_id, classification_level, pay_point, description, base_hourly_rate,
    saturday_multiplier, sunday_multiplier, public_holiday_multiplier, evening_loading, night_loading,
    overtime_first_2h_multiplier, overtime_after_2h_multiplier, sleepover_allowance, broken_shift_allowance,
    is_active, effective_from, stream, employment_type, source)
  values (v_t, 2, 1, 'PLK L2.1', 40, 1.5, 2, 2.5, 0.125, 0.15, 1.5, 2, 60, 20, true, current_date - 365, 'sacs', 'full_time_part_time', 'award_default');

  -- a weekday in the past that is not a public holiday: last week's Wednesday
  v_d := date_trunc('week', current_date)::date - 5;
  delete from public.public_holidays where holiday_date = v_d;
  -- E1 (owner decision E): a later award increase, effective the day AFTER the shift, must not reach
  -- it — the shift is paid at the rate as at its date (P1 still expects $40/h, not $50/h)
  insert into public.schads_pay_rates (tenant_id, classification_level, pay_point, description, base_hourly_rate,
    saturday_multiplier, sunday_multiplier, public_holiday_multiplier, evening_loading, night_loading,
    overtime_first_2h_multiplier, overtime_after_2h_multiplier, sleepover_allowance, broken_shift_allowance,
    is_active, effective_from, stream, employment_type, source)
  values (v_t, 2, 1, 'PLK L2.1 increase', 50, 1.5, 2, 2.5, 0.125, 0.15, 1.5, 2, 60, 20, true, v_d + 1, 'sacs', 'full_time_part_time', 'award_default');

  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_t, v_c, v_e1, v_d, '09:00', '12:00', 'scheduled') returning id into v_s1;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_t, v_c, v_e2, v_d, '13:00', '15:00', 'scheduled') returning id into v_s2;
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours)
  values (v_t, v_c, v_e1, v_s1, (v_d + time '09:00') at time zone v_tz, (v_d + time '12:00') at time zone v_tz, 3);

  -- ============================================================================================
  -- P / R: completion prices shift_pay on the server
  -- ============================================================================================
  update public.client_shifts set status = 'completed', completed_at = now() where id in (v_s1, v_s2);

  select jsonb_build_object('status', pay_status, 'pay', pay_amount, 'hours', hours_worked, 'src', hours_source, 'rate', hourly_rate, 'level', schads_level)
    into v_j from public.shift_pay where shift_id = v_s1;
  if v_j is null then fails := fails || '[P1 no shift_pay row after completion] ';
  elsif v_j->>'status' <> 'calculated' or (v_j->>'pay')::numeric <> 120 or (v_j->>'hours')::numeric <> 3
        or v_j->>'src' <> 'attendance' or (v_j->>'level')::int <> 2 then
    fails := fails || '[P1 expected 3h x $40 = $120 from attendance: ' || v_j::text || '] ';
  end if;

  select jsonb_build_object('status', pay_status, 'pay', pay_amount, 'reason', review_reason) into v_j from public.shift_pay where shift_id = v_s2;
  if v_j is null or v_j->>'status' <> 'needs_review' or (v_j->>'pay')::numeric <> 0 or v_j->>'reason' <> 'no_schads_level' then
    fails := fails || '[R1 unclassified worker not flagged for review: ' || coalesce(v_j::text, 'no row') || '] ';
  end if;
  select count(*) into v_n from public.notifications where tenant_id = v_t and user_id in (v_mgr, v_admin) and title = 'Shift pay needs review';
  if v_n <> 2 then fails := fails || '[R2 managers/admins notified ' || v_n || ' times, expected 2] '; end if;

  -- ============================================================================================
  -- W: workers cannot write shift_pay; they read their own row
  -- ============================================================================================
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_emp, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.shift_pay where shift_id = v_s1;
  if v_n <> 1 then fails := fails || '[W1 worker cannot read their own shift pay] '; end if;
  select count(*) into v_n from public.shift_pay where shift_id = v_s2;
  if v_n <> 0 then fails := fails || '[W2 worker reads another worker''s shift pay] '; end if;
  update public.shift_pay set pay_amount = 9999 where shift_id = v_s1;
  get diagnostics v_n = row_count;
  if v_n <> 0 then fails := fails || '[W3 worker raised their own shift pay] '; end if;
  delete from public.shift_pay where shift_id = v_s1;
  get diagnostics v_n = row_count;
  if v_n <> 0 then fails := fails || '[W4 worker deleted shift pay] '; end if;
  begin
    insert into public.shift_pay (tenant_id, shift_id, employee_id, hours_worked, hourly_rate, pay_amount)
    values (v_t, v_s2, v_e1, 1, 30, 30);
    fails := fails || '[W5 worker inserted shift pay] ';
  exception when insufficient_privilege then null; when unique_violation then null; end;
  begin
    perform public.recalculate_shift_pay(v_s2);
    fails := fails || '[R3 worker ran recalculate_shift_pay] ';
  exception when insufficient_privilege then null; end;
  perform set_config('role', 'postgres', true); reset role;

  -- R4: fix the classification, a manager recalculates
  update public.employees set schads_level = 2, schads_pay_point = 1 where id = v_e2;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  begin
    v_j := public.recalculate_shift_pay(v_s2);
    if v_j->>'status' <> 'calculated' then fails := fails || '[R4 recalculation did not price: ' || v_j::text || '] '; end if;
  exception when others then fails := fails || '[R4 recalculation raised: ' || sqlerrm || '] '; end;
  perform set_config('role', 'postgres', true); reset role;
  -- no attendance: the rostered 2h at $40
  select pay_amount into v_num from public.shift_pay where shift_id = v_s2 and pay_status = 'calculated' and hours_source = 'roster';
  if v_num is distinct from 80.00 then fails := fails || '[R5 roster-priced pay ' || coalesce(v_num::text, 'null') || ' <> 80] '; end if;

  -- ============================================================================================
  -- G / H: a worker cannot steer the server's pay inputs
  -- ============================================================================================
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_emp, 'role', 'authenticated')::text, true);
  -- H1: a second closed attendance record on their own 3h shift (each record passes the per-record cap)
  begin
    insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours)
    values (v_t, v_c, v_e1, v_s1, (v_d + time '09:30') at time zone v_tz, (v_d + time '12:00') at time zone v_tz, 2.5);
  exception when others then fails := fails || '[H1 setup: worker could not add attendance to own shift: ' || sqlerrm || '] '; end;
  -- H2: attendance (their own employee id) attached to a colleague's shift
  begin
    insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours)
    values (v_t, v_c, v_e1, v_s2, (v_d + time '13:00') at time zone v_tz, (v_d + time '15:00') at time zone v_tz, 2);
    fails := fails || '[H2 worker attached attendance to a colleague''s shift] ';
  exception when insufficient_privilege then null; end;
  -- G1: stamping their own attendance as "overrun approved"
  begin
    update public.client_attendance set overrun_approved_at = now(), overrun_approved_by = v_emp
     where shift_id = v_s1 and employee_id = v_e1;
    fails := fails || '[G1 worker approved their own overrun] ';
  exception when insufficient_privilege then null; end;
  -- G2/G3: re-rostering their own shift / setting its classification
  begin
    update public.client_shifts set start_time = '08:00' where id = v_s1;
    fails := fails || '[G2 worker changed their shift times] ';
  exception when insufficient_privilege then null; end;
  begin
    update public.client_shifts set schads_level = 8 where id = v_s1;
    fails := fails || '[G3 worker set their shift classification] ';
  exception when insufficient_privilege then null; end;
  -- G4: recording a shift as already completed
  begin
    insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
    values (v_t, v_c, v_e1, v_d, '16:00', '18:00', 'completed');
    fails := fails || '[G4 worker inserted an already-completed shift] ';
  exception when insufficient_privilege then null; end;
  -- G5-G9 (owner decision C, 20260929090500): the fields that set the price, the funding, the
  -- approval and the locks of their own shift are the office's too
  begin
    update public.client_shifts set ndis_support_item_number = '01_011_0107_1_1' where id = v_s1;
    fails := fails || '[G5 worker changed their shift''s support item (its price)] ';
  exception when insufficient_privilege then null; end;
  begin
    update public.client_shifts set service_type = 'nursing' where id = v_s1;
    fails := fails || '[G5b worker changed their shift''s service type] ';
  exception when insufficient_privilege then null; end;
  begin
    update public.client_shifts set status = 'approved', approved_by = v_emp where id = v_s1;
    fails := fails || '[G6 worker approved their own shift] ';
  exception when insufficient_privilege then null; end;
  begin
    update public.client_shifts set authorization_status = 'authorized', provider_authorized_by = v_emp where id = v_s1;
    fails := fails || '[G7 worker authorised their own shift] ';
  exception when insufficient_privilege then null; end;
  begin
    update public.client_shifts set is_locked = false, shift_pay_locked = false where id = v_s1 and (is_locked or shift_pay_locked);
    get diagnostics v_n = row_count;
    if v_n > 0 then fails := fails || '[G8 worker unlocked their own shift] '; end if;
  exception when insufficient_privilege then null; end;
  begin
    insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, unit_price)
    values (v_t, v_c, v_e1, v_d + 1, '16:00', '18:00', 'scheduled', 999);
    fails := fails || '[G9 worker inserted a shift carrying a price] ';
  exception when insufficient_privilege then null; end;
  begin
    update public.client_shifts set notes = 'Arrived early', mileage_km = 4 where id = v_s1;
    get diagnostics v_n = row_count;
    if v_n <> 1 then fails := fails || '[G10 worker notes / mileage on own shift affected ' || v_n || ' rows] '; end if;
  exception when others then fails := fails || '[G10 worker refused notes / mileage on own shift: ' || sqlerrm || '] '; end;
  perform set_config('role', 'postgres', true); reset role;
  -- (the JWT is still the worker's after reset role; the fixture writes below act as the manager)
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);

  -- H3: repricing sums the worker's records but caps unapproved hours at the roster (3h), and alerts
  perform public._compute_shift_pay(v_s1, null);
  select jsonb_build_object('pay', pay_amount, 'hours', hours_worked, 'src', hours_source) into v_j from public.shift_pay where shift_id = v_s1;
  if (v_j->>'hours')::numeric <> 3 or (v_j->>'pay')::numeric <> 120 or v_j->>'src' <> 'attendance_capped_at_roster' then
    fails := fails || '[H3 duplicate attendance inflated pay: ' || coalesce(v_j::text, 'no row') || '] ';
  end if;
  select count(*) into v_n from public.shift_alerts where shift_id = v_s1 and alert_type = 'hours_over_roster' and status = 'open';
  if v_n <> 1 then fails := fails || '[H4 no hours_over_roster alert for the capped shift] '; end if;
  -- H5: a manager-approved extra record counts in full
  update public.client_attendance set overrun_approved_at = now(), overrun_approved_by = v_mgr
   where shift_id = v_s1 and employee_id = v_e1 and worked_hours = 2.5;
  perform public._compute_shift_pay(v_s1, null);
  select hours_worked into v_num from public.shift_pay where shift_id = v_s1;
  if v_num is distinct from 5.5 then fails := fails || '[H5 approved overrun not counted: ' || coalesce(v_num::text, 'null') || 'h] '; end if;
  -- put v_s1 back to its single 3h record for the rest of the test
  delete from public.client_attendance where shift_id = v_s1 and employee_id = v_e1 and worked_hours = 2.5;
  perform public._compute_shift_pay(v_s1, null);

  -- ============================================================================================
  -- N: unpriced hours block approval
  -- ============================================================================================
  insert into public.payroll_runs (tenant_id, run_number, period_start, period_end, status)
  values (v_t, 'PLK-N', current_date - 60, current_date - 47, 'draft') returning id into v_run3;
  insert into public.payroll_entries (tenant_id, payroll_run_id, employee_id, gross_pay, net_pay, breakdown_json)
  values (v_t, v_run3, v_e2, 0, 0, '{"pay_needs_review":[{"date":"2026-01-01","hours":3,"reason":"no_schads_level"}]}');
  begin
    update public.payroll_runs set status = 'approved', approved_at = now() where id = v_run3;
    fails := fails || '[N1 a run with unpriced hours was approved] ';
  exception when check_violation then
    if sqlerrm not like 'PAYROLL_NEEDS_REVIEW%' then fails := fails || '[N1 unexpected: ' || sqlerrm || '] '; end if;
  end;

  -- ============================================================================================
  -- L: approved run is locked
  -- ============================================================================================
  insert into public.payroll_runs (tenant_id, run_number, period_start, period_end, status, total_gross, total_tax, total_super, total_net)
  values (v_t, 'PLK-1', current_date - 14, current_date - 1, 'draft', 1500, 300, 180, 1200) returning id into v_run;
  insert into public.payroll_entries (tenant_id, payroll_run_id, employee_id, total_hours, gross_pay, tax_amount, super_amount, net_pay)
  values (v_t, v_run, v_e1, 25, 1000, 200, 120, 800) returning id into v_pe;
  insert into public.payroll_entries (tenant_id, payroll_run_id, employee_id, total_hours, gross_pay, tax_amount, super_amount, net_pay)
  values (v_t, v_run, v_e2, 12, 500, 100, 60, 400) returning id into v_pe_other;
  insert into public.super_records (tenant_id, employee_id, payroll_entry_id, payroll_run_id, super_amount, sg_amount, salary_sacrifice_amount, due_date)
  values (v_t, v_e1, v_pe, v_run, 120, 120, 0, current_date - 1);

  begin
    insert into public.payroll_runs (tenant_id, run_number, period_start, period_end, status)
    values (v_t, 'PLK-X', current_date - 14, current_date - 1, 'approved');
    fails := fails || '[L0 a run was created already approved] ';
  exception when check_violation then null; end;

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  update public.payroll_runs set status = 'approved', approved_at = now(), approved_by = v_mgr where id = v_run;
  get diagnostics v_n = row_count;
  if v_n <> 1 then fails := fails || '[L1 manager could not approve a clean draft] '; end if;

  begin
    update public.payroll_entries set gross_pay = 1100 where id = v_pe;
    fails := fails || '[L2 approved entry edited directly] ';
  exception when check_violation then null; end;
  begin
    update public.payroll_runs set total_gross = 1 where id = v_run;
    fails := fails || '[L3 approved run totals edited directly] ';
  exception when check_violation then null; end;
  begin
    delete from public.payroll_entries where id = v_pe_other;
    fails := fails || '[L4 approved entry deleted] ';
  exception when check_violation then null; end;
  begin
    insert into public.payroll_entries (tenant_id, payroll_run_id, employee_id, gross_pay, net_pay) values (v_t, v_run, v_e2, 1, 1);
    fails := fails || '[L5 entry added to an approved run] ';
  exception when check_violation then null; end;
  begin
    update public.payroll_runs set status = 'draft' where id = v_run;
    fails := fails || '[L6 approved run moved back to draft] ';
  exception when check_violation then null; end;
  begin
    delete from public.payroll_runs where id = v_run;
    fails := fails || '[L7 approved run deleted] ';
  exception when check_violation then null; end;
  begin
    update public.payroll_runs set notes = 'checked against timesheets' where id = v_run;
  exception when others then fails := fails || '[L8 notes on an approved run refused: ' || sqlerrm || '] '; end;
  perform set_config('role', 'postgres', true); reset role;

  -- ============================================================================================
  -- C: corrections
  -- ============================================================================================
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_emp, 'role', 'authenticated')::text, true);
  begin
    perform public.correct_payroll_entry(v_pe, 'I think I was underpaid by a lot', 2000, 400, 240, 1600);
    fails := fails || '[C1 a worker corrected their own pay] ';
  exception when insufficient_privilege then null; end;
  -- F1/F2: the worker flags their own entry, not someone else's
  begin
    v_flag := public.flag_payroll_entry(v_pe, 'Two hours on Tuesday are missing from this pay');
  exception when others then fails := fails || '[F1 worker could not flag own entry: ' || sqlerrm || '] '; end;
  begin
    perform public.flag_payroll_entry(v_pe_other, 'This colleague looks overpaid to me');
    fails := fails || '[F2 worker flagged a colleague''s entry] ';
  exception when insufficient_privilege then null; end;
  perform set_config('role', 'postgres', true); reset role;
  select count(*) into v_n from public.notifications where tenant_id = v_t and title = 'Pay mismatch flagged';
  if v_n < 1 then fails := fails || '[F3 managers not told about the flag] '; end if;

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  begin
    perform public.correct_payroll_entry(v_pe, 'short', 1080, 216, 129.6, 864);
    fails := fails || '[C2 correction without a proper reason accepted] ';
  exception when others then if sqlerrm not like 'reason_required%' then fails := fails || '[C2 unexpected: ' || sqlerrm || '] '; end if; end;
  begin
    v_j := public.correct_payroll_entry(v_pe, 'Tuesday 2h missing from attendance, confirmed with roster', 1080, 216, 129.6, 864, 27, null, v_flag);
    if v_j->>'kind' <> 'in_place' then fails := fails || '[C3 approved run not corrected in place: ' || v_j::text || '] '; end if;
  exception when others then fails := fails || '[C3 in-place correction raised: ' || sqlerrm || '] '; end;
  perform set_config('role', 'postgres', true); reset role;

  select gross_pay into v_num from public.payroll_entries where id = v_pe;
  if v_num is distinct from 1080.00 then fails := fails || '[C4 entry gross ' || coalesce(v_num::text, 'null') || ' <> 1080] '; end if;
  select total_gross into v_num from public.payroll_runs where id = v_run;
  if v_num is distinct from 1580.00 then fails := fails || '[C5 run total_gross ' || coalesce(v_num::text, 'null') || ' <> 1580] '; end if;
  select super_amount into v_num from public.super_records where payroll_entry_id = v_pe;
  if v_num is distinct from 129.60 then fails := fails || '[C6 super record ' || coalesce(v_num::text, 'null') || ' <> 129.60] '; end if;
  select count(*) into v_n from public.payroll_entry_corrections
   where payroll_entry_id = v_pe and kind = 'in_place' and corrected_by = v_mgr
     and (before_values->>'gross_pay')::numeric = 1000 and (after_values->>'gross_pay')::numeric = 1080 and delta_gross = 80;
  if v_n <> 1 then fails := fails || '[C7 no audit row with before/after] '; end if;
  select count(*) into v_n from public.audit_logs where entity_id = v_pe and action = 'payroll_entry_corrected';
  if v_n <> 1 then fails := fails || '[C8 no audit_logs row] '; end if;
  select status into v_txt from public.payroll_entry_flags where id = v_flag;
  if v_txt is distinct from 'resolved' then fails := fails || '[C9 flag not resolved by the correction: ' || coalesce(v_txt, 'null') || '] '; end if;
  if public._payroll_correction_active() then fails := fails || '[C10 correction flag left on after the RPC] '; end if;

  -- S1: a manager who is also on the payroll cannot correct their own entry
  insert into public.employees (tenant_id, user_id, full_name, is_active, schads_level, schads_pay_point)
  values (v_t, v_mgr, 'PLK Manager', true, 3, 1) returning id into v_emp_mgr;
  insert into public.payroll_runs (tenant_id, run_number, period_start, period_end, status)
  values (v_t, 'PLK-S', current_date - 120, current_date - 107, 'draft') returning id into v_run_s;
  insert into public.payroll_entries (tenant_id, payroll_run_id, employee_id, total_hours, gross_pay, tax_amount, super_amount, net_pay)
  values (v_t, v_run_s, v_emp_mgr, 10, 400, 80, 48, 320) returning id into v_pe_mgr;
  update public.payroll_runs set status = 'approved', approved_at = now() where id = v_run_s;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  begin
    perform public.correct_payroll_entry(v_pe_mgr, 'My own pay is short by two hours', 480, 96, 57.6, 384);
    fails := fails || '[S1 a manager corrected their own pay] ';
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  begin
    v_j := public.correct_payroll_entry(v_pe_mgr, 'Manager pay short by two hours, per roster', 480, 96, 57.6, 384);
  exception when others then fails := fails || '[S2 another admin could not correct the manager''s pay: ' || sqlerrm || '] '; end;
  perform set_config('role', 'postgres', true); reset role;

  -- paid run: corrections never edit history
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  update public.payroll_runs set status = 'paid' where id = v_run;
  get diagnostics v_n = row_count;
  if v_n <> 1 then fails := fails || '[C11 approved run could not be marked paid] '; end if;
  begin
    v_j := public.correct_payroll_entry(v_pe_other, 'Sleepover allowance missed for the 12th, per roster', 560, 112, 67.2, 448);
    if v_j->>'kind' <> 'next_run_adjustment' then fails := fails || '[C12 paid run corrected in place: ' || v_j::text || '] '; end if;
  exception when others then fails := fails || '[C12 paid-run correction raised: ' || sqlerrm || '] '; end;
  perform set_config('role', 'postgres', true); reset role;
  select gross_pay into v_num from public.payroll_entries where id = v_pe_other;
  if v_num is distinct from 500.00 then fails := fails || '[C13 paid entry was edited: gross ' || coalesce(v_num::text, 'null') || '] '; end if;
  select count(*) into v_n from public.payroll_entry_corrections
   where payroll_entry_id = v_pe_other and kind = 'next_run_adjustment' and adjustment_status = 'pending' and delta_gross = 60 and delta_net = 48;
  if v_n <> 1 then fails := fails || '[C14 no pending next-run adjustment] '; end if;

  -- ============================================================================================
  -- A: adjustments fold into the next draft; discarding the draft releases them
  -- ============================================================================================
  insert into public.payroll_runs (tenant_id, run_number, period_start, period_end, status)
  values (v_t, 'PLK-2', current_date, current_date + 13, 'draft') returning id into v_run2;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  begin
    v_j := public.apply_payroll_adjustments(v_run2);
    if (v_j->>'applied')::int <> 1 then fails := fails || '[A1 expected 1 adjustment applied: ' || v_j::text || '] '; end if;
  exception when others then fails := fails || '[A1 apply raised: ' || sqlerrm || '] '; end;
  perform set_config('role', 'postgres', true); reset role;
  select id, gross_pay into v_pe2, v_num from public.payroll_entries where payroll_run_id = v_run2 and employee_id = v_e2;
  if v_num is distinct from 60.00 then fails := fails || '[A2 adjustment-only entry gross ' || coalesce(v_num::text, 'null') || ' <> 60] '; end if;
  select total_gross into v_num from public.payroll_runs where id = v_run2;
  if v_num is distinct from 60.00 then fails := fails || '[A3 draft total ' || coalesce(v_num::text, 'null') || ' <> 60] '; end if;

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_emp, 'role', 'authenticated')::text, true);
  begin
    perform public.discard_payroll_run_draft(v_run2, 'wrong period selected for this run');
    fails := fails || '[A4 a worker discarded a draft run] ';
  exception when insufficient_privilege then null; end;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  begin
    perform public.discard_payroll_run_draft(v_run, 'this should never be allowed on paid');
    fails := fails || '[A5 a paid run was discarded] ';
  exception when others then if sqlerrm not like 'PAYROLL_LOCKED%' then fails := fails || '[A5 unexpected: ' || sqlerrm || '] '; end if; end;
  begin
    v_j := public.discard_payroll_run_draft(v_run2, 'wrong period selected for this run');
  exception when others then fails := fails || '[A6 discard raised: ' || sqlerrm || '] '; end;
  perform set_config('role', 'postgres', true); reset role;
  select count(*) into v_n from public.payroll_runs where id = v_run2;
  if v_n <> 0 then fails := fails || '[A7 discarded draft still exists] '; end if;
  select count(*) into v_n from public.payroll_entry_corrections where payroll_entry_id = v_pe_other and adjustment_status = 'pending' and applied_run_id is null;
  if v_n <> 1 then fails := fails || '[A8 adjustment not released back to pending] '; end if;

  -- F4: staff dismiss a flag with a note
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_flag := public.flag_payroll_entry(v_pe_other, 'Check the overtime hours against the roster');
  begin
    perform public.dismiss_payroll_entry_flag(v_flag, 'Roster confirms the overtime hours paid');
  exception when others then fails := fails || '[F4 dismiss raised: ' || sqlerrm || '] '; end;
  perform set_config('role', 'postgres', true); reset role;
  select status into v_txt from public.payroll_entry_flags where id = v_flag;
  if v_txt is distinct from 'dismissed' then fails := fails || '[F5 flag not dismissed] '; end if;

  -- writes to the audit tables are only through the RPCs
  if has_table_privilege('authenticated', 'public.payroll_entry_corrections', 'insert')
     or has_table_privilege('authenticated', 'public.payroll_entry_corrections', 'update')
     or has_table_privilege('authenticated', 'public.payroll_entry_flags', 'insert') then
    fails := fails || '[F6 authenticated can write the correction/flag tables directly] ';
  end if;

  -- ============================================================================================
  -- V: function hygiene
  -- ============================================================================================
  select string_agg(p.proname, ', ') into v_txt
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname in ('_compute_shift_pay', '_shift_pay_mark_review', '_notify_payroll_managers', 'tg_client_shift_compute_pay',
                       'recalculate_shift_pay', 'correct_payroll_entry', 'apply_payroll_adjustments', 'flag_payroll_entry',
                       'dismiss_payroll_entry_flag', 'discard_payroll_run_draft', '_payroll_recompute_run_totals',
                       'tg_attendance_worker_guard', 'tg_payroll_entry_lock')
     and (p.provolatile <> 'v' or not p.prosecdef
          or not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%'));
  if v_txt is not null then fails := fails || '[V1 not VOLATILE SECURITY DEFINER with search_path: ' || v_txt || '] '; end if;
  -- the shift guard is SECURITY INVOKER on purpose (20260929090500): it tells a worker's own API write
  -- (current_user = authenticated) from a write made inside a SECURITY DEFINER server function
  select count(*) into v_n from pg_proc p
   where p.oid = 'public.tg_client_shift_worker_pay_guard()'::regprocedure
     and p.provolatile = 'v' and not p.prosecdef
     and exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%');
  if v_n <> 1 then fails := fails || '[V1b tg_client_shift_worker_pay_guard is not VOLATILE SECURITY INVOKER with search_path] '; end if;
  if has_function_privilege('authenticated', 'public._compute_shift_pay(uuid,uuid)', 'execute')
     or has_function_privilege('authenticated', 'public._shift_pay_mark_review(uuid,text,jsonb,numeric,text,uuid)', 'execute') then
    fails := fails || '[V2 internal pay functions are client-callable] ';
  end if;

  if fails <> '' then raise exception 'PAYROLL LOCK REGRESSION FAILED: %', fails; end if;
  raise notice 'PAYROLL LOCK REGRESSION PASS';
end $$;

rollback;

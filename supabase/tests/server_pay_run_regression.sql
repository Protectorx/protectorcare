-- The server is the only writer of the pay run (20261225195500_server_pay_run_writes, SEC7 part d). Runs in CI against a
-- database built from migrations, in a rolled-back transaction, acting as real logins (role authenticated + JWT claims).
-- The fixture periods are relative to today (approval and payment are checked against today), except where a rule is
-- about a given year (the 2025-26 schedules).
--
-- Pins:
--   B  the business days: 7 after the pay day, past weekends and the organisation's public holidays (Payday Super)
--   P  the preview writes nothing, and only staff of the organisation may see it (not a worker, an auditor or no login)
--   C  generate saves the run as the server computed it: entries, super records (due 7 business days after the pay day),
--      cancellation pay marked paid, leave days recorded, travel folded into the net, totals, the audit row; a period
--      another run covers is refused (Q27), a draft of the same period is replaced only when named and only by its own
--      period, and run numbers never repeat
--   G  clients cannot insert, update or delete runs, entries or super records; a super record's batch link is set once,
--      to a batch of its own run; the super batch can lock its run as the caller; grants
--   A  approve: never by someone paid in the run; by another person than the generator, and than whoever corrected it,
--      unless the organisation allows a one-person payroll (then logged as a self-approval, naming the correction); with
--      MFA when the platform asks; refused while another run overlaps, when the run no longer matches its inputs, when
--      the totals reviewed changed, and when it has no payment date and its pay could fall in another income year (today
--      does, or the period ends within two weeks of 30 June); books the wage, PAYG and super bills; the review refusal
--      names what needs review
--   S  the second-approver setting: an admin's, with MFA, audited; nobody else changes it
--   M  mark paid: on a day that is not in the future nor before the approval, under the schedules the run was worked out
--      for; the super and the wage bill then fall due on that day's terms; the date is locked afterwards; notes
--   I  the pay run's inputs (a travel claim's link, a cancellation item's status) cannot be changed by a client, and the
--      ordinary writes still work
--   X  another organisation's staff cannot touch the run
--   E  SEC6's payroll gate (SEC7E): an organisation that may not use payroll now (switched off, not in its plan, or
--      expired) gets module_not_enabled from every pay-run function (discarding a draft included), and the super
--      batch's helper no status
--   Q  Q53: a run is generated and approved only once its period has ended where the organisation is (the preview still
--      works it out, and says so); a shift with no check-out is listed for review on its worker's entry, never dropped,
--      so the run is not approved until the check-out is recorded and the run generated again
--   W  Q54: the bills a run books come to the money paid out: the wage bill the net pay (a travel claim on a line of its
--      own), the PAYG bill the PAYG, the super bill the guarantee and the sacrifice on lines of their own; together the
--      gross plus the guarantee; each bill's total its lines'; a correction writes a draft bill again
--   F  Q65: a manager (not for their own record, with a reason, audited) records the real check-out of another worker's
--      open record, or one closed with no hours, care or HR, or voids it; a sleepover period's end; an HR check-out more
--      than 16 hours after the check-in is refused; the pay run lists a closed record with no hours and an open sleepover
--      period for review, naming the record; a manual entry inside a run that is no longer a draft is not approved;
--      (Q65B) a sleepover period's end is capped at the shift's end and refused over another period on the shift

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
  v_t uuid; v_t2 uuid; v_mgr1 uuid := gen_random_uuid(); v_mgr2 uuid := gen_random_uuid(); v_admin uuid := gen_random_uuid();
  v_emp_u uuid := gen_random_uuid(); v_aud uuid := gen_random_uuid(); v_other uuid := gen_random_uuid();
  v_e1 uuid; v_e0 uuid; v_ea uuid; v_c uuid; v_s uuid; v_tz text; v_d date; v_p0 date; v_p1 date; v_today date; v_plan date;
  v_run uuid; v_run2 uuid; v_run3 uuid; v_run4 uuid; v_run5 uuid; v_jun1 uuid; v_jun2 uuid; v_item uuid; v_item2 uuid; v_km uuid; v_km_amt numeric; v_leave uuid; v_batch uuid; v_batch2 uuid; v_batch3 uuid;
  r jsonb; c jsonb; v_n int; v_txt text; v_err_text text; v_pe uuid; v_case int; v_q0 date; v_run6 uuid; v_run7 uuid; v_w0 date; v_sac numeric; v_f0 date; v_a1 uuid; v_a2 uuid; v_a3 uuid; v_a4 uuid; v_a5 uuid; v_sp uuid; v_me uuid;
  fails text := '';
begin
  -- ---- fixtures (as the owner) ----------------------------------------------------------------------------------
  insert into public.tenants (name, slug, timezone) values ('SPR', 'spr-' || substr(md5(random()::text), 1, 8), 'Australia/Sydney') returning id into v_t;
  insert into public.tenants (name, slug, timezone) values ('SPR other', 'spr2-' || substr(md5(random()::text), 1, 8), 'Australia/Sydney') returning id into v_t2;
  -- SEC6 (20261226060300): payroll's data needs the module switched on and in the plan (section E takes it away)
  update public.tenants set plan = 'enterprise' where id in (v_t, v_t2);
  insert into public.tenant_modules (tenant_id, module_id, is_enabled)
  select x.tid, y.mid, true from unnest(array[v_t, v_t2]) as x(tid), unnest(public.plan_default_modules('enterprise')) as y(mid)
  on conflict (tenant_id, module_id) do update set is_enabled = true;
  v_tz := public.tenant_tz(v_t);
  v_today := (now() at time zone v_tz)::date;
  -- the fortnight that ended three Sundays ago (Monday v_p0 to Sunday v_p1), and the next one after it, which ended last
  -- Sunday (a run is generated only once its period has ended, Q53)
  v_p0 := date_trunc('week', v_today)::date - 28;
  v_p1 := v_p0 + 13;
  -- the replacement run's planned pay day: the period's last day, so marking it paid today moves its dates (M2); on
  -- the few days a year when that would cross a change of schedules or income year, today
  v_plan := CASE WHEN public._payroll_schedules_for(v_p1) IS NOT DISTINCT FROM public._payroll_schedules_for(v_today)
                  AND public._payroll_income_year(v_p1) = public._payroll_income_year(v_today) THEN v_p1 ELSE v_today END;
  insert into auth.users (id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, aud, role)
  select u, 'spr-' || substr(md5(random()::text), 1, 10) || '@example.test', crypt('x', gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated', 'authenticated'
    from unnest(array[v_mgr1, v_mgr2, v_admin, v_emp_u, v_aud, v_other]) u;
  insert into public.profiles (id, tenant_id, full_name)
  values (v_mgr1, v_t, 'SPR Manager One'), (v_mgr2, v_t, 'SPR Manager Two'), (v_admin, v_t, 'SPR Admin'), (v_emp_u, v_t, 'SPR Worker'),
         (v_aud, v_t, 'SPR Auditor'), (v_other, v_t2, 'SPR Other Manager')
  on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role)
  values (v_mgr1, 'manager'), (v_mgr2, 'manager'), (v_admin, 'company_admin'), (v_emp_u, 'employee'), (v_aud, 'auditor'), (v_other, 'manager')
  on conflict do nothing;
  insert into public.employees (tenant_id, user_id, full_name, is_active, schads_level, schads_pay_point, schads_employment_type, weekly_capacity_hours)
  values (v_t, v_emp_u, 'SPR Worker', true, 2, 1, 'part_time', 38) returning id into v_e1;
  insert into public.employees (tenant_id, full_name, is_active, schads_level, schads_pay_point, schads_employment_type)
  values (v_t, 'SPR Unclassified', true, null, null, 'part_time') returning id into v_e0;
  -- the admin is also paid through payroll
  insert into public.employees (tenant_id, user_id, full_name, is_active, schads_level, schads_pay_point, schads_employment_type)
  values (v_t, v_admin, 'SPR Admin', true, 2, 1, 'part_time') returning id into v_ea;
  insert into public.clients (tenant_id, name, segment) values (v_t, 'SPR Participant', 'ndis') returning id into v_c;
  delete from public.schads_pay_rates where tenant_id = v_t;
  insert into public.schads_pay_rates (tenant_id, classification_level, pay_point, description, base_hourly_rate,
    saturday_multiplier, sunday_multiplier, public_holiday_multiplier, evening_loading, night_loading,
    overtime_first_2h_multiplier, overtime_after_2h_multiplier, sleepover_allowance, broken_shift_allowance,
    is_active, effective_from, stream, employment_type, source)
  values (v_t, 2, 1, 'SPR L2.1', 36.22, 1.5, 2, 2.5, 0.125, 0.15, 1.5, 2, 62.87, 21.81, true, '2025-01-01', 'sacs', 'full_time_part_time', 'award_default');
  delete from public.public_holidays where holiday_date between '2026-05-01' and v_today + 90;
  -- the worker's fortnight: three 8-hour weekday shifts (Tuesday to Thursday); the admin one (Friday)
  foreach v_d in array array[v_p0 + 1, v_p0 + 2, v_p0 + 3] loop
    insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
    values (v_t, v_c, v_e1, v_d, '09:00', '17:00', 'scheduled') returning id into v_s;
    insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours)
    values (v_t, v_c, v_e1, v_s, (v_d + time '09:00') at time zone v_tz, (v_d + time '17:00') at time zone v_tz, 8);
  end loop;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_t, v_c, v_ea, v_p0 + 4, '18:00', '21:00', 'scheduled') returning id into v_s;
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours)
  values (v_t, v_c, v_ea, v_s, ((v_p0 + 4) + time '18:00') at time zone v_tz, ((v_p0 + 4) + time '21:00') at time zone v_tz, 3);
  -- annual leave on the second Wednesday, cancellation pay owed, a travel claim not yet paid
  insert into public.leave_requests (tenant_id, employee_id, type, status, start_date, end_date)
  values (v_t, v_e1, 'annual', 'approved', v_p0 + 9, v_p0 + 9) returning id into v_leave;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_t, v_c, v_e1, v_p0 + 10, '09:00', '12:00', 'cancelled') returning id into v_s;
  insert into public.cancellation_pay_items (tenant_id, employee_id, shift_id, shift_date, window_start, window_end, hours, amount_estimate, status)
  values (v_t, v_e1, v_s, v_p0 + 10, '09:00', '12:00', 3, 108.66, 'pending') returning id into v_item;
  -- (SEC2 F2: the server prices it at the ATO rate, whatever the amount sent; read back)
  insert into public.km_reimbursements (tenant_id, employee_id, distance_km, rate_per_km, total_amount)
  values (v_t, v_e1, 30, 0.85, 25.50) returning id, total_amount into v_km, v_km_amt;
  -- a run made before the server numbered runs: the numbers carry on from it
  perform set_config('session_replication_role', 'replica', true);
  insert into public.payroll_runs (tenant_id, run_number, period_start, period_end, status) values (v_t, 'PAY-0041', '2025-03-03', '2025-03-16', 'paid');
  perform set_config('session_replication_role', 'origin', true);

  -- ==============================================================================================================
  -- B: business days (a holiday of the organisation's state on Wednesday 22 July 2026)
  -- ==============================================================================================================
  if public._payroll_super_due_date(v_t, '2026-07-19') is distinct from '2026-07-28'::date
     or public._payroll_super_due_date(v_t, '2026-07-22') is distinct from '2026-07-31'::date then
    fails := fails || coalesce('[B1 7 business days after the pay day] ', '[B1 failure (message had a NULL part)]');
  end if;
  insert into public.public_holidays (jurisdiction, holiday_date, name, source) values ('NSW', '2026-07-22', 'SPR holiday', 'manual_seed');
  if public._payroll_super_due_date(v_t, '2026-07-19') is distinct from '2026-07-29'::date then
    fails := fails || coalesce('[B2 a public holiday is not a business day] ', '[B2 failure (message had a NULL part)]');
  end if;
  delete from public.public_holidays where holiday_date = '2026-07-22' and name = 'SPR holiday';

  -- ==============================================================================================================
  -- P: the preview
  -- ==============================================================================================================
  perform pg_temp.as_login(v_mgr1);
  r := public.preview_payroll_run(v_p0, v_p1);
  perform pg_temp.as_owner();
  select count(*) into v_n from public.payroll_runs where tenant_id = v_t and run_number <> 'PAY-0041';
  if v_n <> 0 or jsonb_array_length(r->'entries') is distinct from 2 or (r->>'pay_date_is_period_end')::boolean is distinct from true
     or (r->>'period_ended')::boolean is distinct from true then
    fails := fails || coalesce(format('[P1 preview: %s runs, %s] ', v_n, r - 'entries'), '[P1 failure (message had a NULL part)]');
  end if;
  v_txt := pg_temp.try_as(v_emp_u, format('select public.preview_payroll_run(%L, %L)', v_p0, v_p1));
  if v_txt not like 'forbidden%' then fails := fails || coalesce('[P2 the worker: ' || v_txt || '] ', '[P2 failure (message had a NULL part)]'); end if;
  v_txt := pg_temp.try_as(v_aud, format('select public.preview_payroll_run(%L, %L)', v_p0, v_p1));
  if v_txt not like 'auditor_read_only%' then fails := fails || coalesce('[P2 the auditor: ' || v_txt || '] ', '[P2 failure (message had a NULL part)]'); end if;
  begin
    perform set_config('role', 'authenticated', true); perform set_config('request.jwt.claims', '', true);
    r := public.preview_payroll_run(v_p0, v_p1);
    perform pg_temp.as_owner();
    fails := fails || coalesce('[P2 no login saw the preview] ', '[P2 failure (message had a NULL part)]');
  exception when others then
    perform pg_temp.as_owner();
    if sqlerrm <> 'unauthenticated' then fails := fails || coalesce('[P2 no login: ' || sqlerrm || '] ', '[P2 failure (message had a NULL part)]'); end if;
  end;

  -- ==============================================================================================================
  -- C: generate
  -- ==============================================================================================================
  c := public._payroll_run_compute(v_t, v_p0, v_p1, '{}');
  perform pg_temp.as_login(v_mgr1);
  r := public.generate_payroll_run(v_p0, v_p1);
  perform pg_temp.as_owner();
  v_run := (r->>'run_id')::uuid;
  if r->>'run_number' is distinct from 'PAY-0042' or (r->>'entries')::int is distinct from 2 then
    fails := fails || coalesce(format('[C1 generate: %s] ', r), '[C1 failure (message had a NULL part)]');
  end if;
  select count(*) into v_n from public.payroll_runs
   where id = v_run and status = 'draft' and created_by = v_mgr1 and payment_date is null
     and covered_from = (c->>'covered_from')::timestamptz and covered_to = (c->>'covered_to')::timestamptz;
  -- (Q52: the digest covers the travel claims the run holds)
  if v_n <> 1 or not exists (select 1 from public.payroll_run_digests where payroll_run_id = v_run and digest = public._payroll_compute_digest(public._payroll_with_travel(c, v_t, v_p0, v_p1, v_run))) then
    fails := fails || coalesce('[C1 the run row or its digest is not as computed] ', '[C1 failure (message had a NULL part)]');
  end if;
  if (select total_net from public.payroll_runs where id = v_run) is distinct from (select sum(net_pay) from public.payroll_entries where payroll_run_id = v_run)
     or (select total_gross from public.payroll_runs where id = v_run) is distinct from (select sum(gross_pay) from public.payroll_entries where payroll_run_id = v_run) then
    fails := fails || coalesce('[C1b the run''s totals are not its entries''] ', '[C1b failure (message had a NULL part)]');
  end if;
  v_txt := pg_temp.try_as(v_mgr1, format('select public.generate_payroll_run(%L, %L)', v_p1, v_p0));
  if v_txt not like 'payroll_period_invalid%' then fails := fails || coalesce('[C1c a period ending before it starts: ' || v_txt || '] ', '[C1c failure (message had a NULL part)]'); end if;
  v_txt := pg_temp.try_as(v_mgr1, format('select public.generate_payroll_run(%L, %L, %L)', v_p0, v_p1, v_p0 - 1));
  if v_txt not like 'payroll_payment_date_invalid%' then fails := fails || coalesce('[C1d paid before the period starts: ' || v_txt || '] ', '[C1d failure (message had a NULL part)]'); end if;
  v_txt := pg_temp.try_as(v_mgr1, format('select public.generate_payroll_run(%L, %L, %L)', v_p0, v_p1, v_p1 + 91));
  if v_txt not like 'payroll_payment_date_invalid%' then fails := fails || coalesce('[C1d paid 91 days after the period: ' || v_txt || '] ', '[C1d failure (message had a NULL part)]'); end if;
  -- the worker's entry: the computed amounts, and the travel claim added to the net only
  select count(*) into v_n from public.payroll_entries pe, jsonb_array_elements(c->'entries') x
   where pe.payroll_run_id = v_run and pe.employee_id = v_e1 and x->>'employee_id' = v_e1::text
     and pe.gross_pay = (x->>'gross_pay')::numeric and pe.tax_amount = (x->>'tax_amount')::numeric
     and pe.super_amount = (x->>'super_amount')::numeric and pe.net_pay = round((x->>'net_pay')::numeric + v_km_amt, 2)
     and (pe.breakdown_json->'reimbursements'->>'km_travel')::numeric = round(v_km_amt, 2) and pe.leave_hours = 7.6;
  if v_n <> 1 then
    fails := fails || coalesce(format('[C2 the entry is not as computed: %s] ', (select to_jsonb(pe) - 'breakdown_json' from public.payroll_entries pe where pe.payroll_run_id = v_run and pe.employee_id = v_e1)), '[C2 failure (message had a NULL part)]');
  end if;
  -- the super records: due 7 business days after the pay day (the period's end until the run is paid)
  select count(*) into v_n from public.super_records where payroll_run_id = v_run and due_date = public._payroll_super_due_date(v_t, v_p1);
  if v_n <> 2 then fails := fails || coalesce(format('[C3 super records due 7 business days after the period end: %s] ', v_n), '[C3 failure (message had a NULL part)]'); end if;
  if (select count(*) from public.cancellation_pay_items where id = v_item and status = 'paid' and payroll_run_id = v_run) <> 1
     or (select count(*) from public.km_reimbursements where id = v_km and added_to_payroll and payroll_run_id = v_run) <> 1
     or (select count(*) from public.payroll_leave_days where payroll_run_id = v_run and leave_request_id = v_leave and leave_date = v_p0 + 9 and hours = 7.6 and kind = 'leave') <> 1
     or (select count(*) from public.audit_logs where entity_id = v_run and action = 'created' and user_id = v_mgr1) <> 1 then
    fails := fails || coalesce('[C4 cancellation pay, travel, leave days or the audit row not written] ', '[C4 failure (message had a NULL part)]');
  end if;
  -- Q27: the same period again is refused while the draft stands; replaced only when named, by its own period
  v_txt := pg_temp.try_as(v_mgr1, format('select public.generate_payroll_run(%L, %L)', v_p0, v_p1));
  if v_txt not like 'payroll_period_overlaps: PAY-0042 (draft%replace that draft%' then
    fails := fails || coalesce('[C5 the same period again: ' || v_txt || '] ', '[C5 failure (message had a NULL part)]');
  end if;
  v_txt := pg_temp.try_as(v_mgr1, format('select public.generate_payroll_run(%L, %L)', v_p0 + 7, v_p1 + 7));
  if v_txt not like 'payroll_period_overlaps: PAY-0042%' or v_txt like '%replace that draft%' then
    fails := fails || coalesce('[C6 an overlapping period: ' || v_txt || '] ', '[C6 failure (message had a NULL part)]');
  end if;
  v_txt := pg_temp.try_as(v_mgr1, format('select public.generate_payroll_run(%L, %L, null, %L)', v_p0 + 7, v_p1 + 7, v_run));
  if v_txt not like 'payroll_period_overlaps%' then fails := fails || coalesce('[C6b replaced by another period: ' || v_txt || '] ', '[C6b failure (message had a NULL part)]'); end if;
  perform pg_temp.as_login(v_mgr1);
  -- (with its planned payment date: the approval below then never asks for one, whatever day the suite runs)
  r := public.generate_payroll_run(v_p0, v_p1, v_plan, v_run);
  perform pg_temp.as_owner();
  v_run2 := (r->>'run_id')::uuid;
  if r->>'run_number' is distinct from 'PAY-0043' or exists (select 1 from public.payroll_runs where id = v_run)
     or (select count(*) from public.cancellation_pay_items where id = v_item and status = 'paid' and payroll_run_id = v_run2) <> 1
     or (select count(*) from public.km_reimbursements where id = v_km and payroll_run_id = v_run2) <> 1
     or (select count(*) from public.payroll_leave_days where leave_request_id = v_leave) <> 1 then
    fails := fails || coalesce(format('[C7 the draft was not replaced cleanly: %s] ', r), '[C7 failure (message had a NULL part)]');
  end if;

  -- ==============================================================================================================
  -- G: no client writes; the batch link; the super batch's lock
  -- ==============================================================================================================
  foreach v_txt in array array[
      format('insert into public.payroll_runs (tenant_id, run_number, period_start, period_end) values (%L, %L, %L, %L)', v_t, 'PAY-9999', v_p1 + 30, v_p1 + 43),
      format('update public.payroll_runs set covered_to = now() where id = %L', v_run2),
      format('update public.payroll_entries set breakdown_json = %L where payroll_run_id = %L', '{}', v_run2),
      format('delete from public.payroll_entries where payroll_run_id = %L', v_run2),
      format('update public.super_records set super_amount = 0 where payroll_run_id = %L', v_run2),
      format('delete from public.payroll_runs where id = %L', v_run2)] loop
    v_err_text := pg_temp.try_as(v_mgr1, v_txt);
    if v_err_text not like 'permission denied%' then
      fails := fails || coalesce(format('[G1 a client wrote (%s): %s] ', v_err_text, v_txt), '[G1 failure (message had a NULL part)]');
    end if;
  end loop;
  insert into public.super_batches (tenant_id, payroll_run_id, provider, status) values (v_t, v_run2, 'beam', 'draft') returning id into v_batch;
  insert into public.super_batches (tenant_id, payroll_run_id, provider, status) values (v_t, null, 'beam', 'draft') returning id into v_batch2;
  v_txt := pg_temp.try_as(v_mgr1, format('update public.super_records set batch_id = %L where payroll_run_id = %L', v_batch2, v_run2));
  if v_txt not like 'super_batch_link_invalid%' then fails := fails || coalesce('[G2 linked to another run''s batch: ' || v_txt || '] ', '[G2 failure (message had a NULL part)]'); end if;
  v_txt := pg_temp.try_as(v_mgr1, format('update public.super_records set batch_id = %L where payroll_run_id = %L', v_batch, v_run2));
  if v_txt <> '' or (select count(*) from public.super_records where payroll_run_id = v_run2 and batch_id = v_batch) <> 2 then
    fails := fails || coalesce('[G2 the super batch link is not writable: ' || v_txt || '] ', '[G2 failure (message had a NULL part)]');
  end if;
  v_txt := pg_temp.try_as(v_mgr1, format('update public.super_records set batch_id = null where payroll_run_id = %L', v_run2));
  if v_txt not like 'super_batch_link_invalid%' then fails := fails || coalesce('[G2 a batch link cleared: ' || v_txt || '] ', '[G2 failure (message had a NULL part)]'); end if;
  insert into public.super_batches (tenant_id, payroll_run_id, provider, status) values (v_t, v_run2, 'beam', 'draft') returning id into v_batch3;
  v_txt := pg_temp.try_as(v_mgr1, format('update public.super_records set batch_id = %L where payroll_run_id = %L', v_batch3, v_run2));
  if v_txt not like 'super_batch_link_invalid%' then fails := fails || coalesce('[G2 a linked record moved to another batch: ' || v_txt || '] ', '[G2 failure (message had a NULL part)]'); end if;
  update public.super_records set batch_id = null where payroll_run_id = v_run2;
  -- the super batch (run as the caller) locks the run through the server: its status, for its own organisation only
  perform pg_temp.as_login(v_mgr1);
  v_txt := public.payroll_run_status_for_super_batch(v_run2);
  perform pg_temp.as_owner();
  if v_txt is distinct from 'draft' then fails := fails || coalesce('[G3 the super batch could not lock its run: ' || coalesce(v_txt, 'null') || '] ', '[G3 failure (message had a NULL part)]'); end if;
  perform pg_temp.as_login(v_other);
  v_txt := public.payroll_run_status_for_super_batch(v_run2);
  perform pg_temp.as_owner();
  if v_txt is not null then fails := fails || coalesce('[G3 another organisation''s run locked] ', '[G3 failure (message had a NULL part)]'); end if;
  perform pg_temp.as_login(v_emp_u);
  v_txt := public.payroll_run_status_for_super_batch(v_run2);
  perform pg_temp.as_owner();
  if v_txt is not null then fails := fails || coalesce('[G3 a worker locked a run] ', '[G3 failure (message had a NULL part)]'); end if;
  v_txt := pg_temp.try_as(v_mgr1, format('select 1 from public.payroll_runs where id = %L for no key update', v_run2));
  if v_txt not like 'permission denied%' then fails := fails || coalesce('[G3 a client locks runs directly: ' || v_txt || '] ', '[G3 failure (message had a NULL part)]'); end if;

  -- ==============================================================================================================
  -- A: approve
  -- ==============================================================================================================
  v_txt := pg_temp.try_as(v_mgr1, format('select public.approve_payroll_run(%L)', v_run2));
  if v_txt not like 'second_approver_required%' then fails := fails || coalesce('[A1 the creator: ' || v_txt || '] ', '[A1 failure (message had a NULL part)]'); end if;
  v_txt := pg_temp.try_as(v_admin, format('select public.approve_payroll_run(%L)', v_run2));
  if v_txt not like 'approver_paid_in_run%' then fails := fails || coalesce('[A1 someone paid in the run: ' || v_txt || '] ', '[A1 failure (message had a NULL part)]'); end if;
  v_txt := pg_temp.try_as(v_mgr2, format('select public.approve_payroll_run(%L)', v_run2), 'aal1');
  if v_txt not like 'mfa_required%' then fails := fails || coalesce('[A1 without MFA: ' || v_txt || '] ', '[A1 failure (message had a NULL part)]'); end if;
  v_txt := pg_temp.try_as(v_mgr2, format('select public.approve_payroll_run(%L, 1.23)', v_run2));
  if v_txt not like 'payroll_run_changed%' then fails := fails || coalesce('[A1b totals reviewed changed: ' || v_txt || '] ', '[A1b failure (message had a NULL part)]'); end if;
  -- the run no longer matches its attendance: refused, naming the worker; restored, it approves
  update public.client_attendance set worked_hours = 7.5 where employee_id = v_e1 and (check_in at time zone v_tz)::date = v_p0 + 1;
  v_txt := pg_temp.try_as(v_mgr2, format('select public.approve_payroll_run(%L)', v_run2));
  if v_txt not like 'payroll_run_stale: run PAY-0043%SPR Worker%' then fails := fails || coalesce('[A2 a stale run: ' || v_txt || '] ', '[A2 failure (message had a NULL part)]'); end if;
  update public.client_attendance set worked_hours = 8 where employee_id = v_e1 and (check_in at time zone v_tz)::date = v_p0 + 1;
  -- another run over the period (written past the server, as old data might be): refused
  insert into public.payroll_runs (tenant_id, run_number, period_start, period_end, status) values (v_t, 'PAY-0900', v_p0 + 7, v_p1, 'draft') returning id into v_run3;
  v_txt := pg_temp.try_as(v_mgr2, format('select public.approve_payroll_run(%L)', v_run2));
  if v_txt not like 'payroll_period_overlaps: PAY-0043 overlaps PAY-0900%' then fails := fails || coalesce('[A3 another run overlaps: ' || v_txt || '] ', '[A3 failure (message had a NULL part)]'); end if;
  delete from public.payroll_runs where id = v_run3;
  insert into public.payroll_runs (tenant_id, run_number, period_start, period_end, status, payment_date)
  values (v_t, 'PAY-0960', '2024-03-04', '2024-03-17', 'draft', '2024-03-18') returning id into v_run3;
  v_txt := pg_temp.try_as(v_mgr2, format('select public.approve_payroll_run(%L)', v_run3));
  if v_txt not like 'payroll_run_stale: run PAY-0960 was not generated by the server%' then
    fails := fails || coalesce('[A3b a run the server did not generate: ' || v_txt || '] ', '[A3b failure (message had a NULL part)]');
  end if;
  delete from public.payroll_runs where id = v_run3;
  perform pg_temp.as_login(v_mgr2);
  r := public.approve_payroll_run(v_run2, (select total_net from public.payroll_runs where id = v_run2));
  perform pg_temp.as_owner();
  if (select count(*) from public.payroll_runs where id = v_run2 and status = 'approved' and approved_by = v_mgr2 and approved_at is not null) <> 1
     or jsonb_array_length(r->'bills') is distinct from 3 or (r->>'self_approved')::boolean is distinct from false
     or (select count(*) from public.invoices where source_id = v_run2 and invoice_type = 'vendor_bill' and status = 'draft'
           and ((source_type = 'payroll' and invoice_number like 'WAGE-%' and due_date = v_plan) or (source_type = 'payroll_tax' and invoice_number like 'TAX-%' and due_date = v_p1 + 28)
                or (source_type = 'payroll_super' and invoice_number like 'SUPER-%' and due_date = public._payroll_super_due_date(v_t, v_plan)))) <> 3
     or (select count(*) from public.super_records where payroll_run_id = v_run2 and due_date = public._payroll_super_due_date(v_t, v_plan)) <> 2
     or (select count(*) from public.audit_logs where entity_id = v_run2 and action = 'payroll_run_approved' and user_id = v_mgr2) <> 1 then
    fails := fails || coalesce(format('[A4 approval: %s] ', r), '[A4 failure (message had a NULL part)]');
  end if;
  -- Q54: the wage bill is the net pay, the travel claim on a line of its own; each bill's total is its lines'
  if (select i.total from public.invoices i where i.source_id = v_run2 and i.source_type = 'payroll') is distinct from (select total_net from public.payroll_runs where id = v_run2)
     or (select i.total from public.invoices i where i.source_id = v_run2 and i.source_type = 'payroll_tax') is distinct from (select total_tax from public.payroll_runs where id = v_run2)
     or (select i.total from public.invoices i where i.source_id = v_run2 and i.source_type = 'payroll_super') is distinct from (select total_super from public.payroll_runs where id = v_run2)
     or exists (select 1 from public.invoices i where i.source_id = v_run2
                  and i.total is distinct from (select sum(l.subtotal) from public.invoice_line_items l where l.invoice_id = i.id))
     or (select count(*) from public.invoice_line_items l join public.invoices i on i.id = l.invoice_id
          where i.source_id = v_run2 and i.source_type = 'payroll' and l.sort_order = 2 and l.subtotal = round(v_km_amt, 2) and l.quantity = 1
            and l.unit_price = round(v_km_amt, 2) and l.gst_treatment = 'out_of_scope') <> 1 then
    fails := fails || coalesce(format('[A4b the bills are not the money paid out: %s] ', (select jsonb_agg(jsonb_build_object('n', i.invoice_number, 'total', i.total))
              from public.invoices i where i.source_id = v_run2)), '[A4b failure (message had a NULL part)]');
  end if;
  v_txt := pg_temp.try_as(v_mgr2, format('select public.approve_payroll_run(%L)', v_run2));
  if v_txt not like 'PAYROLL_LOCKED%' then fails := fails || coalesce('[A5 approved twice: ' || v_txt || '] ', '[A5 failure (message had a NULL part)]'); end if;
  -- the review refusal counts every flag, even one without a reason
  perform set_config('session_replication_role', 'replica', true);
  insert into public.payroll_runs (tenant_id, run_number, period_start, period_end, status) values (v_t, 'PAY-0950', '2024-01-01', '2024-01-14', 'draft') returning id into v_run3;
  insert into public.payroll_entries (tenant_id, payroll_run_id, employee_id, breakdown_json) values (v_t, v_run3, v_e1, '{"pay_needs_review": [{}]}');
  perform set_config('session_replication_role', 'origin', true);
  begin
    update public.payroll_runs set status = 'approved' where id = v_run3;
    fails := fails || coalesce('[A6b a run with a review flag (no reason) was approved] ', '[A6b failure (message had a NULL part)]');
  exception when check_violation then
    if sqlerrm not like 'PAYROLL_NEEDS_REVIEW%items needing review%' then fails := fails || coalesce('[A6b refused with ' || sqlerrm || '] ', '[A6b failure (message had a NULL part)]'); end if;
  end;
  delete from public.payroll_runs where id = v_run3;

  -- ==============================================================================================================
  -- S: the second-approver setting; a one-person payroll; the payment date at approval
  -- ==============================================================================================================
  if pg_temp.try_as(v_mgr1, 'select public.payroll_approval_policy()') <> '' or not public._payroll_requires_second_approver(v_t) then
    fails := fails || coalesce('[S1 the default with three staff admins is a second approver] ', '[S1 failure (message had a NULL part)]');
  end if;
  v_txt := pg_temp.try_as(v_mgr1, 'select public.set_payroll_second_approver(false)');
  if v_txt not like 'forbidden%' then fails := fails || coalesce('[S2 a manager changed the setting: ' || v_txt || '] ', '[S2 failure (message had a NULL part)]'); end if;
  v_txt := pg_temp.try_as(v_admin, 'select public.set_payroll_second_approver(false)', 'aal1');
  if v_txt not like 'mfa_required%' then fails := fails || coalesce('[S2 the setting changed without MFA: ' || v_txt || '] ', '[S2 failure (message had a NULL part)]'); end if;
  v_txt := pg_temp.try_as(v_admin, format('update public.tenants set payroll_requires_second_approver = false where id = %L', v_t));
  if v_txt not like 'payroll_second_approver_change_forbidden%' and v_txt not like 'permission denied%' then
    fails := fails || coalesce('[S2 the setting written directly: ' || v_txt || '] ', '[S2 failure (message had a NULL part)]');
  end if;
  v_txt := pg_temp.try_as(v_admin, 'select public.set_payroll_second_approver(false)');
  if v_txt <> '' or public._payroll_requires_second_approver(v_t)
     or (select count(*) from public.audit_logs where tenant_id = v_t and action = 'payroll_second_approver_set' and user_id = v_admin) <> 1 then
    fails := fails || coalesce('[S3 the admin could not allow a one-person payroll: ' || v_txt || '] ', '[S3 failure (message had a NULL part)]');
  end if;
  -- June 2026 runs (the 2025-26 schedules). One with its payment date: its generator approves it, logged as such; with
  -- the platform's two-factor rule off, without MFA.
  foreach v_d in array array['2026-06-02', '2026-06-16']::date[] loop
    insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
    values (v_t, v_c, v_e1, v_d, '09:00', '17:00', 'scheduled') returning id into v_s;
    insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours)
    values (v_t, v_c, v_e1, v_s, (v_d + time '09:00') at time zone v_tz, (v_d + time '17:00') at time zone v_tz, 8);
  end loop;
  perform pg_temp.as_login(v_mgr1);
  v_jun1 := (public.generate_payroll_run('2026-06-15', '2026-06-28', '2026-06-30')->>'run_id')::uuid;
  v_jun2 := (public.generate_payroll_run('2026-06-01', '2026-06-14')->>'run_id')::uuid;
  perform pg_temp.as_owner();
  update public.platform_policies set value = 'false' where key = 'dual_factor_override';
  perform pg_temp.as_login(v_mgr1, 'aal1');
  r := public.approve_payroll_run(v_jun1);
  perform pg_temp.as_owner();
  update public.platform_policies set value = 'true' where key = 'dual_factor_override';
  if (r->>'self_approved')::boolean is distinct from true
     or (select count(*) from public.audit_logs where entity_id = v_jun1 and action = 'payroll_self_approved' and user_id = v_mgr1) <> 1 then
    fails := fails || coalesce(format('[S4 a one-person payroll''s self-approval: %s] ', r), '[S4 failure (message had a NULL part)]');
  end if;
  -- the other has no payment date, and its period ended in an earlier income year than today: the date is needed first
  v_txt := pg_temp.try_as(v_mgr2, format('select public.approve_payroll_run(%L)', v_jun2));
  if v_txt not like 'payroll_payment_date_needed%' then fails := fails || coalesce('[S5 no payment date across the year: ' || v_txt || '] ', '[S5 failure (message had a NULL part)]'); end if;
  -- (a draft written past the server: generate refuses a period that has not ended, Q53; the year-end rule is checked
  -- before that)
  perform set_config('session_replication_role', 'replica', true);
  insert into public.payroll_runs (tenant_id, run_number, period_start, period_end, status, created_by)
  values (v_t, 'PAY-0970', '2027-06-14', '2027-06-27', 'draft', v_mgr1) returning id into v_run5;
  perform set_config('session_replication_role', 'origin', true);
  v_txt := pg_temp.try_as(v_mgr2, format('select public.approve_payroll_run(%L)', v_run5));
  if v_txt not like 'payroll_payment_date_needed%' then fails := fails || coalesce('[S5b a period ending near 30 June without a payment date: ' || v_txt || '] ', '[S5b failure (message had a NULL part)]'); end if;
  delete from public.payroll_runs where id = v_run5;

  -- ==============================================================================================================
  -- M: mark paid, notes
  -- ==============================================================================================================
  v_txt := pg_temp.try_as(v_mgr1, format('select public.mark_payroll_run_paid(%L, %L)', v_run2, v_today + 30));
  if v_txt not like 'payroll_payment_date_invalid%' then fails := fails || coalesce('[M1 paid in the future: ' || v_txt || '] ', '[M1 failure (message had a NULL part)]'); end if;
  v_txt := pg_temp.try_as(v_mgr1, format('select public.mark_payroll_run_paid(%L, %L)', v_run2, v_today - 400));
  if v_txt not like 'payroll_payment_date_invalid%' then fails := fails || coalesce('[M1 paid before the approval: ' || v_txt || '] ', '[M1 failure (message had a NULL part)]'); end if;
  -- the June run was worked out for a payment on 30 June 2026 (the 2025-26 schedules): paid today, its tax would be wrong
  v_txt := pg_temp.try_as(v_mgr1, format('select public.mark_payroll_run_paid(%L)', v_jun1));
  if v_txt not like 'payroll_payment_date_other_schedules%' then fails := fails || coalesce('[M1 paid under other schedules: ' || v_txt || '] ', '[M1 failure (message had a NULL part)]'); end if;
  v_txt := pg_temp.try_as(v_mgr1, format('select public.mark_payroll_run_paid(%L)', v_jun2));
  if v_txt not like 'PAYROLL_LOCKED%' then fails := fails || coalesce('[M1 a draft marked paid: ' || v_txt || '] ', '[M1 failure (message had a NULL part)]'); end if;
  perform pg_temp.as_login(v_mgr1);
  r := public.mark_payroll_run_paid(v_run2);
  perform pg_temp.as_owner();
  -- paid today: super due 7 business days later, on the records and the super bill; the wage bill due today
  if (select count(*) from public.payroll_runs where id = v_run2 and status = 'paid' and payment_date = v_today) <> 1
     or (select count(*) from public.super_records where payroll_run_id = v_run2 and due_date = public._payroll_super_due_date(v_t, v_today)) <> 2
     or (select count(*) from public.invoices where source_id = v_run2 and source_type = 'payroll_super' and due_date = public._payroll_super_due_date(v_t, v_today)) <> 1
     or (select count(*) from public.invoices where source_id = v_run2 and source_type = 'payroll' and due_date = v_today) <> 1
     or (select count(*) from public.audit_logs where entity_id = v_run2 and action = 'payroll_run_paid' and user_id = v_mgr1) <> 1 then
    fails := fails || coalesce(format('[M2 mark paid: %s] ', r), '[M2 failure (message had a NULL part)]');
  end if;
  v_txt := pg_temp.try_as(v_mgr1, format('select public.mark_payroll_run_paid(%L)', v_run2));
  if v_txt not like 'PAYROLL_LOCKED%' then fails := fails || coalesce('[M2b paid twice: ' || v_txt || '] ', '[M2b failure (message had a NULL part)]'); end if;
  begin
    update public.payroll_runs set payment_date = v_today - 1 where id = v_run2;
    fails := fails || coalesce('[M3 a paid run''s payment date was changed] ', '[M3 failure (message had a NULL part)]');
  exception when check_violation then null;
  end;
  v_txt := pg_temp.try_as(v_mgr1, format('select public.set_payroll_run_notes(%L, %L)', v_run2, 'Paid by bank transfer'));
  if v_txt <> '' or (select notes from public.payroll_runs where id = v_run2) is distinct from 'Paid by bank transfer' then
    fails := fails || coalesce('[M4 notes not set: ' || v_txt || '] ', '[M4 failure (message had a NULL part)]');
  end if;

  -- ==============================================================================================================
  -- A (continued): a correction folded into the next run; that run's approval names what needs review
  -- ==============================================================================================================
  -- the admin corrects the worker's paid entry: the correction is owed in the next run, which the admin must not approve
  select id into v_pe from public.payroll_entries where payroll_run_id = v_run2 and employee_id = v_e1;
  v_txt := pg_temp.try_as(v_admin, format('select public.correct_payroll_entry(%L, %L, %s, %s, %s, %s)', v_pe, 'Missed half an hour on the first Tuesday',
             (select gross_pay + 18.11 from public.payroll_entries where id = v_pe), (select tax_amount from public.payroll_entries where id = v_pe),
             (select super_amount from public.payroll_entries where id = v_pe), (select net_pay + 18.11 from public.payroll_entries where id = v_pe)));
  if v_txt <> '' then fails := fails || coalesce('[A7 the correction could not be made: ' || v_txt || '] ', '[A7 failure (message had a NULL part)]'); end if;
  -- the next fortnight: a worker with no classification
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_t, v_c, v_e0, v_p1 + 2, '09:00', '13:00', 'scheduled') returning id into v_s;
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours)
  values (v_t, v_c, v_e0, v_s, ((v_p1 + 2) + time '09:00') at time zone v_tz, ((v_p1 + 2) + time '13:00') at time zone v_tz, 4);
  perform pg_temp.as_login(v_mgr1);
  r := public.generate_payroll_run(v_p1 + 1, v_p1 + 14, v_today);
  perform pg_temp.as_owner();
  v_run3 := (r->>'run_id')::uuid;
  if (r->'adjustments'->>'applied')::int is distinct from 1 then fails := fails || coalesce(format('[A7 the correction was not folded: %s] ', r), '[A7 failure (message had a NULL part)]'); end if;
  update public.tenants set payroll_requires_second_approver = true where id = v_t;
  v_txt := pg_temp.try_as(v_admin, format('select public.approve_payroll_run(%L)', v_run3));
  if v_txt not like 'approver_corrected_run%' then fails := fails || coalesce('[A7 the corrector approved: ' || v_txt || '] ', '[A7 failure (message had a NULL part)]'); end if;
  v_txt := pg_temp.try_as(v_mgr2, format('select public.approve_payroll_run(%L)', v_run3));
  if v_txt not like 'PAYROLL_NEEDS_REVIEW: run PAY-0046 needs review before it is approved: worked hours of a worker with no SCHADS classification%' then
    fails := fails || coalesce('[A6 the review refusal: ' || v_txt || '] ', '[A6 failure (message had a NULL part)]');
  end if;
  -- corrections are folded by generate only
  v_txt := pg_temp.try_as(v_mgr1, format('select public.apply_payroll_adjustments(%L)', v_run3));
  if v_txt not like 'permission denied%' then fails := fails || coalesce('[A8 a client folded corrections: ' || v_txt || '] ', '[A8 failure (message had a NULL part)]'); end if;
  -- A9: a one-person payroll: its admin corrected the run and approves it all the same (else no one ever could),
  -- recorded as a self-approval naming the correction. The unclassified worker is classified and the run generated
  -- again (the correction is folded again).
  update public.tenants set payroll_requires_second_approver = false where id = v_t;
  v_txt := pg_temp.try_as(v_admin, format('select public.approve_payroll_run(%L)', v_run3));
  if v_txt not like 'PAYROLL_NEEDS_REVIEW%' then fails := fails || coalesce('[A9 the corrector of a one-person payroll was refused: ' || v_txt || '] ', '[A9 failure (message had a NULL part)]'); end if;
  update public.employees set schads_level = 2, schads_pay_point = 1 where id = v_e0;
  perform pg_temp.as_login(v_mgr1);
  r := public.generate_payroll_run(v_p1 + 1, v_p1 + 14, v_today, v_run3);
  perform pg_temp.as_owner();
  v_run4 := (r->>'run_id')::uuid;
  v_txt := pg_temp.try_as(v_admin, format('select public.approve_payroll_run(%L)', v_run4));
  if v_txt <> '' or (r->'adjustments'->>'applied')::int is distinct from 1
     or (select count(*) from public.audit_logs where entity_id = v_run4 and action = 'payroll_self_approved' and user_id = v_admin
           and new_data->>'approved_by_corrector' = 'true' and jsonb_array_length(new_data->'corrections') = 1) <> 1 then
    fails := fails || coalesce(format('[A9 the corrector''s approval in a one-person payroll (%s): %s] ', v_txt, r), '[A9 failure (message had a NULL part)]');
  end if;

  -- ==============================================================================================================
  -- X: another organisation's manager
  -- ==============================================================================================================
  foreach v_txt in array array[format('select public.approve_payroll_run(%L)', v_run4), format('select public.mark_payroll_run_paid(%L)', v_run2),
                               format('select public.set_payroll_run_notes(%L, %L)', v_run2, 'x')] loop
    v_err_text := pg_temp.try_as(v_other, v_txt);
    if v_err_text <> 'payroll run not found' then
      fails := fails || coalesce(format('[X1 another organisation: %s: %s] ', v_txt, v_err_text), '[X1 failure (message had a NULL part)]');
    end if;
  end loop;

  -- ==============================================================================================================
  -- I: the pay run's inputs
  -- ==============================================================================================================
  foreach v_txt in array array[
      format('update public.km_reimbursements set added_to_payroll = false where id = %L', v_km),
      format('update public.km_reimbursements set total_amount = 99 where id = %L', v_km),
      format('delete from public.km_reimbursements where id = %L', v_km),
      format('insert into public.km_reimbursements (tenant_id, employee_id, distance_km, total_amount, added_to_payroll) values (%L, %L, 1, 1, true)', v_t, v_e1)] loop
    v_err_text := pg_temp.try_as(v_emp_u, v_txt);
    if (select count(*) from public.km_reimbursements where id = v_km and added_to_payroll and total_amount = v_km_amt) <> 1
       or (v_txt like 'insert%' and v_err_text = '') then
      fails := fails || coalesce(format('[I1 the worker changed a paid travel claim (%s): %s] ', v_err_text, v_txt), '[I1 failure (message had a NULL part)]');
    end if;
  end loop;
  v_txt := pg_temp.try_as(v_mgr1, format('delete from public.km_reimbursements where id = %L', v_km));
  if v_txt not like 'pay_run_inputs_locked%' then fails := fails || coalesce('[I1 staff deleted a paid travel claim: ' || v_txt || '] ', '[I1 failure (message had a NULL part)]'); end if;
  -- (SEC2's worker guard refuses the worker's writes above too, so staff pin this lock's update branch)
  v_txt := pg_temp.try_as(v_mgr1, format('update public.km_reimbursements set added_to_payroll = false where id = %L', v_km));
  if v_txt not like 'pay_run_inputs_locked%' then fails := fails || coalesce('[I1 staff released a paid travel claim: ' || v_txt || '] ', '[I1 failure (message had a NULL part)]'); end if;
  -- the ordinary writes still work: the worker's new claim; staff's new and edited pending cancellation item
  -- (SEC2 F2: a worker claims for a shift rostered to them, at its recorded mileage, once, with the key km_<shift>)
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, mileage_km)
  values (v_t, v_c, v_e1, v_p1 + 15, '09:00', '12:00', 'scheduled', 10) returning id into v_s;
  v_txt := pg_temp.try_as(v_emp_u, format('insert into public.km_reimbursements (tenant_id, employee_id, shift_id, distance_km, rate_per_km, total_amount, idempotency_key) values (%L, %L, %L, 10, 0.85, 8.50, %L)', v_t, v_e1, v_s, 'km_' || v_s::text));
  if v_txt <> '' then fails := fails || coalesce('[I3 the worker could not record a travel claim: ' || v_txt || '] ', '[I3 failure (message had a NULL part)]'); end if;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_t, v_c, v_e1, v_p1 + 20, '09:00', '12:00', 'cancelled') returning id into v_s;
  v_txt := pg_temp.try_as(v_mgr1, format('insert into public.cancellation_pay_items (tenant_id, employee_id, shift_id, shift_date, window_start, window_end, hours, amount_estimate, status) values (%L, %L, %L, %L, %L, %L, 3, 108.66, %L)',
                                         v_t, v_e1, v_s, v_p1 + 20, '09:00', '12:00', 'pending'));
  if v_txt <> '' then fails := fails || coalesce('[I3 staff could not record cancellation pay: ' || v_txt || '] ', '[I3 failure (message had a NULL part)]'); end if;
  select id into v_item2 from public.cancellation_pay_items where shift_id = v_s;
  v_txt := pg_temp.try_as(v_mgr1, format('update public.cancellation_pay_items set hours = 2.5, amount_estimate = 90.55 where id = %L', v_item2));
  if v_txt <> '' then fails := fails || coalesce('[I3 staff could not edit pending cancellation pay: ' || v_txt || '] ', '[I3 failure (message had a NULL part)]'); end if;
  foreach v_txt in array array[
      format('update public.cancellation_pay_items set status = %L where id = %L', 'paid', v_item2),
      format('update public.cancellation_pay_items set status = %L where id = %L', 'superseded', v_item2),
      format('update public.cancellation_pay_items set status = %L, payroll_run_id = null where id = %L', 'pending', v_item),
      format('update public.cancellation_pay_items set amount_estimate = 1 where id = %L', v_item),
      format('delete from public.cancellation_pay_items where id = %L', v_item)] loop
    v_err_text := pg_temp.try_as(v_mgr1, v_txt);
    if v_err_text not like 'pay_run_inputs_locked%' then
      fails := fails || coalesce(format('[I2 staff changed what the pay run sets (%s): %s] ', v_err_text, v_txt), '[I2 failure (message had a NULL part)]');
    end if;
  end loop;

  -- ==============================================================================================================
  -- E: SEC6's payroll gate (SEC7E). Payroll switched off; then not in the plan; then the organisation expired (its
  -- payment failed 15 days ago, past the grace): every pay-run function refuses, and the super batch's helper says
  -- nothing and locks nothing. Payroll back, they answer again.
  -- ==============================================================================================================
  for v_case in 1..3 loop
    if v_case = 1 then
      update public.tenant_modules set is_enabled = false where tenant_id = v_t and module_id = 'payroll';
    elsif v_case = 2 then
      -- (the plan change switches payroll off through the plan sync: switched back on, it is only not in the plan)
      update public.tenants set plan = 'business' where id = v_t;
      update public.tenant_modules set is_enabled = true where tenant_id = v_t and module_id = 'payroll';
      if not exists (select 1 from public.tenant_modules where tenant_id = v_t and module_id = 'payroll' and is_enabled) then
        fails := fails || coalesce('[E0 case 2: payroll could not be switched on outside the plan] ', '[E0 failure (message had a NULL part)]');
      end if;
    else
      insert into public.subscriptions (tenant_id, name, status, is_platform_billing, stripe_subscription_id, past_due_since)
      values (v_t, 'Platform', 'past_due', true, 'sub_spr_e3', now() - interval '15 days');
    end if;
    foreach v_txt in array array[
        format('select public.preview_payroll_run(%L, %L)', v_p0, v_p1),
        format('select public.generate_payroll_run(%L, %L)', v_p1 + 30, v_p1 + 43),
        format('select public.approve_payroll_run(%L)', v_run4),
        format('select public.mark_payroll_run_paid(%L)', v_run4),
        format('select public.set_payroll_run_notes(%L, %L)', v_run2, 'Paid by bank transfer'),
        'select public.payroll_approval_policy()',
        format('select public.discard_payroll_run_draft(%L, %L)', v_jun2, 'payroll is not in use: refused')] loop
      v_err_text := pg_temp.try_as(v_mgr1, v_txt);
      -- (SEC7E's own refusal, not SEC6's write trigger's, which also starts module_not_enabled)
      if v_err_text not like 'module_not_enabled: payroll is not available%' then
        fails := fails || coalesce(format('[E1 case %s (%s): %s] ', v_case, v_txt, v_err_text), '[E1 failure (message had a NULL part)]');
      end if;
    end loop;
    v_err_text := pg_temp.try_as(v_admin, 'select public.set_payroll_second_approver(true)');
    if v_err_text not like 'module_not_enabled: payroll is not available%' then
      fails := fails || coalesce(format('[E2 case %s: the second-approver setting: %s] ', v_case, v_err_text), '[E2 failure (message had a NULL part)]');
    end if;
    perform pg_temp.as_login(v_mgr1);
    v_txt := public.payroll_run_status_for_super_batch(v_run2);
    perform pg_temp.as_owner();
    if v_txt is not null then
      fails := fails || coalesce(format('[E3 case %s: the super batch''s helper said %s] ', v_case, v_txt), '[E3 failure (message had a NULL part)]');
    end if;
    -- payroll back
    delete from public.subscriptions where stripe_subscription_id = 'sub_spr_e3';
    update public.tenants set plan = 'enterprise' where id = v_t;
    insert into public.tenant_modules (tenant_id, module_id, is_enabled) values (v_t, 'payroll', true)
    on conflict (tenant_id, module_id) do update set is_enabled = true;
  end loop;
  perform pg_temp.as_login(v_mgr1);
  v_txt := public.payroll_run_status_for_super_batch(v_run2);
  perform pg_temp.as_owner();
  v_err_text := pg_temp.try_as(v_mgr1, 'select public.payroll_approval_policy()');
  if v_txt is distinct from 'paid' or v_err_text <> '' then
    fails := fails || coalesce(format('[E4 payroll back, the functions answer: %s, %s] ', v_txt, v_err_text), '[E4 failure (message had a NULL part)]');
  end if;

  -- ==============================================================================================================
  -- Q: Q53. Only once the period has ended; a shift with no check-out is listed for review, never dropped
  -- ==============================================================================================================
  -- Q1 a period ending in five days: the preview works it out and says it has not ended; generate refuses it
  -- (13:00-14:00, not 09:00:10:00: on a Tuesday v_today - 1 is the same day as the I-block's v_p1 + 15
  --  shift, 09:00-12:00, and the client's one-shift-at-a-time guard would refuse this fixture)
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_t, v_c, v_e1, v_today - 1, '13:00', '14:00', 'scheduled') returning id into v_s;
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours)
  values (v_t, v_c, v_e1, v_s, ((v_today - 1) + time '13:00') at time zone v_tz, ((v_today - 1) + time '14:00') at time zone v_tz, 1);
  perform pg_temp.as_login(v_mgr1);
  r := public.preview_payroll_run(v_today - 1, v_today + 5);
  perform pg_temp.as_owner();
  if (r->>'period_ended')::boolean is distinct from false or jsonb_array_length(r->'entries') < 1 then
    fails := fails || coalesce(format('[Q1 the preview of a period not ended: %s] ', r - 'entries'), '[Q1 failure (message had a NULL part)]');
  end if;
  v_txt := pg_temp.try_as(v_mgr1, format('select public.generate_payroll_run(%L, %L)', v_today - 1, v_today + 5));
  if v_txt not like 'payroll_period_not_ended: the period%' then
    fails := fails || coalesce('[Q1 generated before the period ended: ' || v_txt || '] ', '[Q1 failure (message had a NULL part)]');
  end if;
  -- (the period ends at midnight after its last day, the organisation's time: a period ending today has not ended)
  v_txt := pg_temp.try_as(v_mgr1, format('select public.generate_payroll_run(%L, %L)', v_today - 1, v_today));
  if v_txt not like 'payroll_period_not_ended%' then
    fails := fails || coalesce('[Q1 generated on the period''s last day: ' || v_txt || '] ', '[Q1 failure (message had a NULL part)]');
  end if;
  delete from public.client_attendance where shift_id = v_s;
  -- Q2 a draft of a period not ended (written past the server, as before this rule): approval refuses it
  perform set_config('session_replication_role', 'replica', true);
  insert into public.payroll_runs (tenant_id, run_number, period_start, period_end, status, created_by, payment_date)
  values (v_t, 'PAY-0980', v_today, v_today + 6, 'draft', v_mgr1, v_today + 6) returning id into v_run6;
  perform set_config('session_replication_role', 'origin', true);
  v_txt := pg_temp.try_as(v_mgr2, format('select public.approve_payroll_run(%L)', v_run6));
  if v_txt not like 'payroll_period_not_ended: run PAY-0980%' then
    fails := fails || coalesce('[Q2 approved before the period ended: ' || v_txt || '] ', '[Q2 failure (message had a NULL part)]');
  end if;
  delete from public.payroll_runs where id = v_run6;
  -- Q3 an ended fortnight in which the worker's only shift has no check-out, and the admin has a closed shift and an HR
  -- attendance with no check-out: the worker is on the run, paid nothing; both open records are listed for review; the
  -- run cannot be approved
  v_q0 := v_p0 - 14;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_t, v_c, v_e1, v_q0 + 2, '09:00', '17:00', 'scheduled') returning id into v_s;
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in)
  values (v_t, v_c, v_e1, v_s, ((v_q0 + 2) + time '09:00') at time zone v_tz);
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_t, v_c, v_ea, v_q0 + 3, '18:00', '21:00', 'scheduled') returning id into v_pe;
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours)
  values (v_t, v_c, v_ea, v_pe, ((v_q0 + 3) + time '18:00') at time zone v_tz, ((v_q0 + 3) + time '21:00') at time zone v_tz, 3);
  insert into public.attendances (tenant_id, employee_id, check_in) values (v_t, v_ea, ((v_q0 + 5) + time '09:00') at time zone v_tz);
  -- and a manual time entry still waiting for a manager, for the worker with no classification earlier (classified now)
  insert into public.timesheet_manual_entries (tenant_id, employee_id, work_date, start_time, end_time, hours, status)
  values (v_t, v_e0, v_q0 + 6, '09:00', '12:00', 3, 'pending');
  perform pg_temp.as_login(v_mgr1);
  c := public.preview_payroll_run(v_q0, v_q0 + 13, v_today);
  r := public.generate_payroll_run(v_q0, v_q0 + 13, v_today);
  perform pg_temp.as_owner();
  v_run6 := (r->>'run_id')::uuid;
  if (select count(*) from jsonb_array_elements(c->'entries') x, jsonb_array_elements(x->'pay_needs_review') y
       where x->>'employee_id' = v_e1::text and (x->>'gross_pay')::numeric = 0 and (x->>'total_hours')::numeric = 0
         and y->>'reason' = 'no_check_out' and y->>'shift_id' = v_s::text and y->>'date' = to_char(v_q0 + 2, 'YYYY-MM-DD')) <> 1
     or (select count(*) from jsonb_array_elements(c->'entries') x, jsonb_array_elements(x->'pay_needs_review') y
          where x->>'employee_id' = v_ea::text and y->>'reason' = 'no_check_out' and y->>'shift_id' is null
            and y->>'date' = to_char(v_q0 + 5, 'YYYY-MM-DD')) <> 1
     or (select count(*) from jsonb_array_elements(c->'entries') x, jsonb_array_elements(x->'pay_needs_review') y
          where x->>'employee_id' = v_e0::text and y->>'reason' = 'manual_entry_pending' and (y->>'hours')::numeric = 3
            and y->>'date' = to_char(v_q0 + 6, 'YYYY-MM-DD')) <> 1
     or (c->>'period_ended')::boolean is distinct from true or (r->>'needs_review')::int is distinct from 3
     or (select count(*) from public.payroll_entries where payroll_run_id = v_run6 and employee_id = v_e1
           and breakdown_json->'pay_needs_review'->0->>'reason' = 'no_check_out') <> 1 then
    fails := fails || coalesce(format('[Q3 the open shift was not listed for review: %s; %s] ', c->'entries', r), '[Q3 failure (message had a NULL part)]');
  end if;
  v_txt := pg_temp.try_as(v_mgr2, format('select public.approve_payroll_run(%L)', v_run6));
  if v_txt not like 'PAYROLL_NEEDS_REVIEW: run % needs review before it is approved: %a shift with no check-out recorded%'
     or v_txt not like '%a manual time entry waiting for a manager''s decision%' then
    fails := fails || coalesce('[Q3 a run with an open shift: ' || v_txt || '] ', '[Q3 failure (message had a NULL part)]');
  end if;
  -- Q4 the check-out recorded: the draft is stale; generated again, the shift is paid and the run approved
  update public.client_attendance set check_out = check_in + interval '8 hours', worked_hours = 8 where shift_id = v_s;
  update public.attendances set check_out = check_in + interval '2 hours', worked_hours = 2 where tenant_id = v_t and employee_id = v_ea and check_out is null;
  update public.timesheet_manual_entries set status = 'declined', reviewed_by = v_mgr2, reviewed_at = now() where tenant_id = v_t and employee_id = v_e0;
  v_txt := pg_temp.try_as(v_mgr2, format('select public.approve_payroll_run(%L)', v_run6));
  if v_txt not like 'payroll_run_stale: run %SPR Worker%' then
    fails := fails || coalesce('[Q4 the check-out recorded after the run was generated: ' || v_txt || '] ', '[Q4 failure (message had a NULL part)]');
  end if;
  perform pg_temp.as_login(v_mgr1);
  r := public.generate_payroll_run(v_q0, v_q0 + 13, v_today, v_run6);
  perform pg_temp.as_owner();
  v_run7 := (r->>'run_id')::uuid;
  v_txt := pg_temp.try_as(v_mgr2, format('select public.approve_payroll_run(%L)', v_run7));
  if v_txt <> '' or (r->>'needs_review')::int is distinct from 0
     or (select count(*) from public.payroll_entries where payroll_run_id = v_run7 and employee_id = v_e1 and total_hours = 8 and gross_pay > 0
           and jsonb_typeof(breakdown_json->'pay_needs_review') is null) <> 1 then
    fails := fails || coalesce(format('[Q4 generated again with the check-out (%s): %s] ', v_txt, r), '[Q4 failure (message had a NULL part)]');
  end if;

  -- ==============================================================================================================
  -- W: Q54. A run with salary sacrifice: the bills come to the gross plus the guarantee; a correction writes them again
  -- ==============================================================================================================
  v_w0 := v_q0 - 14;
  update public.employees set voluntary_super_pct = 10 where id = v_e1;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_t, v_c, v_e1, v_w0 + 1, '09:00', '17:00', 'scheduled') returning id into v_s;
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours)
  values (v_t, v_c, v_e1, v_s, ((v_w0 + 1) + time '09:00') at time zone v_tz, ((v_w0 + 1) + time '17:00') at time zone v_tz, 8);
  perform pg_temp.as_login(v_mgr1);
  r := public.generate_payroll_run(v_w0, v_w0 + 13, v_today);
  perform pg_temp.as_owner();
  v_run6 := (r->>'run_id')::uuid;
  v_txt := pg_temp.try_as(v_mgr2, format('select public.approve_payroll_run(%L)', v_run6));
  select sum(salary_sacrifice_amount) into v_sac from public.super_records where payroll_run_id = v_run6;
  if v_txt <> '' or coalesce(v_sac, 0) <= 0 then
    fails := fails || coalesce(format('[W1 the run with salary sacrifice (%s, sacrifice %s): %s] ', v_txt, v_sac, r), '[W1 failure (message had a NULL part)]');
  end if;
  -- W1 net + PAYG + super, which is the gross plus the guarantee: the PAYG and the sacrifice are not booked twice
  if (select sum(i.total) from public.invoices i where i.source_id = v_run6 and i.deleted_at is null)
       is distinct from (select total_net + total_tax + total_super from public.payroll_runs where id = v_run6)
     or (select sum(i.total) from public.invoices i where i.source_id = v_run6 and i.deleted_at is null)
       is distinct from (select total_gross + total_super - v_sac from public.payroll_runs where id = v_run6)
     or (select i.total from public.invoices i where i.source_id = v_run6 and i.source_type = 'payroll') is distinct from (select total_net from public.payroll_runs where id = v_run6) then
    fails := fails || coalesce(format('[W1 the bills (%s) are not the money paid out (%s)] ',
              (select jsonb_agg(jsonb_build_object('n', i.invoice_number, 'total', i.total)) from public.invoices i where i.source_id = v_run6),
              (select to_jsonb(pr) - 'notes' from public.payroll_runs pr where pr.id = v_run6)), '[W1 failure (message had a NULL part)]');
  end if;
  -- W2 the lines: the super bill's guarantee and sacrifice; the wages-expense lines come to the gross; each total its lines'
  if (select count(*) from public.invoice_line_items l join public.invoices i on i.id = l.invoice_id
       where i.source_id = v_run6 and i.source_type = 'payroll_super'
         and ((l.sort_order = 2 and l.subtotal = v_sac) or (l.sort_order = 1 and l.subtotal = (select total_super from public.payroll_runs where id = v_run6) - v_sac))) <> 2
     or (select sum(l.subtotal) from public.invoice_line_items l join public.invoices i on i.id = l.invoice_id
          where i.source_id = v_run6 and ((i.source_type = 'payroll' and l.sort_order = 1) or i.source_type = 'payroll_tax'
                                          or (i.source_type = 'payroll_super' and l.sort_order = 2)))
        is distinct from (select total_gross from public.payroll_runs where id = v_run6)
     or exists (select 1 from public.invoices i where i.source_id = v_run6
                  and i.total is distinct from (select sum(l.subtotal) from public.invoice_line_items l where l.invoice_id = i.id)) then
    fails := fails || coalesce(format('[W2 the bills'' lines: %s] ', (select jsonb_agg(jsonb_build_object('t', i.source_type, 'o', l.sort_order, 'a', l.subtotal) order by i.source_type, l.sort_order)
              from public.invoice_line_items l join public.invoices i on i.id = l.invoice_id where i.source_id = v_run6)), '[W2 failure (message had a NULL part)]');
  end if;
  -- W3 a correction of the approved run: the draft wage bill is the corrected net pay, its line written again
  select id into v_pe from public.payroll_entries where payroll_run_id = v_run6 and employee_id = v_e1;
  v_txt := pg_temp.try_as(v_admin, format('select public.correct_payroll_entry(%L, %L, %s, %s, %s, %s)', v_pe, 'An hour missed on the shift',
             (select gross_pay + 36.22 from public.payroll_entries where id = v_pe), (select tax_amount from public.payroll_entries where id = v_pe),
             (select super_amount from public.payroll_entries where id = v_pe), (select net_pay + 36.22 from public.payroll_entries where id = v_pe)));
  if v_txt <> ''
     or (select i.total from public.invoices i where i.source_id = v_run6 and i.source_type = 'payroll') is distinct from (select total_net from public.payroll_runs where id = v_run6)
     or (select l.subtotal from public.invoice_line_items l join public.invoices i on i.id = l.invoice_id
          where i.source_id = v_run6 and i.source_type = 'payroll' and l.sort_order = 1) is distinct from (select total_net from public.payroll_runs where id = v_run6)
     or exists (select 1 from public.invoices i where i.source_id = v_run6
                  and i.total is distinct from (select sum(l.subtotal) from public.invoice_line_items l where l.invoice_id = i.id)) then
    fails := fails || coalesce(format('[W3 the correction''s bills (%s): %s] ', v_txt,
              (select jsonb_agg(jsonb_build_object('n', i.invoice_number, 'total', i.total)) from public.invoices i where i.source_id = v_run6)), '[W3 failure (message had a NULL part)]');
  end if;
  -- W4 the wage bill issued, a further correction leaves it and reports it, expecting the corrected net pay
  update public.invoices set status = 'sent' where source_id = v_run6 and source_type = 'payroll';
  v_txt := pg_temp.try_as(v_admin, format('select public.correct_payroll_entry(%L, %L, %s, %s, %s, %s)', v_pe, 'Another hour missed',
             (select gross_pay + 36.22 from public.payroll_entries where id = v_pe), (select tax_amount from public.payroll_entries where id = v_pe),
             (select super_amount from public.payroll_entries where id = v_pe), (select net_pay + 36.22 from public.payroll_entries where id = v_pe)));
  if v_txt <> ''
     or (select count(*) from public.payroll_entry_corrections pc, jsonb_array_elements(pc.bill_warnings) b
          where pc.payroll_entry_id = v_pe and pc.reason = 'Another hour missed' and b->>'bill_type' = 'payroll' and b->>'problem' = 'not_draft'
            and (b->>'expected_total')::numeric = (select total_net from public.payroll_runs where id = v_run6)) <> 1 then
    fails := fails || coalesce(format('[W4 an issued wage bill''s report (%s): %s] ', v_txt,
              (select bill_warnings from public.payroll_entry_corrections where payroll_entry_id = v_pe and reason = 'Another hour missed')), '[W4 failure (message had a NULL part)]');
  end if;
  update public.employees set voluntary_super_pct = 0 where id = v_e1;

  -- ==============================================================================================================
  -- F: Q65. Fixing a record that cannot be paid as it stands
  -- ==============================================================================================================
  v_f0 := v_w0 - 14;
  -- a care record left open (an 8-hour rostered shift), an HR record left open, and the admin's own open HR record
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_t, v_c, v_e1, v_f0 + 1, '09:00', '17:00', 'scheduled') returning id into v_s;
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in)
  values (v_t, v_c, v_e1, v_s, ((v_f0 + 1) + time '09:00') at time zone v_tz) returning id into v_a1;
  insert into public.attendances (tenant_id, employee_id, check_in) values (v_t, v_e0, ((v_f0 + 2) + time '09:00') at time zone v_tz) returning id into v_a2;
  insert into public.attendances (tenant_id, employee_id, check_in) values (v_t, v_ea, ((v_f0 + 2) + time '09:00') at time zone v_tz) returning id into v_a3;
  for v_n, v_txt, v_err_text in
    select x.i, x.q, x.want from (values
      (1, format('select public.fix_attendance_record(%L, %L, %L, %L, %L)', 'hr', v_a3, 'check_out', 'Forgot to check out', ((v_f0 + 2) + time '17:00') at time zone v_tz), 'attendance_own_record%'),
      (2, format('select public.fix_attendance_record(%L, %L, %L, %L, %L)', 'care', v_a1, 'check_out', 'oops', ((v_f0 + 1) + time '17:00') at time zone v_tz), 'attendance_fix_reason_required%'),
      (3, format('select public.fix_attendance_record(%L, %L, %L, %L, %L)', 'care', v_a1, 'check_out', 'Forgot to check out', now() + interval '1 hour'), 'attendance_check_out_invalid%'),
      (4, format('select public.fix_attendance_record(%L, %L, %L, %L, %L)', 'hr', v_a2, 'check_out', 'Forgot to check out', ((v_f0 + 2) + time '09:00') at time zone v_tz + interval '20 hours'), 'attendance_too_long%'),
      (5, format('select public.fix_attendance_record(%L, %L, %L, %L, %L)', 'care', v_a1, 'check_out', 'Forgot to check out', ((v_f0 + 1) + time '08:00') at time zone v_tz), 'attendance_check_out_invalid%'),
      (6, format('select public.fix_attendance_record(%L, %L, %L, %L, %L)', 'care', v_a1, 'check_out', 'Forgot to check out', ((v_f0 + 1) + time '17:00') at time zone v_tz), 'auditor_read_only%'),
      (7, format('select public.fix_attendance_record(%L, %L, %L, %L, %L)', 'care', v_a1, 'check_out', 'Forgot to check out', ((v_f0 + 1) + time '17:00') at time zone v_tz), 'attendance record not found'),
      (8, format('select public.fix_attendance_record(%L, %L, %L, %L, %L, %s)', 'hr', v_a2, 'check_out', 'Forgot to check out', ((v_f0 + 2) + time '09:00') at time zone v_tz + interval '25 hours', 20), 'attendance_too_long%')
    ) as x(i, q, want)
  loop
    v_txt := pg_temp.try_as(CASE v_n WHEN 1 THEN v_admin WHEN 6 THEN v_aud WHEN 7 THEN v_other ELSE v_mgr1 END, v_txt) || ' <want ' || v_err_text || '>';
    if split_part(v_txt, ' <want ', 1) not like v_err_text then
      fails := fails || coalesce(format('[F1 %s a fix that should be refused: %s] ', v_n, v_txt), '[F1 failure (message had a NULL part)]');
    end if;
  end loop;
  -- the worker cannot fix it, whatever the time
  v_txt := pg_temp.try_as(v_emp_u, format('select public.fix_attendance_record(%L, %L, %L, %L, %L)', 'care', v_a1, 'check_out', 'Forgot to check out', ((v_f0 + 1) + time '17:00') at time zone v_tz));
  if v_txt not like 'forbidden%' then fails := fails || coalesce('[F1 the worker fixed attendance: ' || v_txt || '] ', '[F1 failure (message had a NULL part)]'); end if;
  -- the manager records 10 hours on the 8-hour shift: the roster cap pays 8 (the 10 kept as recorded); audited with the reason
  v_txt := pg_temp.try_as(v_mgr1, format('select public.fix_attendance_record(%L, %L, %L, %L, %L)', 'care', v_a1, 'check_out', 'Forgot to check out; confirmed with her', ((v_f0 + 1) + time '19:00') at time zone v_tz));
  if v_txt <> ''
     or (select count(*) from public.client_attendance where id = v_a1 and check_out = ((v_f0 + 1) + time '19:00') at time zone v_tz and worked_hours = 8 and recorded_hours = 10) <> 1
     or (select count(*) from public.audit_logs where entity_id = v_a1 and action = 'attendance_check_out_recorded' and user_id = v_mgr1
           and new_data->>'reason' = 'Forgot to check out; confirmed with her' and old_data->>'check_out' is null) <> 1 then
    fails := fails || coalesce(format('[F2 the care check-out (%s): %s] ', v_txt, (select to_jsonb(a) - 'notes' from public.client_attendance a where a.id = v_a1)), '[F2 failure (message had a NULL part)]');
  end if;
  v_txt := pg_temp.try_as(v_mgr1, format('select public.fix_attendance_record(%L, %L, %L, %L, %L)', 'care', v_a1, 'void', 'Entered twice by mistake', null));
  if v_txt not like 'attendance_fix_not_needed%' then fails := fails || coalesce('[F2 a record with hours was fixed again: ' || v_txt || '] ', '[F2 failure (message had a NULL part)]'); end if;
  -- the HR record: the real time, with the hours given
  v_txt := pg_temp.try_as(v_mgr1, format('select public.fix_attendance_record(%L, %L, %L, %L, %L, %s)', 'hr', v_a2, 'check_out', 'Forgot to check out', ((v_f0 + 2) + time '17:00') at time zone v_tz, 7.5));
  if v_txt <> '' or (select worked_hours from public.attendances where id = v_a2) is distinct from 7.5 then
    fails := fails || coalesce('[F3 the HR check-out: ' || v_txt || '] ', '[F3 failure (message had a NULL part)]');
  end if;
  -- F4 an HR check-out more than 16 hours after the check-in, written directly, is refused (the admin's own record is
  -- then voided by another manager)
  v_txt := pg_temp.try_as(v_mgr1, format('update public.attendances set check_out = check_in + interval %L, worked_hours = 500 where id = %L', '21 days', v_a3));
  if v_txt not like 'attendance_too_long%' then fails := fails || coalesce('[F4 a 21-day HR check-out: ' || v_txt || '] ', '[F4 failure (message had a NULL part)]'); end if;
  -- a longer HR day, by a manager stating the hours (up to 24 hours)
  insert into public.attendances (tenant_id, employee_id, check_in) values (v_t, v_e0, ((v_f0 + 3) + time '06:00') at time zone v_tz) returning id into v_a5;
  v_txt := pg_temp.try_as(v_mgr1, format('select public.fix_attendance_record(%L, %L, %L, %L, %L, %s)', 'hr', v_a5, 'check_out', 'A double shift, confirmed', ((v_f0 + 3) + time '06:00') at time zone v_tz + interval '20 hours', 18));
  if v_txt <> '' or (select worked_hours from public.attendances where id = v_a5) is distinct from 18 then
    fails := fails || coalesce('[F4 a 20-hour HR day with the hours stated: ' || v_txt || '] ', '[F4 failure (message had a NULL part)]');
  end if;
  -- a care record with no shift has no roster to cap it: the same limit; a locked one is not voided
  insert into public.client_attendance (tenant_id, client_id, employee_id, check_in) values (v_t, v_c, v_e0, ((v_f0 + 7) + time '09:00') at time zone v_tz) returning id into v_a5;
  v_txt := pg_temp.try_as(v_mgr1, format('select public.fix_attendance_record(%L, %L, %L, %L, %L)', 'care', v_a5, 'check_out', 'Forgot to check out', ((v_f0 + 7) + time '09:00') at time zone v_tz + interval '30 days'));
  if v_txt not like 'attendance_too_long%' then fails := fails || coalesce('[F4 a 30-day care record with no shift: ' || v_txt || '] ', '[F4 failure (message had a NULL part)]'); end if;
  update public.client_attendance set is_locked = true where id = v_a5;
  v_txt := pg_temp.try_as(v_mgr1, format('select public.fix_attendance_record(%L, %L, %L, %L)', 'care', v_a5, 'void', 'Entered by mistake'));
  if v_txt not like 'attendance_locked%' then fails := fails || coalesce('[F4 a locked record voided: ' || v_txt || '] ', '[F4 failure (message had a NULL part)]'); end if;
  delete from public.client_attendance where id = v_a5;
  -- a record inside a paid run's window: fixed, and the answer names the run whose entry is corrected for it
  insert into public.client_attendance (tenant_id, client_id, employee_id, check_in) values (v_t, v_c, v_e1, ((v_p0 + 4) + time '07:00') at time zone v_tz) returning id into v_a5;
  perform pg_temp.as_login(v_mgr1);
  r := public.fix_attendance_record('care', v_a5, 'check_out', 'Forgot to check out', ((v_p0 + 4) + time '08:00') at time zone v_tz);
  perform pg_temp.as_owner();
  if r->>'in_closed_run' is distinct from 'PAY-0043 (paid)' then fails := fails || coalesce(format('[F4 a fix inside a paid run: %s] ', r), '[F4 failure (message had a NULL part)]'); end if;
  delete from public.client_attendance where id = v_a5;
  -- a void there says nothing (that record was never paid); a sleepover period ended there names the run
  insert into public.client_attendance (tenant_id, client_id, employee_id, check_in) values (v_t, v_c, v_e1, ((v_p0 + 4) + time '07:00') at time zone v_tz) returning id into v_a5;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, is_sleepover)
  values (v_t, v_c, v_e1, v_p0 + 4, '22:00', '07:00', 'scheduled', true) returning id into v_s;
  insert into public.sleepover_periods (tenant_id, shift_id, employee_id, start_ts)
  values (v_t, v_s, v_e1, ((v_p0 + 5) + time '01:00') at time zone v_tz) returning id into v_sp;
  perform pg_temp.as_login(v_mgr1);
  r := public.fix_attendance_record('care', v_a5, 'void', 'Checked in by mistake');
  c := public.record_sleepover_period_end(v_sp, ((v_p0 + 5) + time '01:30') at time zone v_tz, 'Forgot to end it');
  perform pg_temp.as_owner();
  if r->>'in_closed_run' is not null or c->>'in_closed_run' is distinct from 'PAY-0043 (paid)' then
    fails := fails || coalesce(format('[F4 the closed-run note on a void (%s) or a sleepover end (%s)] ', r, c), '[F4 failure (message had a NULL part)]');
  end if;
  -- a draft run's window is not closed: a fix there says nothing (the draft is generated again)
  perform set_config('session_replication_role', 'replica', true);
  insert into public.payroll_runs (tenant_id, run_number, period_start, period_end, status, covered_from, covered_to)
  values (v_t, 'PAY-0990', '2025-01-06', '2025-01-19', 'draft', '2025-01-05 13:00+00', '2025-01-19 13:00+00') returning id into v_run3;
  perform set_config('session_replication_role', 'origin', true);
  insert into public.attendances (tenant_id, employee_id, check_in) values (v_t, v_e0, '2025-01-08 22:00+00') returning id into v_a5;
  perform pg_temp.as_login(v_mgr1);
  r := public.fix_attendance_record('hr', v_a5, 'check_out', 'Forgot to check out', '2025-01-09 06:00+00');
  perform pg_temp.as_owner();
  if r->>'in_closed_run' is not null then fails := fails || coalesce(format('[F4 a draft run''s window called closed: %s] ', r), '[F4 failure (message had a NULL part)]'); end if;
  delete from public.payroll_runs where id = v_run3;
  -- the new audit actions are the server's: a login cannot write one
  v_txt := pg_temp.try_as(v_mgr1, format('insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id) values (%L, %L, %L, %L, %L)', v_t, v_mgr1, 'attendance_voided', 'attendance', v_a3));
  if v_txt = '' then fails := fails || coalesce('[F4 a login forged an attendance_voided audit row] ', '[F4 failure (message had a NULL part)]'); end if;
  v_txt := pg_temp.try_as(v_mgr1, format('select public.fix_attendance_record(%L, %L, %L, %L)', 'hr', v_a3, 'void', 'Checked in by mistake'));
  if v_txt <> '' or exists (select 1 from public.attendances where id = v_a3)
     or (select count(*) from public.audit_logs where entity_id = v_a3 and action = 'attendance_voided' and old_data->>'id' = v_a3::text) <> 1 then
    fails := fails || coalesce('[F4 the void: ' || v_txt || '] ', '[F4 failure (message had a NULL part)]');
  end if;
  -- F5 the pay run lists a closed record with no hours and a sleepover night with an open active period, naming them
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_t, v_c, v_ea, v_f0 + 4, '09:00', '12:00', 'scheduled') returning id into v_s;
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out)
  values (v_t, v_c, v_ea, v_s, ((v_f0 + 4) + time '09:00') at time zone v_tz, ((v_f0 + 4) + time '12:00') at time zone v_tz) returning id into v_a4;
  update public.client_attendance set worked_hours = null where id = v_a4;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, is_sleepover)
  values (v_t, v_c, v_e1, v_f0 + 5, '22:00', '07:00', 'scheduled', true) returning id into v_s;
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours)
  values (v_t, v_c, v_e1, v_s, ((v_f0 + 5) + time '22:00') at time zone v_tz, ((v_f0 + 6) + time '07:00') at time zone v_tz, 9);
  insert into public.sleepover_periods (tenant_id, shift_id, employee_id, start_ts)
  values (v_t, v_s, v_e1, ((v_f0 + 6) + time '02:00') at time zone v_tz) returning id into v_sp;
  perform pg_temp.as_login(v_mgr1);
  c := public.preview_payroll_run(v_f0, v_f0 + 13, v_today);
  perform pg_temp.as_owner();
  if (select count(*) from jsonb_array_elements(c->'entries') x, jsonb_array_elements(x->'pay_needs_review') y
       where x->>'employee_id' = v_ea::text and y->>'reason' = 'no_worked_hours' and y->>'attendance_id' = v_a4::text and y->>'source' = 'care') <> 1
     or (select count(*) from jsonb_array_elements(c->'entries') x, jsonb_array_elements(x->'pay_needs_review') y
          where x->>'employee_id' = v_e1::text and y->>'reason' = 'sleepover_period_open' and y->>'sleepover_period_id' = v_sp::text) <> 1 then
    fails := fails || coalesce(format('[F5 the records with missing time were not listed: %s] ', c->'entries'), '[F5 failure (message had a NULL part)]');
  end if;
  -- fixed: the period's end (not by the worker), the record's hours; then nothing is listed
  v_txt := pg_temp.try_as(v_emp_u, format('select public.record_sleepover_period_end(%L, %L, %L)', v_sp, ((v_f0 + 6) + time '02:45') at time zone v_tz, 'Forgot to end it'));
  if v_txt not like 'forbidden%' then fails := fails || coalesce('[F5 the worker ended a period: ' || v_txt || '] ', '[F5 failure (message had a NULL part)]'); end if;
  v_txt := pg_temp.try_as(v_mgr1, format('select public.record_sleepover_period_end(%L, %L, %L)', v_sp, ((v_f0 + 6) + time '02:45') at time zone v_tz, 'Forgot to end it; confirmed'));
  v_err_text := pg_temp.try_as(v_mgr1, format('select public.fix_attendance_record(%L, %L, %L, %L, %L, %s)', 'care', v_a4, 'check_out', 'Hours were not recorded', ((v_f0 + 4) + time '12:00') at time zone v_tz, 3));
  perform pg_temp.as_login(v_mgr1);
  c := public.preview_payroll_run(v_f0, v_f0 + 13, v_today);
  perform pg_temp.as_owner();
  if v_txt <> '' or v_err_text <> '' or (select end_ts from public.sleepover_periods where id = v_sp) is distinct from ((v_f0 + 6) + time '02:45') at time zone v_tz
     or exists (select 1 from jsonb_array_elements(c->'entries') x, jsonb_array_elements(x->'pay_needs_review') y)
     or (select count(*) from public.audit_logs where entity_id = v_sp and action = 'sleepover_period_end_recorded') <> 1 then
    fails := fails || coalesce(format('[F5 fixed (%s / %s), still listed: %s] ', v_txt, v_err_text, c->'entries'), '[F5 failure (message had a NULL part)]');
  end if;
  -- F7 Q65B: a manager's end of a sleepover period stays within the shift, and overlaps no other period on it
  -- (a) an end after the shift's end (07:00) is recorded at the shift's end
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, is_sleepover)
  values (v_t, v_c, v_e1, v_f0 + 8, '22:00', '07:00', 'scheduled', true) returning id into v_s;
  insert into public.sleepover_periods (tenant_id, shift_id, employee_id, start_ts)
  values (v_t, v_s, v_e1, ((v_f0 + 9) + time '05:00') at time zone v_tz) returning id into v_sp;
  perform pg_temp.as_login(v_mgr1);
  r := public.record_sleepover_period_end(v_sp, ((v_f0 + 9) + time '16:00') at time zone v_tz, 'Forgot to end it');
  perform pg_temp.as_owner();
  if (r->>'end_ts')::timestamptz is distinct from ((v_f0 + 9) + time '07:00') at time zone v_tz
     or (select end_ts from public.sleepover_periods where id = v_sp) is distinct from ((v_f0 + 9) + time '07:00') at time zone v_tz then
    fails := fails || coalesce(format('[F7a an end after the shift was not capped at its end: %s] ', r), '[F7a failure (message had a NULL part)]');
  end if;
  -- (b) an end that overlaps an open period on the shift is refused
  insert into public.sleepover_periods (tenant_id, shift_id, employee_id, start_ts)
  values (v_t, v_s, v_e1, ((v_f0 + 9) + time '04:00') at time zone v_tz) returning id into v_sp;
  insert into public.sleepover_periods (tenant_id, shift_id, employee_id, start_ts)
  values (v_t, v_s, v_e1, ((v_f0 + 9) + time '04:20') at time zone v_tz);
  v_txt := pg_temp.try_as(v_mgr1, format('select public.record_sleepover_period_end(%L, %L, %L)', v_sp, ((v_f0 + 9) + time '04:30') at time zone v_tz, 'Forgot to end it'));
  if v_txt not like 'sleepover_period_overlaps%: end it no later than %04:20%' then fails := fails || coalesce('[F7b an end over an open period: ' || v_txt || '] ', '[F7b failure (message had a NULL part)]'); end if;
  -- (c) and one that overlaps a closed period; an end before it is recorded
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, is_sleepover)
  values (v_t, v_c, v_e1, v_f0 + 10, '22:00', '07:00', 'scheduled', true) returning id into v_s;
  insert into public.sleepover_periods (tenant_id, shift_id, employee_id, start_ts)
  values (v_t, v_s, v_e1, ((v_f0 + 11) + time '01:00') at time zone v_tz) returning id into v_sp;
  insert into public.sleepover_periods (tenant_id, shift_id, employee_id, start_ts, end_ts)
  values (v_t, v_s, v_e1, ((v_f0 + 11) + time '01:30') at time zone v_tz, ((v_f0 + 11) + time '02:30') at time zone v_tz);
  v_txt := pg_temp.try_as(v_mgr1, format('select public.record_sleepover_period_end(%L, %L, %L)', v_sp, ((v_f0 + 11) + time '02:00') at time zone v_tz, 'Forgot to end it'));
  v_err_text := pg_temp.try_as(v_mgr1, format('select public.record_sleepover_period_end(%L, %L, %L)', v_sp, ((v_f0 + 11) + time '01:20') at time zone v_tz, 'Forgot to end it'));
  if v_txt not like 'sleepover_period_overlaps%' or v_err_text <> '' then
    fails := fails || coalesce(format('[F7c an end over a closed period (%s), one before it (%s)] ', v_txt, v_err_text), '[F7c failure (message had a NULL part)]');
  end if;
  -- (d) a stale open period that a closed correction already covers cannot be closed: its time is not paid twice
  insert into public.sleepover_periods (tenant_id, shift_id, employee_id, start_ts, end_ts)
  values (v_t, v_s, v_e1, ((v_f0 + 11) + time '03:00') at time zone v_tz, ((v_f0 + 11) + time '04:30') at time zone v_tz);
  insert into public.sleepover_periods (tenant_id, shift_id, employee_id, start_ts)
  values (v_t, v_s, v_e1, ((v_f0 + 11) + time '03:30') at time zone v_tz) returning id into v_sp;
  v_txt := pg_temp.try_as(v_mgr1, format('select public.record_sleepover_period_end(%L, %L, %L)', v_sp, ((v_f0 + 11) + time '03:45') at time zone v_tz, 'Forgot to end it'));
  if v_txt not like 'sleepover_period_overlaps%' or (select end_ts from public.sleepover_periods where id = v_sp) is not null then
    fails := fails || coalesce('[F7d a stale open period already covered was closed: ' || v_txt || '] ', '[F7d failure (message had a NULL part)]');
  end if;
  -- (e) and the pay run does not list it (the closed one logs that time): the night is not held up for good
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours)
  values (v_t, v_c, v_e1, v_s, ((v_f0 + 10) + time '22:00') at time zone v_tz, ((v_f0 + 11) + time '07:00') at time zone v_tz, 9) returning id into v_a5;
  perform pg_temp.as_login(v_mgr1);
  c := public.preview_payroll_run(v_f0, v_f0 + 13, v_today);
  perform pg_temp.as_owner();
  if exists (select 1 from jsonb_array_elements(c->'entries') x, jsonb_array_elements(x->'pay_needs_review') y
              where y->>'reason' = 'sleepover_period_open' and y->>'shift_id' = v_s::text) then
    fails := fails || coalesce(format('[F7e a covered stale period still holds up the night: %s] ', c->'entries'), '[F7e failure (message had a NULL part)]');
  end if;
  -- an open one that nothing covers is still listed
  insert into public.sleepover_periods (tenant_id, shift_id, employee_id, start_ts)
  values (v_t, v_s, v_e1, ((v_f0 + 11) + time '05:00') at time zone v_tz) returning id into v_sp;
  perform pg_temp.as_login(v_mgr1);
  c := public.preview_payroll_run(v_f0, v_f0 + 13, v_today);
  perform pg_temp.as_owner();
  if (select count(*) from jsonb_array_elements(c->'entries') x, jsonb_array_elements(x->'pay_needs_review') y
       where y->>'reason' = 'sleepover_period_open' and y->>'sleepover_period_id' = v_sp::text) <> 1 then
    fails := fails || coalesce(format('[F7e an uncovered open period not listed: %s] ', c->'entries'), '[F7e failure (message had a NULL part)]');
  end if;
  delete from public.client_attendance where id = v_a5;
  -- (f) a shift since given to another worker: its period is still bounded by the shift, and closed
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, is_sleepover)
  values (v_t, v_c, v_e1, v_f0 + 12, '22:00', '07:00', 'scheduled', true) returning id into v_s;
  insert into public.sleepover_periods (tenant_id, shift_id, employee_id, start_ts)
  values (v_t, v_s, v_e1, ((v_f0 + 13) + time '06:00') at time zone v_tz) returning id into v_sp;
  update public.client_shifts set employee_id = v_e0 where id = v_s;
  perform pg_temp.as_login(v_mgr1);
  r := public.record_sleepover_period_end(v_sp, ((v_f0 + 13) + time '09:00') at time zone v_tz, 'Forgot to end it');
  perform pg_temp.as_owner();
  if (r->>'end_ts')::timestamptz is distinct from ((v_f0 + 13) + time '07:00') at time zone v_tz then
    fails := fails || coalesce(format('[F7f a reassigned shift''s period: %s] ', r), '[F7f failure (message had a NULL part)]');
  end if;

  -- F6 a manual entry inside a paid run's window for a worker that run pays is not approved (their entry is corrected);
  -- one for a worker with no entry in it is approved, the audit row naming the run
  insert into public.timesheet_manual_entries (tenant_id, employee_id, work_date, start_time, end_time, hours, client_id, status)
  values (v_t, v_e1, v_p0 + 5, '09:00', '12:00', 3, v_c, 'pending') returning id into v_me;
  v_txt := pg_temp.try_as(v_mgr1, format('select public.review_manual_timesheet(%L, true)', v_me));
  if v_txt not like 'manual_entry_in_closed_run: % is in pay run PAY-0043 (paid)%' or exists (select 1 from public.client_attendance where employee_id = v_e1 and check_in = ((v_p0 + 5) + time '09:00') at time zone v_tz) then
    fails := fails || coalesce('[F6 a manual entry in a paid run: ' || v_txt || '] ', '[F6 failure (message had a NULL part)]');
  end if;
  v_txt := pg_temp.try_as(v_mgr1, format('select public.review_manual_timesheet(%L, false, null, %L)', v_me, 'Paid by a correction of PAY-0043 instead'));
  if v_txt <> '' then fails := fails || coalesce('[F6 the manual entry could not be declined: ' || v_txt || '] ', '[F6 failure (message had a NULL part)]'); end if;
  insert into public.timesheet_manual_entries (tenant_id, employee_id, work_date, start_time, end_time, hours, client_id, status)
  values (v_t, v_e0, v_p0 + 5, '13:00', '15:00', 2, v_c, 'pending') returning id into v_me;
  v_txt := pg_temp.try_as(v_mgr1, format('select public.review_manual_timesheet(%L, true)', v_me));
  if v_txt <> '' or (select count(*) from public.audit_logs where entity_id = v_me and action = 'manual_timesheet_approved'
                       and new_data->>'inside_closed_run' = 'PAY-0043') <> 1 then
    fails := fails || coalesce('[F6 a manual entry for a worker the run does not pay: ' || v_txt || '] ', '[F6 failure (message had a NULL part)]');
  end if;

  -- ==============================================================================================================
  -- G: grants and the audit names
  -- ==============================================================================================================
  select string_agg(p.oid::regprocedure::text || ' to ' || r2, ', ') into v_txt
    from pg_proc p cross join (values ('anon'), ('authenticated')) roles(r2)
   where p.pronamespace = 'public'::regnamespace
     and p.proname in ('_payroll_next_run_number', '_payroll_business_day_after', '_payroll_super_due_date', '_payroll_compute_digest',
                       '_payroll_caller_tenant', '_payroll_overlapping_runs', 'tg_pay_run_inputs_lock', '_payroll_run_compute', '_payroll_settings',
                       '_payroll_staff_admin_count', '_payroll_requires_second_approver', 'tg_tenants_guard_payroll_second_approver',
                       '_payroll_schedules_for', '_payroll_income_year', 'tg_super_records_batch_link', 'apply_payroll_adjustments',
                       '_payroll_run_bill_lines', '_payroll_write_bill_lines', 'tg_attendances_checkout_window',
                       '_payroll_closed_runs_at')
     and has_function_privilege(r2, p.oid, 'execute');
  if v_txt is not null then fails := fails || coalesce('[G4 executable through the API: ' || v_txt || '] ', '[G4 failure (message had a NULL part)]'); end if;
  select string_agg(f, ', ') into v_txt from unnest(array['public.preview_payroll_run(date,date,date)', 'public.generate_payroll_run(date,date,date,uuid)',
      'public.approve_payroll_run(uuid,numeric)', 'public.mark_payroll_run_paid(uuid,date)', 'public.set_payroll_run_notes(uuid,text)',
      'public.payroll_run_status_for_super_batch(uuid)', 'public.set_payroll_second_approver(boolean)', 'public.payroll_approval_policy()']) f
   where has_function_privilege('anon', f, 'execute') or not has_function_privilege('authenticated', f, 'execute');
  if v_txt is not null then fails := fails || coalesce('[G4 the pay run''s functions'' grants: ' || v_txt || '] ', '[G4 failure (message had a NULL part)]'); end if;
  if has_table_privilege('authenticated', 'public.payroll_run_digests', 'select') or has_table_privilege('authenticated', 'public.payroll_run_counters', 'select') then
    fails := fails || coalesce('[G4 the digests or counters are readable through the API] ', '[G4 failure (message had a NULL part)]');
  end if;
  if not (select bool_and(a = any (public.audit_server_only_actions())) from unnest(array['payroll_run_approved', 'payroll_run_paid', 'payroll_self_approved', 'payroll_second_approver_set']) a) then
    fails := fails || coalesce('[G5 the server-only audit actions] ', '[G5 failure (message had a NULL part)]');
  end if;
  -- the patch that added them anchors on one entry, with no line break: a copy stored with CRLF line ends holds it too
  v_txt := replace(pg_get_functiondef('public.audit_server_only_actions()'::regprocedure), E'\n', E'\r\n');
  if position('''claim_outside_funding_periods'',' in replace(v_txt, E'\r\n', E'\n')) = 0 then
    fails := fails || coalesce('[G6 the audit action patch''s anchor is missing from a CRLF copy] ', '[G6 failure (message had a NULL part)]');
  end if;

  if fails is distinct from '' then
    raise exception 'server pay run regression FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'server pay run regression: all checks passed';
end
$suite$;

rollback;

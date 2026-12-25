-- Worker app to the design, part B (20260927190000): the Work hub — offers with award rate, board,
-- roster week with cancellations, timesheets + manual corrections, unavailability, leave basis,
-- pay slips, expenses.

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_c uuid; v_emp uuid; v_mgr uuid; v_tok text; v_sh uuid; v_sh2 uuid; v_cx uuid; v_run uuid; v_entry uuid;
  v_mon date := date_trunc('week', current_date)::date; v_sat date; v_j jsonb; v_n int; v_s text; v_id uuid; v_att uuid; v_num numeric;
  fails text := '';
begin
  v_sat := v_mon + 5;
  insert into public.tenants (name, slug, plan) values ('Harbour Care', 'wb-' || substr(md5(random()::text),1,8), 'business') returning id into v_t;
  insert into public.clients (tenant_id, name, segment, status, city, latitude, longitude)
  values (v_t, 'Emma Williams', 'ndis', 'active', 'Parramatta', -33.815, 151.001) returning id into v_c;
  insert into public.employees (tenant_id, full_name, is_active, hire_date, schads_employment_type)
  values (v_t, 'Alice Johnson', true, current_date - 400, 'part_time') returning id into v_emp;
  insert into public.document_compliance (tenant_id, employee_id, document_type, document_name, status, expiry_date, blocks_shifts)
  values (v_t, v_emp, 'worker_screening', 'NDIS Worker Screening', 'valid', current_date + 365, true);

  v_mgr := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  values (v_mgr, 'wbm-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated');
  insert into public.profiles (id, tenant_id, full_name) values (v_mgr, v_t, 'David Nguyen') on conflict (id) do update set tenant_id = excluded.tenant_id;
  insert into public.user_roles (user_id, role) values (v_mgr, 'manager') on conflict do nothing;

  -- award rate: confirmed L3.2, verified weekday rate, Saturday ×1.5
  insert into public.schads_worker_mapping (tenant_id, employee_id, stream, classification_level, pay_point, employment_type, status)
  values (v_t, v_emp, 'home_care_disability', 3, 2, 'full_time_part_time', 'confirmed');
  insert into public.schads_pay_rates (tenant_id, classification_level, pay_point, description, base_hourly_rate, saturday_multiplier, sunday_multiplier,
                                       stream, employment_type, source, is_active, effective_from, verified_at)
  values (v_t, 3, 2, 'SCHADS L3.2', 36.00, 1.5, 2.0, 'home_care_disability', 'full_time_part_time', 'award_default', true, current_date - 60, now());

  select session_token into v_tok from public.worker_mobile_issue_session(v_emp, '{}'::jsonb);

  -- O1: an offer on Saturday shows client, funding and the Saturday rate
  insert into public.client_shifts (tenant_id, client_id, shift_date, start_time, end_time, status, service_type, ndis_support_item_number)
  values (v_t, v_c, v_sat + 7, '10:00', '12:00', 'scheduled', 'Social Support', '04_210_0125_6_1') returning id into v_sh;
  insert into public.shift_offers (tenant_id, shift_id, offered_to_employee_id, offered_by, status) values (v_t, v_sh, v_emp, v_mgr, 'pending');
  select count(*), max(client_name) || '|' || max(funding_tag) || '|' || max(rate) into v_n, v_s from public.worker_mobile_get_offers_detail(v_tok);
  if v_n <> 1 or v_s is distinct from 'Emma Williams|NDIS · Core|54.00' then fails := fails || coalesce('[O1 ' || coalesce(v_s, 'null') || '] ', '[worker_mobile_design_b_regression.sql:43 failure (message had a NULL part)]'); end if;

  -- R1: roster week includes a client cancellation that is paid
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, service_type)
  values (v_t, v_c, v_emp, v_mon + 1, '09:00', '12:00', 'scheduled', 'Community Access') returning id into v_cx;
  update public.client_shifts set status = 'cancelled' where id = v_cx;
  insert into public.shift_cancellations (tenant_id, shift_id, cancelled_by_kind, notice_hours, worker_pay_outcome, worker_pay_window_hours, claim_outcome)
  values (v_t, v_cx, 'participant', 20, 'payable', 3, 'claimable');
  select count(*) filter (where cancelled and cancel_paid and cancelled_by = 'participant') into v_n from public.worker_mobile_get_roster_week(v_tok, v_mon);
  if v_n is distinct from 1 then fails := fails || coalesce('[R1 cancellation ' || v_n || '] ', '[worker_mobile_design_b_regression.sql:52 failure (message had a NULL part)]'); end if;

  -- T1: a check-in entry and a manual correction; approving creates the attendance payroll reads
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, service_type)
  values (v_t, v_c, v_emp, v_mon, '09:00', '11:00', 'completed', 'Community Access') returning id into v_sh2;
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours)
  values (v_t, v_c, v_emp, v_sh2, (v_mon + time '09:00') at time zone public.tenant_tz(v_t), (v_mon + time '11:02') at time zone public.tenant_tz(v_t), 2.03);
  if v_mon <= current_date then
    v_id := public.worker_mobile_add_manual_timesheet(v_tok, v_mon, '12:00', '13:30', 'forgot to check out');
    v_j := public.worker_mobile_get_timesheet_week(v_tok, v_mon);
    if jsonb_array_length(v_j->'entries') is distinct from 2 or (v_j->>'verified')::boolean is distinct from true then fails := fails || coalesce('[T1 ' || v_j::text || '] ', '[worker_mobile_design_b_regression.sql:62 failure (message had a NULL part)]'); end if;
    begin
      perform public.worker_mobile_add_manual_timesheet(v_tok, v_mon, '13:00', '14:00');
      fails := fails || coalesce('[T2 overlap accepted] ', '[worker_mobile_design_b_regression.sql:65 failure (message had a NULL part)]');
    exception when others then if sqlerrm <> 'overlapping_entry' then fails := fails || coalesce('[T2 ' || sqlerrm || '] ', '[worker_mobile_design_b_regression.sql:66 failure (message had a NULL part)]'); end if; end;
    perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
    v_att := public.review_manual_timesheet(v_id, true, null, 'ok');
    perform set_config('request.jwt.claims', '', true);
    select worked_hours into v_num from public.client_attendance where id = v_att and shift_id = v_sh2 and client_id = v_c;
    if v_num is distinct from 1.5 then fails := fails || coalesce('[T3 attendance ' || coalesce(v_num::text, 'null') || '] ', '[worker_mobile_design_b_regression.sql:71 failure (message had a NULL part)]'); end if;
    if (select status from public.timesheet_manual_entries where id = v_id) is distinct from 'approved' then fails := fails || coalesce('[T4 status] ', '[worker_mobile_design_b_regression.sql:72 failure (message had a NULL part)]'); end if;
  end if;

  -- U1: unavailability saved and listed; backwards dates refused
  perform public.worker_mobile_add_unavailability(v_tok, current_date + 3, current_date + 4, 'Uni class');
  select count(*) into v_n from public.worker_mobile_get_unavailability(v_tok) where reason = 'Uni class';
  if v_n <> 1 then fails := fails || coalesce('[U1] ', '[worker_mobile_design_b_regression.sql:78 failure (message had a NULL part)]'); end if;
  begin
    perform public.worker_mobile_add_unavailability(v_tok, current_date + 5, current_date + 4, null);
    fails := fails || coalesce('[U2 backwards accepted] ', '[worker_mobile_design_b_regression.sql:81 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'invalid_dates' then fails := fails || coalesce('[U2 ' || sqlerrm || '] ', '[worker_mobile_design_b_regression.sql:82 failure (message had a NULL part)]'); end if; end;

  -- E1: expense claim in the design's categories
  perform public.worker_mobile_add_expense(v_tok, 'parking', 12.5, 'Hospital visit');
  select category || '|' || amount || '|' || status into v_s from public.worker_mobile_get_expenses(v_tok);
  if v_s is distinct from 'travel|12.50|submitted' then fails := fails || coalesce('[E1 ' || coalesce(v_s, 'null') || '] ', '[worker_mobile_design_b_regression.sql:87 failure (message had a NULL part)]'); end if;
  begin
    perform public.worker_mobile_add_expense(v_tok, 'holiday', 10, null);
    fails := fails || coalesce('[E2 bad category accepted] ', '[worker_mobile_design_b_regression.sql:90 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'invalid_category' then fails := fails || coalesce('[E2 ' || sqlerrm || '] ', '[worker_mobile_design_b_regression.sql:91 failure (message had a NULL part)]'); end if; end;

  -- P1: pay slip detail, only the worker's own approved run; board shows the paid run
  insert into public.payroll_runs (tenant_id, run_number, period_start, period_end, status, approved_at)
  values (v_t, 'PR-1', v_mon - 14, v_mon - 1, 'draft', now()) returning id into v_run;
  insert into public.payroll_entries (tenant_id, payroll_run_id, employee_id, shifts, gross_pay, tax_amount, super_amount, net_pay, breakdown_json)
  values (v_t, v_run, v_emp, 4, 800, 120, 96, 680, '{"schadsLevel":3,"superRate":0.12}') returning id into v_entry;
  update public.payroll_runs set status = 'approved' where id = v_run;  -- runs are created draft, then approved (payroll lock)
  v_j := public.worker_mobile_get_payslip_detail(v_tok, v_entry);
  if (v_j->>'net')::numeric is distinct from 680 then fails := fails || coalesce('[P1 ' || coalesce(v_j::text, 'null') || '] ', '[worker_mobile_design_b_regression.sql:100 failure (message had a NULL part)]'); end if;
  v_j := public.worker_mobile_get_work_board(v_tok);
  if jsonb_array_length(v_j->'paid') is distinct from 1 or jsonb_array_length(v_j->'offered') is distinct from 1 then fails := fails || coalesce('[P2 board ' || v_j::text || '] ', '[worker_mobile_design_b_regression.sql:102 failure (message had a NULL part)]'); end if;
  -- P1b: the pay date shown is the day the pay was made (reg 3.46): the approval day until the run is paid, then its
  -- payment date (SEC7 part d)
  if v_j->'paid'->0->>'paid_on' is distinct from (select approved_at::date::text from public.payroll_runs where id = v_run)
     or public.worker_mobile_get_payslip_detail(v_tok, v_entry)->>'paid_on' is distinct from (select approved_at::date::text from public.payroll_runs where id = v_run) then
    fails := fails || coalesce('[P1b an approved run''s pay date: ' || v_j::text || '] ', '[worker_mobile_design_b_regression.sql P1b failure (message had a NULL part)]');
  end if;
  update public.payroll_runs set status = 'paid', payment_date = v_mon - 1 where id = v_run;
  if public.worker_mobile_get_work_board(v_tok)->'paid'->0->>'paid_on' is distinct from (v_mon - 1)::text
     or public.worker_mobile_get_payslip_detail(v_tok, v_entry)->>'paid_on' is distinct from (v_mon - 1)::text then
    fails := fails || coalesce('[P1b a paid run''s payment date not shown: ' || public.worker_mobile_get_payslip_detail(v_tok, v_entry)::text || '] ', '[worker_mobile_design_b_regression.sql P1b failure (message had a NULL part)]');
  end if;
  if public.worker_mobile_get_pay_context(v_tok)->>'employer' is distinct from 'Harbour Care' then fails := fails || coalesce('[P3 employer] ', '[worker_mobile_design_b_regression.sql:103 failure (message had a NULL part)]'); end if;

  -- L1: leave basis for the on-phone balance
  if public.worker_mobile_get_leave_basis(v_tok)->>'hire_date' is distinct from (current_date - 400)::text then fails := fails || coalesce('[L1] ', '[worker_mobile_design_b_regression.sql:106 failure (message had a NULL part)]'); end if;

  if fails is distinct from '' then raise exception 'worker mobile design B regression failed: %', coalesce(fails, '<a failure message contained NULL; see the suite>'); end if;
  raise notice 'worker mobile design B regression: all checks passed';
end $$;

rollback;

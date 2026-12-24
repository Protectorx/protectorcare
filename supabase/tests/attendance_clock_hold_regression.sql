-- SEC7A2: the pay hold on attendance whose clock times differ holds for every writer, pay and billing honour it, and
-- one open record per worker is enforced (20261225014700_attendance_clock_hold). Runs in CI against a database built
-- from migrations; everything is rolled back.
--
-- Pins:
--   H1 a web check-in sent late, then checked out: the record is held (clock_times_held, worked_hours 0, the server's
--      hours kept as recorded_hours); billing supports 0 hours for the shift (not its roster); completing the shift
--      sends its pay to review ('clock_times_undecided'), and the managers are told why in words
--   H2 the phone app's clock-out of a record checked in late on the web holds it too, and raises the clock alert again
--   H3 the phone app refuses a check-in while another of the worker's records is open ('checked_in_elsewhere:<shift>')
--   H4 the database refuses a second open record for one worker, whoever writes it (unique index)
--   H5 a worker cannot set or clear the hold or the decision through the API; nor can staff on someone else's record
--   H6 approve_hours_overrun refuses a shift whose only record over the roster is held ('clock_times_undecided')
--   H7 accept_device_clock_times releases the hold: the device's times, hours again, the decision recorded, billing
--      supports the accepted hours, and the shift's pay is worked out again (no longer in review for the hold)
--   H8 the server's times taken on an open record: a later check-out on time is not held; one that differs is; and
--      deciding that record again keeps its decided check-in
--   H9 accepting the times keeps the over-roster prompt for another record of the shift still held at the roster
--   H11 a record with no shift (a manager's own, from the Attendance tab) is not held, whatever its times: there is no
--       shift's clock alert to decide it on, so it would block pay for good
--   H12 billing refuses a held shift ('clock_times_undecided') and its billable amount is 0 h, not its roster; after
--       the decision it is no longer refused for the hold
--   H13 a held record cannot be locked (a timesheet's approval): 'clock_times_undecided'
--   H14 staff cannot change a device-timed record's check-in or the device's times, nor a held record's hours, through
--       the API
--   H15 deciding with nothing left to decide resolves the clock alert instead of leaving it open
--   H16 a group activity's records may be open together (web and phone), but not beside another shift's
--   H17 TS-01's auto-approval leaves a week with a held record for a manager (and does not fail the run)
--   H18 the hourly billing sweep passes over held shifts (they are refused until decided)
--   H19 an open record whose check-in differs and is undecided cannot be locked either
--   H20 staff cannot move a held record off its shift, nor change a held record's check-in when only its check-out
--       came from the device
--   H21 a login learns nothing from _attendance_shift_is_group about another organisation's shifts
--   P   the migration's in-place patches apply to functions stored with CRLF line endings (as in production)

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_tz text := 'Australia/Sydney'; v_now timestamptz := now();
  v_wrk uuid := gen_random_uuid(); v_mgr uuid := gen_random_uuid(); v_emp uuid; v_memp uuid; v_col uuid;
  v_cw uuid; v_cd uuid; v_ca uuid; v_cv uuid; v_cu uuid; v_cx uuid; v_cq uuid; v_cm uuid;
  v_sw uuid; v_sd uuid; v_sa uuid; v_sv uuid; v_su uuid; v_sx uuid; v_sq uuid; v_sm uuid; v_s uuid; v_m uuid;
  v_w uuid; v_d uuid; v_v uuid; v_u uuid; v_x1 uuid; v_x2 uuid;
  v_tok text; r record; v_n int; v_txt text; v_h numeric; v_res jsonb;
  v_wrk2 uuid := gen_random_uuid(); v_emp2 uuid; v_tok2 text; v_cg1 uuid; v_cg2 uuid; v_cn2 uuid; v_sg1 uuid; v_sg2 uuid; v_sn2 uuid; v_g1 uuid;
  v_cg3 uuid; v_sg3 uuid; v_week date; v_ts uuid; v_rost numeric; v_t2 uuid; v_c2x uuid; v_s2x uuid; v_z uuid;
  fails text := '';
begin
  insert into public.tenants (name, slug, plan, timezone) values ('CH Sydney', 'ch-' || substr(md5(random()::text), 1, 8), 'business', v_tz) returning id into v_t;
  insert into public.clients (tenant_id, name, segment, status) select v_t, 'CH Client ' || x, 'ndis', 'active' from unnest(array['W','D','A','V','U','X','Q','M','G1','G2','G3','N2']) x;
  select id into v_cw from public.clients where tenant_id = v_t and name = 'CH Client W';
  select id into v_cd from public.clients where tenant_id = v_t and name = 'CH Client D';
  select id into v_ca from public.clients where tenant_id = v_t and name = 'CH Client A';
  select id into v_cv from public.clients where tenant_id = v_t and name = 'CH Client V';
  select id into v_cu from public.clients where tenant_id = v_t and name = 'CH Client U';
  select id into v_cx from public.clients where tenant_id = v_t and name = 'CH Client X';
  select id into v_cq from public.clients where tenant_id = v_t and name = 'CH Client Q';
  select id into v_cm from public.clients where tenant_id = v_t and name = 'CH Client M';
  select id into v_cg1 from public.clients where tenant_id = v_t and name = 'CH Client G1';
  select id into v_cg2 from public.clients where tenant_id = v_t and name = 'CH Client G2';
  select id into v_cn2 from public.clients where tenant_id = v_t and name = 'CH Client N2';
  select id into v_cg3 from public.clients where tenant_id = v_t and name = 'CH Client G3';
  insert into auth.users (id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, aud, role)
  select u, 'ch-' || substr(md5(random()::text), 1, 10) || '@example.test', crypt('x', gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated', 'authenticated'
    from unnest(array[v_wrk, v_mgr, v_wrk2]) u;
  insert into public.profiles (id, tenant_id, full_name) values (v_wrk, v_t, 'CH Worker'), (v_mgr, v_t, 'CH Manager'), (v_wrk2, v_t, 'CH Group Worker')
  on conflict (id) do update set tenant_id = excluded.tenant_id;
  insert into public.user_roles (user_id, role) values (v_wrk, 'employee'), (v_mgr, 'manager'), (v_wrk2, 'employee') on conflict do nothing;
  insert into public.employees (tenant_id, full_name, is_active, hire_date, user_id) values (v_t, 'CH Worker', true, current_date - 400, v_wrk) returning id into v_emp;
  insert into public.employees (tenant_id, full_name, is_active, hire_date, user_id) values (v_t, 'CH Manager', true, current_date - 400, v_mgr) returning id into v_memp;
  insert into public.employees (tenant_id, full_name, is_active, hire_date) values (v_t, 'CH Colleague', true, current_date - 400) returning id into v_col;
  insert into public.employees (tenant_id, full_name, is_active, hire_date, user_id) values (v_t, 'CH Group Worker', true, current_date - 400, v_wrk2) returning id into v_emp2;
  -- the phone app checks compliance at check-in
  insert into public.document_compliance (tenant_id, employee_id, document_type, document_name, status, expiry_date, blocks_shifts)
  values (v_t, v_emp, 'worker_screening', 'NDIS Worker Screening', 'valid', current_date + 365, true),
         (v_t, v_emp2, 'worker_screening', 'NDIS Worker Screening', 'valid', current_date + 365, true);

  -- The worker's shifts, end to end around the current time in Sydney (one at a time; 1 h rosters but A and V):
  --   A [-1h, +1h]  V [-2h, -1h]  W [-4h, -3h]  U [-6h, -5h]  X [-8h, -7h]  D [-10h, -9h]; the colleague's Q [-1h, +1h]
  create temp table ch_sh (k text, emp uuid, cl uuid, a interval, b interval) on commit drop;
  insert into ch_sh values ('A', v_emp, v_ca, '-1 hour', '1 hour'), ('V', v_emp, v_cv, '-2 hours', '-1 hour'),
    ('W', v_emp, v_cw, '-4 hours', '-3 hours'), ('U', v_emp, v_cu, '-6 hours', '-5 hours'), ('X', v_emp, v_cx, '-8 hours', '-7 hours'),
    ('D', v_emp, v_cd, '-10 hours', '-9 hours'), ('Q', v_col, v_cq, '-1 hour', '1 hour');
  for r in select * from ch_sh loop
    insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
    values (v_t, r.cl, r.emp, ((v_now + r.a) at time zone v_tz)::date, ((v_now + r.a) at time zone v_tz)::time, ((v_now + r.b) at time zone v_tz)::time, 'scheduled')
    returning id into v_s;
    case r.k when 'A' then v_sa := v_s; when 'V' then v_sv := v_s; when 'W' then v_sw := v_s; when 'U' then v_su := v_s;
             when 'X' then v_sx := v_s; when 'D' then v_sd := v_s; when 'Q' then v_sq := v_s; end case;
  end loop;
  select session_token into v_tok from public.worker_mobile_issue_session(v_emp, '{}'::jsonb);
  -- the group worker's: two group activities at the same time (one worker, two participants) and an earlier visit
  -- that is not a group's
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, ndis_support_item_number)
  values (v_t, v_cg1, v_emp2, ((v_now - interval '30 minutes') at time zone v_tz)::date, ((v_now - interval '30 minutes') at time zone v_tz)::time,
          ((v_now + interval '90 minutes') at time zone v_tz)::time, 'scheduled', '04_102_0136_6_1') returning id into v_sg1;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, ndis_support_item_number)
  values (v_t, v_cg2, v_emp2, ((v_now - interval '30 minutes') at time zone v_tz)::date, ((v_now - interval '30 minutes') at time zone v_tz)::time,
          ((v_now + interval '90 minutes') at time zone v_tz)::time, 'scheduled', '04_102_0136_6_1') returning id into v_sg2;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, ndis_support_item_number)
  values (v_t, v_cg3, v_emp2, ((v_now - interval '30 minutes') at time zone v_tz)::date, ((v_now - interval '30 minutes') at time zone v_tz)::time,
          ((v_now + interval '90 minutes') at time zone v_tz)::time, 'scheduled', '04_102_0136_6_1') returning id into v_sg3;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_t, v_cn2, v_emp2, ((v_now - interval '3 hours') at time zone v_tz)::date, ((v_now - interval '3 hours') at time zone v_tz)::time,
          ((v_now - interval '2 hours') at time zone v_tz)::time, 'scheduled') returning id into v_sn2;
  select session_token into v_tok2 from public.worker_mobile_issue_session(v_emp2, '{}'::jsonb);

  -- H1: on the web, a check-in on W sent late (the device's time 3 h 30 ago) and its check-out (the device's 2 h 30 ago)
  perform set_config('request.jwt.claims', json_build_object('sub', v_wrk, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in)
  values (v_t, v_cw, v_emp, v_sw, v_now - interval '3 hours 30 minutes') returning id into v_w;
  -- the server's check-in moved an hour back (as the owner, which no stamp touches), so the held hours are real
  perform set_config('role', 'postgres', true);
  update public.client_attendance set check_in = v_now - interval '1 hour' where id = v_w;
  perform set_config('role', 'authenticated', true);
  update public.client_attendance set check_out = v_now - interval '2 hours 30 minutes' where id = v_w;
  -- H3 set-up: a check-in on D sent late, left open
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in)
  values (v_t, v_cd, v_emp, v_sd, v_now - interval '9 hours 30 minutes') returning id into v_d;
  -- H5: the worker tries to clear the hold and record a decision
  update public.client_attendance set clock_times_held = false, clock_times_decided_at = now() where id = v_w;
  perform set_config('role', 'postgres', true); perform set_config('request.jwt.claims', '', true);

  select clock_times_held, clock_times_decided_at, worked_hours, recorded_hours into r from public.client_attendance where id = v_w;
  if r.clock_times_held is distinct from true or r.clock_times_decided_at is not null or r.worked_hours is distinct from 0 or r.recorded_hours is distinct from 1.00 then
    fails := fails || coalesce('[H1/H5 W held ' || row_to_json(r)::text || ', expected held, undecided, 0 worked, the server''s 1.00 h recorded] ', '[H1 failure (message had a NULL part)]');
  end if;
  v_h := public._shift_supported_hours(v_sw);
  if v_h is distinct from 0 then fails := fails || coalesce('[H1b billing supports ' || v_h || ' h for a held shift, expected 0] ', '[H1b failure (message had a NULL part)]'); end if;
  update public.client_shifts set status = 'completed' where id = v_sw;
  select pay_status, review_reason into r from public.shift_pay where shift_id = v_sw;
  if r.pay_status is distinct from 'needs_review' or r.review_reason is distinct from 'clock_times_undecided' then
    fails := fails || coalesce('[H1c W''s pay ' || coalesce(r.pay_status, 'none') || ' / ' || coalesce(r.review_reason, 'none') || ', expected needs_review for the hold] ', '[H1c failure (message had a NULL part)]');
  end if;
  select count(*) into v_n from public.notifications
   where user_id = v_mgr and title = 'Shift pay needs review' and message like '%a manager has not decided which times to use%';
  if v_n < 1 then fails := fails || coalesce('[H1d the managers were not told in words why the pay waits] ', '[H1d failure (message had a NULL part)]'); end if;
  -- H12: W (with a price) is not billed while held, and bills no hours rather than its roster
  update public.client_shifts set unit_price = 50 where id = v_sw;
  v_res := public.bill_completed_shift(v_sw, null);
  if v_res ->> 'reason' is distinct from 'clock_times_undecided' then
    fails := fails || coalesce('[H12 billing a held shift gave ' || v_res::text || ', expected refused for the hold] ', '[H12 failure (message had a NULL part)]');
  end if;
  select b.hours, b.total into r from public._shift_billable_amount(v_sw) b;
  if r.hours is distinct from 0 or r.total is distinct from 0 then
    fails := fails || coalesce('[H12b a held shift''s billable amount ' || row_to_json(r)::text || ', expected 0 h, not the roster] ', '[H12b failure (message had a NULL part)]');
  end if;

  -- H3: the phone app's check-in to A while D is open
  begin
    perform public.worker_mobile_check_in(v_tok, v_sa, null, null);
    fails := fails || coalesce('[H3 the phone app checked in beside an open record] ', '[H3 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like 'checked_in_elsewhere:%' then fails := fails || coalesce('[H3 unexpected: ' || sqlerrm || '] ', '[H3 failure (message had a NULL part)]'); end if;
  end;
  -- H2: the phone app clocks D out (D's clock alert from the late check-in resolved first, as if dismissed: the hold
  -- raises it again)
  update public.shift_alerts set status = 'resolved' where shift_id = v_sd and alert_type = 'clock_time_differs';
  perform public.worker_mobile_clock_out(v_tok, v_sd, null, null, null);
  select count(*) into v_n from public.shift_alerts where shift_id = v_sd and alert_type = 'clock_time_differs' and status = 'open';
  if v_n is distinct from 1 then fails := fails || coalesce('[H2c the hold at the phone''s clock-out raised ' || v_n || ' clock alert(s), expected 1] ', '[H2c failure (message had a NULL part)]'); end if;
  -- H17: TS-01 on, and a submitted timesheet for D's week whose hours match the roster: D is held, so the run leaves
  -- the week for a manager (approving it would lock D, which is refused)
  insert into public.ops_policy_rules (tenant_id, rule_id, enabled, version, params)
  values (v_t, 'TS-01', true, 1, '{"tolerance_minutes": 15, "geofence_required": false}'::jsonb);
  v_week := date_trunc('week', (select cs.shift_date from public.client_shifts cs where cs.id = v_sd))::date;
  select coalesce(sum(case when cs.end_time >= cs.start_time then extract(epoch from (cs.end_time - cs.start_time)) / 3600.0
                           else extract(epoch from (cs.end_time - cs.start_time + interval '24 hours')) / 3600.0 end), 0)
    into v_rost from public.client_shifts cs
   where cs.tenant_id = v_t and cs.employee_id = v_emp and cs.status = 'completed' and cs.shift_date >= v_week and cs.shift_date < v_week + 7;
  insert into public.worker_timesheets (tenant_id, employee_id, week_start, status, total_hours, line_count, submitted_at, counted_from, counted_to)
  values (v_t, v_emp, v_week, 'submitted', v_rost, 2, now(), v_now - interval '2 days', v_now + interval '1 day') returning id into v_ts;
  begin
    perform public.run_timesheet_automation();
  exception when others then
    fails := fails || coalesce('[H17 the TS-01 run failed on a week with a held record: ' || sqlerrm || '] ', '[H17 failure (message had a NULL part)]');
  end;
  select status into v_txt from public.worker_timesheets where id = v_ts;
  if v_rost <= 0 or v_txt is distinct from 'submitted' then
    fails := fails || coalesce('[H17 the week (roster ' || v_rost || ' h) is ' || coalesce(v_txt, 'gone') || ', expected left submitted] ', '[H17 failure (message had a NULL part)]');
  end if;
  -- H13: a held record cannot be locked
  begin
    update public.client_attendance set is_locked = true, locked_at = now() where id = v_d;
    fails := fails || coalesce('[H13 a held record was locked] ', '[H13 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm is distinct from 'clock_times_undecided' then fails := fails || coalesce('[H13 unexpected: ' || sqlerrm || '] ', '[H13 failure (message had a NULL part)]'); end if;
  end;
  select clock_times_held, worked_hours, check_out into r from public.client_attendance where id = v_d;
  if r.clock_times_held is distinct from true or r.worked_hours is distinct from 0 or r.check_out is null then
    fails := fails || coalesce('[H2 the phone app''s clock-out of a late web check-in: ' || row_to_json(r)::text || ', expected held at 0] ', '[H2 failure (message had a NULL part)]');
  end if;
  v_h := public._shift_supported_hours(v_sd);
  if v_h is distinct from 0 then fails := fails || coalesce('[H2b billing supports ' || v_h || ' h for D, expected 0] ', '[H2b failure (message had a NULL part)]'); end if;

  -- H4: two open records for one worker, written by the owner (the colleague, on Q)
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in) values (v_t, v_cq, v_col, v_sq, v_now - interval '30 minutes');
  begin
    insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in) values (v_t, v_cq, v_col, v_sq, v_now - interval '20 minutes');
    fails := fails || coalesce('[H4 a second open record was written] ', '[H4 failure (message had a NULL part)]');
  exception when unique_violation then null;
  end;

  -- As the manager
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  -- H5b: staff cannot clear the hold on someone else's record through the API
  update public.client_attendance set clock_times_held = false where id = v_d;
  -- H14: nor change its check-in, the device's times or its hours
  update public.client_attendance set check_in = v_now - interval '9 hours 30 minutes', device_check_in = v_now, worked_hours = 5 where id = v_d;
  -- H20a: nor move it to another shift
  update public.client_attendance set shift_id = v_sa, client_id = v_ca where id = v_d;
  -- H6: W's only record over the roster is held
  begin
    perform public.approve_hours_overrun(v_sw, null, null);
    fails := fails || coalesce('[H6 a held record was approved as an overrun] ', '[H6 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm is distinct from 'clock_times_undecided' then fails := fails || coalesce('[H6 unexpected: ' || sqlerrm || '] ', '[H6 failure (message had a NULL part)]'); end if;
  end;
  -- H7: the device's times on W (3 h 30 to 2 h 30 ago: 1 h, W's roster)
  perform public.accept_device_clock_times(v_sw, 'was offline');
  perform set_config('role', 'postgres', true); perform set_config('request.jwt.claims', '', true);

  select clock_times_held, check_in, device_check_in, worked_hours into r from public.client_attendance where id = v_d;
  if r.clock_times_held is distinct from true then fails := fails || coalesce('[H5b staff cleared the hold through the API] ', '[H5b failure (message had a NULL part)]'); end if;
  if r.check_in is distinct from v_now or r.device_check_in is distinct from v_now - interval '9 hours 30 minutes' or r.worked_hours is distinct from 0 then
    fails := fails || coalesce('[H14 staff changed a held, device-timed record: ' || row_to_json(r)::text || '] ', '[H14 failure (message had a NULL part)]');
  end if;
  select shift_id into v_s from public.client_attendance where id = v_d;
  if v_s is distinct from v_sd then fails := fails || coalesce('[H20a staff moved a held record off its shift] ', '[H20a failure (message had a NULL part)]'); end if;
  -- H12c: W, decided, is no longer refused for the hold, and bills its accepted hour
  v_res := public.bill_completed_shift(v_sw, null);
  if v_res ->> 'reason' is not distinct from 'clock_times_undecided' then
    fails := fails || coalesce('[H12c W still refused for the hold after the decision: ' || v_res::text || '] ', '[H12c failure (message had a NULL part)]');
  end if;
  select b.hours into v_h from public._shift_billable_amount(v_sw) b;
  if v_h is distinct from 1.00 then fails := fails || coalesce('[H12d W''s billable hours after the decision ' || v_h || ', expected 1.00] ', '[H12d failure (message had a NULL part)]'); end if;
  select clock_times_held, clock_times_decided_at, worked_hours, recorded_hours, check_in, check_out into r from public.client_attendance where id = v_w;
  if r.clock_times_held or r.clock_times_decided_at is null or r.worked_hours is distinct from 1.00 or r.recorded_hours is not null
     or r.check_in is distinct from v_now - interval '3 hours 30 minutes' or r.check_out is distinct from v_now - interval '2 hours 30 minutes' then
    fails := fails || coalesce('[H7 W after the device''s times: ' || row_to_json(r)::text || ', expected released, decided, 1.00 h on the device''s times] ', '[H7 failure (message had a NULL part)]');
  end if;
  v_h := public._shift_supported_hours(v_sw);
  if v_h is distinct from 1.00 then fails := fails || coalesce('[H7b billing supports ' || v_h || ' h after the decision, expected 1.00] ', '[H7b failure (message had a NULL part)]'); end if;
  select review_reason into v_txt from public.shift_pay where shift_id = v_sw;
  if v_txt is not distinct from 'clock_times_undecided' then fails := fails || coalesce('[H7c W''s pay still in review for the hold after the decision] ', '[H7c failure (message had a NULL part)]'); end if;

  -- H8: on V, a check-in sent late (the device's time 50 minutes ago), left open; the manager takes the server's times
  perform set_config('request.jwt.claims', json_build_object('sub', v_wrk, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in)
  values (v_t, v_cv, v_emp, v_sv, v_now - interval '50 minutes') returning id into v_v;
  -- H19: before it is decided, V cannot be locked (it would be held at its check-out, and could not then be decided)
  perform set_config('role', 'postgres', true); perform set_config('request.jwt.claims', '', true);
  begin
    update public.client_attendance set is_locked = true, locked_at = now() where id = v_v;
    fails := fails || coalesce('[H19 an open record with undecided times was locked] ', '[H19 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm is distinct from 'clock_times_undecided' then fails := fails || coalesce('[H19 unexpected: ' || sqlerrm || '] ', '[H19 failure (message had a NULL part)]'); end if;
  end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  perform public.accept_device_clock_times(v_sv, null, true);
  -- the worker checks out on time (the device's time is the server's)
  perform set_config('request.jwt.claims', json_build_object('sub', v_wrk, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  update public.client_attendance set check_out = v_now where id = v_v;
  -- H8b: on U, likewise, but the check-out sent with the device's time an hour before the server's
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in)
  values (v_t, v_cu, v_emp, v_su, v_now - interval '5 hours 30 minutes') returning id into v_u;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  perform public.accept_device_clock_times(v_su, null, true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_wrk, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  update public.client_attendance set check_out = v_now - interval '1 hour' where id = v_u;
  perform set_config('role', 'postgres', true); perform set_config('request.jwt.claims', '', true);
  select clock_times_held, clock_times_decided_at into r from public.client_attendance where id = v_v;
  if r.clock_times_held or r.clock_times_decided_at is null then
    fails := fails || coalesce('[H8 V (decided, checked out on time) ' || row_to_json(r)::text || ', expected not held] ', '[H8 failure (message had a NULL part)]');
  end if;
  select clock_times_held into r from public.client_attendance where id = v_u;
  if r.clock_times_held is distinct from true then fails := fails || coalesce('[H8b U (decided, a check-out that differs) not held] ', '[H8b failure (message had a NULL part)]'); end if;
  -- H8c: the device's times on U now: its check-in stays the decided one (moved two hours back as the owner, so the
  -- device's check-out an hour ago comes after it), its check-out is the device's
  update public.client_attendance set check_in = v_now - interval '2 hours' where id = v_u;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  perform public.accept_device_clock_times(v_su, null);
  perform set_config('role', 'postgres', true); perform set_config('request.jwt.claims', '', true);
  select check_in, check_out, clock_times_held into r from public.client_attendance where id = v_u;
  if r.check_in is distinct from v_now - interval '2 hours' or r.check_out is distinct from v_now - interval '1 hour' or r.clock_times_held then
    fails := fails || coalesce('[H8c U decided again: ' || row_to_json(r)::text || ', expected the decided check-in kept and the device''s check-out] ', '[H8c failure (message had a NULL part)]');
  end if;

  -- H9: on X (1 h roster), a record the owner wrote at 3 h (held at the roster, with its prompt), then a late web
  -- check-in and check-out (held for its clock times); the device's times are taken on X
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours)
  values (v_t, v_cx, v_emp, v_sx, v_now - interval '9 hours', v_now - interval '6 hours', 3) returning id into v_x1;
  perform set_config('request.jwt.claims', json_build_object('sub', v_wrk, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in)
  values (v_t, v_cx, v_emp, v_sx, v_now - interval '7 hours 30 minutes') returning id into v_x2;
  update public.client_attendance set check_out = v_now - interval '7 hours' where id = v_x2;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  perform public.accept_device_clock_times(v_sx, null);
  perform set_config('role', 'postgres', true); perform set_config('request.jwt.claims', '', true);
  select worked_hours, recorded_hours into r from public.client_attendance where id = v_x1;
  select count(*) into v_n from public.shift_alerts where shift_id = v_sx and alert_type = 'hours_over_roster' and status = 'open';
  if r.worked_hours is distinct from 1.00 or r.recorded_hours is distinct from 3.00 or v_n is distinct from 1 then
    fails := fails || coalesce('[H9 X1 ' || row_to_json(r)::text || ' with ' || v_n || ' open over-roster prompt(s), expected 1.00 of 3.00 h and 1 prompt] ', '[H9 failure (message had a NULL part)]');
  end if;

  -- H11: the manager's own record from the Attendance tab (no shift), sent late, on their own shift M today
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_t, v_cm, v_memp, (v_now at time zone v_tz)::date, '00:00', '23:59', 'scheduled') returning id into v_sm;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  insert into public.client_attendance (tenant_id, client_id, employee_id, check_in)
  values (v_t, v_cm, v_memp, v_now - interval '40 minutes') returning id into v_m;
  update public.client_attendance set check_out = v_now - interval '10 minutes' where id = v_m;
  perform set_config('role', 'postgres', true); perform set_config('request.jwt.claims', '', true);
  update public.client_shifts set status = 'completed' where id = v_sm;
  select a.clock_times_held, sp.review_reason into r
    from public.client_attendance a left join public.shift_pay sp on sp.shift_id = v_sm where a.id = v_m;
  if r.clock_times_held is distinct from false or r.review_reason is not distinct from 'clock_times_undecided' then
    fails := fails || coalesce('[H11 a record with no shift: ' || row_to_json(r)::text || ', expected not held and the shift''s pay not in review for it] ', '[H11 failure (message had a NULL part)]');
  end if;

  -- H18: the hourly sweep's selection passes over held shifts (bill_completed_shift refuses them, so they would be
  -- rescanned every run and crowd out billable shifts); a selection filter, pinned in the function
  if position('a.shift_id = cs.id and a.check_out is not null and a.clock_times_held'
              in replace(pg_get_functiondef('public.bill_unbilled_completed_shifts(integer)'::regprocedure), E'\r\n', E'\n')) = 0 then
    fails := fails || coalesce('[H18 the billing sweep does not pass over held shifts] ', '[H18 failure (message had a NULL part)]');
  end if;

  -- H20b: a record held for its check-out alone (the owner wrote it: no device check-in) keeps its check-in against
  -- staff through the API
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, device_check_out)
  values (v_t, v_cw, v_emp, v_sw, v_now - interval '3 hours 20 minutes', v_now - interval '3 hours 10 minutes', v_now - interval '4 hours')
  returning id into v_z;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  update public.client_attendance set check_in = v_now - interval '5 hours' where id = v_z;
  perform set_config('role', 'postgres', true); perform set_config('request.jwt.claims', '', true);
  select clock_times_held, check_in into r from public.client_attendance where id = v_z;
  if r.clock_times_held is distinct from true or r.check_in is distinct from v_now - interval '3 hours 20 minutes' then
    fails := fails || coalesce('[H20b a held record''s check-in changed through the API: ' || row_to_json(r)::text || '] ', '[H20b failure (message had a NULL part)]');
  end if;

  -- H21: another organisation's group shift, asked about by this organisation's worker: false; their own: true
  insert into public.tenants (name, slug, plan) values ('CH Other', 'cho-' || substr(md5(random()::text), 1, 8), 'business') returning id into v_t2;
  insert into public.clients (tenant_id, name, segment, status) values (v_t2, 'CH Other Client', 'ndis', 'active') returning id into v_c2x;
  insert into public.client_shifts (tenant_id, client_id, shift_date, start_time, end_time, status, ndis_support_item_number)
  values (v_t2, v_c2x, current_date + 3, '09:00', '11:00', 'scheduled', '04_102_0136_6_1') returning id into v_s2x;
  perform set_config('request.jwt.claims', json_build_object('sub', v_wrk2, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  if public._attendance_shift_is_group(v_s2x) or not public._attendance_shift_is_group(v_sg1) then
    fails := fails || coalesce('[H21 _attendance_shift_is_group answered about another organisation''s shift, or not about the caller''s own] ', '[H21 failure (message had a NULL part)]');
  end if;
  perform set_config('role', 'postgres', true); perform set_config('request.jwt.claims', '', true);

  -- H15: on A, a late web check-in (the alert raised), whose times the owner then corrects: nothing is left to decide,
  -- and deciding resolves the alert
  perform set_config('request.jwt.claims', json_build_object('sub', v_wrk, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in)
  values (v_t, v_ca, v_emp, v_sa, v_now - interval '50 minutes') returning id into v_s;
  perform set_config('role', 'postgres', true); perform set_config('request.jwt.claims', '', true);
  update public.client_attendance set device_check_in = check_in where id = v_s;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  v_res := public.accept_device_clock_times(v_sa, null);
  perform set_config('role', 'postgres', true); perform set_config('request.jwt.claims', '', true);
  select count(*) into v_n from public.shift_alerts where shift_id = v_sa and alert_type = 'clock_time_differs' and status <> 'resolved';
  if (v_res ->> 'records')::int is distinct from 0 or v_n is distinct from 0 then
    fails := fails || coalesce('[H15 nothing to decide gave ' || coalesce(v_res::text, 'null') || ' with ' || v_n || ' clock alert(s) left open] ', '[H15 failure (message had a NULL part)]');
  end if;

  -- H16: the group worker checks in to group activity G1 on the web and G2 on the phone (both open), then cannot check
  -- in to the visit that is not a group's
  perform set_config('request.jwt.claims', json_build_object('sub', v_wrk2, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in)
  values (v_t, v_cg1, v_emp2, v_sg1, v_now - interval '20 minutes') returning id into v_g1;
  perform set_config('role', 'postgres', true); perform set_config('request.jwt.claims', '', true);
  begin
    v_res := public.worker_mobile_check_in(v_tok2, v_sg2, null, null);
    if v_res ->> 'ok' is distinct from 'true' then fails := fails || coalesce('[H16 the phone''s group check-in gave ' || v_res::text || '] ', '[H16 failure (message had a NULL part)]'); end if;
  exception when others then
    fails := fails || coalesce('[H16 the phone refused a second group activity: ' || sqlerrm || '] ', '[H16 failure (message had a NULL part)]');
  end;
  -- and a third group activity, on the web
  perform set_config('request.jwt.claims', json_build_object('sub', v_wrk2, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  begin
    insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in)
    values (v_t, v_cg3, v_emp2, v_sg3, v_now - interval '15 minutes');
  exception when others then
    fails := fails || coalesce('[H16 the web refused a third group activity: ' || sqlerrm || '] ', '[H16 failure (message had a NULL part)]');
  end;
  perform set_config('role', 'postgres', true); perform set_config('request.jwt.claims', '', true);
  select count(*) into v_n from public.client_attendance where employee_id = v_emp2 and check_out is null and is_group;
  if v_n is distinct from 3 then fails := fails || coalesce('[H16b ' || v_n || ' open group records, expected 3] ', '[H16b failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_wrk2, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  begin
    insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in)
    values (v_t, v_cn2, v_emp2, v_sn2, v_now - interval '2 hours 30 minutes');
    fails := fails || coalesce('[H16c a check-in beside open group activities was accepted] ', '[H16c failure (message had a NULL part)]');
  exception when others then
    if sqlerrm is distinct from 'already_checked_in' then fails := fails || coalesce('[H16c unexpected: ' || sqlerrm || '] ', '[H16c failure (message had a NULL part)]'); end if;
  end;
  perform set_config('role', 'postgres', true); perform set_config('request.jwt.claims', '', true);

  if fails is distinct from '' then
    raise exception 'attendance clock hold regression failed: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'attendance clock hold regression: all checks passed';
end $$;

-- ---- P: the in-place patches also apply to functions stored with CRLF line endings --------------------------------
-- Production's copies of many functions carry CRLF; the migration normalises each fetched definition to LF before it
-- counts and applies its anchors. Here each patched function is put back as it was before the migration, stored with
-- CRLF, and the migration's patch loop is run on it again (its rows copied from the migration: keep them in step);
-- each must apply and give back exactly the function the migration produced.
do $$
declare
  p record; d text; v_n int; fails text := '';
begin
  create temp table ch_orig on commit drop as
    select distinct t.fn, pg_get_functiondef(t.fn::regprocedure) as def from (values
    -- shift pay: a held record it would pay sends the shift to review
    (1, 'public._compute_shift_pay(uuid,uuid)', 'before', $a$  select count(*),
         sum(case when a.worked_hours > 0 then a.worked_hours
$a$, $b$  -- 20261225014700: a closed record held for its clock times is not paid until a manager decides its times
  -- (accept_device_clock_times); the shift's pay waits for review meanwhile.
  if exists (select 1 from public.client_attendance a
              where a.shift_id = _shift_id and a.tenant_id = s.tenant_id and a.employee_id = s.employee_id
                and a.check_out is not null and a.clock_times_held) then
    return public._shift_pay_mark_review(_shift_id, 'clock_times_undecided', '{}'::jsonb, null, 'attendance', _actor);
  end if;
$b$),
    -- the review's wording
    (3, 'public._shift_pay_mark_review(uuid,text,jsonb,numeric,text,uuid)', 'before', $a$      when 'calculation_error' then 'the pay calculation failed'
$a$, $b$      when 'clock_times_undecided' then 'a check-in or check-out reached the server more than 10 minutes from the device''s time and a manager has not decided which times to use (the shift''s clock alert)'
$b$),
    -- billing's supported hours: a held record supports none
    (4, 'public._shift_supported_hours(uuid)', 'replace', $a$    from (select case when a.worked_hours > 0 then a.worked_hours
$a$, $b$    from (select case when a.clock_times_held then 0 when a.worked_hours > 0 then a.worked_hours
$b$),
    -- billing's amount: while a closed record is held the shift bills no hours (not its roster)
    (5, 'public._shift_billable_amount(uuid)', 'replace', $a$  if v_hours is null or v_hours <= 0 then
$a$, $b$  -- 20261225014700: while a closed record is held for its clock times the shift supports no hours (not its roster)
  if exists (select 1 from public.client_attendance a where a.shift_id = _shift_id and a.check_out is not null and a.clock_times_held) then
    v_hours := 0;
  elsif v_hours is null or v_hours <= 0 then
$b$),
    -- billing itself: a held shift is not billed until its times are decided
    (6, 'public.bill_completed_shift(uuid,uuid)', 'before', $a$  -- Staff removed this shift from an invoice (a dispute correction): automatic billing leaves it alone.
$a$, $b$  -- 20261225014700: a closed record held for its clock times is not billed until a manager decides its times
  -- (accept_device_clock_times bills the shift then).
  if exists (select 1 from public.client_attendance a where a.shift_id = _shift_id and a.check_out is not null and a.clock_times_held) then
    return jsonb_build_object('billed', false, 'reason', 'clock_times_undecided');
  end if;
$b$),
    -- TS-01's auto-approval: a week with undecided times waits for a manager (whose approval is refused until decided)
    (7, 'public.run_timesheet_automation()', 'after', $a$    if not v_rule.enabled then continue; end if;
$a$, $b$    -- 20261225014700: a week with a record whose clock times are undecided (held, or open with a check-in that
    -- differs) is left for a manager
    if exists (select 1 from public.client_attendance a
                where a.tenant_id = rec.tenant_id and a.employee_id = rec.employee_id
                  and (a.clock_times_held
                       or (a.check_out is null and a.shift_id is not null and a.clock_times_decided_at is null
                           and abs(extract(epoch from (a.device_check_in - a.check_in))) > 600))
                  and public._timesheet_counted_range(rec.id) @> a.check_in) then continue; end if;
$b$),
    -- the phone app's check-in: one open record per worker, but for a group activity's (after its compliance check,
    -- before the geofence)
    (8, 'public.worker_mobile_check_in(text,uuid,double precision,double precision)', 'before', $a$  select latitude, longitude, coalesce(geofence_radius_meters, 100) as radius into _c
$a$, $b$  -- 20261225014700: one open record per worker (also the unique index client_attendance_one_open_per_employee), but for
  -- a group activity's: 'checked_in_elsewhere:<the open shift>'.
  if exists (select 1 from public.client_attendance a where a.employee_id = _session.employee_id and a.check_out is null
               and not (a.is_group and public._attendance_shift_is_group(_shift_id))) then
    raise exception 'checked_in_elsewhere:%', coalesce((select public._shift_ref(a.shift_id) from public.client_attendance a
                                                          where a.employee_id = _session.employee_id and a.check_out is null
                                                          order by a.check_in desc limit 1), 'another shift')
      using hint = 'Clock out of the other shift first, or ask the office to close it.';
  end if;
$b$),
    -- the hourly billing sweep: a held shift is refused until decided, so it is not rescanned every run
    (9, 'public.bill_unbilled_completed_shifts(integer)', 'before', $a$    order by cs.completed_at nulls last
$a$, $b$      -- 20261225014700: nor a shift with a record held for its clock times (refused until a manager decides them,
      -- which bills it)
      and not exists (select 1 from public.client_attendance a
                       where a.shift_id = cs.id and a.check_out is not null and a.clock_times_held)
$b$)
  ) as t(n, fn, how, anchor, ins);
  -- unpatch each, in reverse order, and store it with CRLF
  for p in select * from (values
    -- shift pay: a held record it would pay sends the shift to review
    (1, 'public._compute_shift_pay(uuid,uuid)', 'before', $a$  select count(*),
         sum(case when a.worked_hours > 0 then a.worked_hours
$a$, $b$  -- 20261225014700: a closed record held for its clock times is not paid until a manager decides its times
  -- (accept_device_clock_times); the shift's pay waits for review meanwhile.
  if exists (select 1 from public.client_attendance a
              where a.shift_id = _shift_id and a.tenant_id = s.tenant_id and a.employee_id = s.employee_id
                and a.check_out is not null and a.clock_times_held) then
    return public._shift_pay_mark_review(_shift_id, 'clock_times_undecided', '{}'::jsonb, null, 'attendance', _actor);
  end if;
$b$),
    -- the review's wording
    (3, 'public._shift_pay_mark_review(uuid,text,jsonb,numeric,text,uuid)', 'before', $a$      when 'calculation_error' then 'the pay calculation failed'
$a$, $b$      when 'clock_times_undecided' then 'a check-in or check-out reached the server more than 10 minutes from the device''s time and a manager has not decided which times to use (the shift''s clock alert)'
$b$),
    -- billing's supported hours: a held record supports none
    (4, 'public._shift_supported_hours(uuid)', 'replace', $a$    from (select case when a.worked_hours > 0 then a.worked_hours
$a$, $b$    from (select case when a.clock_times_held then 0 when a.worked_hours > 0 then a.worked_hours
$b$),
    -- billing's amount: while a closed record is held the shift bills no hours (not its roster)
    (5, 'public._shift_billable_amount(uuid)', 'replace', $a$  if v_hours is null or v_hours <= 0 then
$a$, $b$  -- 20261225014700: while a closed record is held for its clock times the shift supports no hours (not its roster)
  if exists (select 1 from public.client_attendance a where a.shift_id = _shift_id and a.check_out is not null and a.clock_times_held) then
    v_hours := 0;
  elsif v_hours is null or v_hours <= 0 then
$b$),
    -- billing itself: a held shift is not billed until its times are decided
    (6, 'public.bill_completed_shift(uuid,uuid)', 'before', $a$  -- Staff removed this shift from an invoice (a dispute correction): automatic billing leaves it alone.
$a$, $b$  -- 20261225014700: a closed record held for its clock times is not billed until a manager decides its times
  -- (accept_device_clock_times bills the shift then).
  if exists (select 1 from public.client_attendance a where a.shift_id = _shift_id and a.check_out is not null and a.clock_times_held) then
    return jsonb_build_object('billed', false, 'reason', 'clock_times_undecided');
  end if;
$b$),
    -- TS-01's auto-approval: a week with undecided times waits for a manager (whose approval is refused until decided)
    (7, 'public.run_timesheet_automation()', 'after', $a$    if not v_rule.enabled then continue; end if;
$a$, $b$    -- 20261225014700: a week with a record whose clock times are undecided (held, or open with a check-in that
    -- differs) is left for a manager
    if exists (select 1 from public.client_attendance a
                where a.tenant_id = rec.tenant_id and a.employee_id = rec.employee_id
                  and (a.clock_times_held
                       or (a.check_out is null and a.shift_id is not null and a.clock_times_decided_at is null
                           and abs(extract(epoch from (a.device_check_in - a.check_in))) > 600))
                  and public._timesheet_counted_range(rec.id) @> a.check_in) then continue; end if;
$b$),
    -- the phone app's check-in: one open record per worker, but for a group activity's (after its compliance check,
    -- before the geofence)
    (8, 'public.worker_mobile_check_in(text,uuid,double precision,double precision)', 'before', $a$  select latitude, longitude, coalesce(geofence_radius_meters, 100) as radius into _c
$a$, $b$  -- 20261225014700: one open record per worker (also the unique index client_attendance_one_open_per_employee), but for
  -- a group activity's: 'checked_in_elsewhere:<the open shift>'.
  if exists (select 1 from public.client_attendance a where a.employee_id = _session.employee_id and a.check_out is null
               and not (a.is_group and public._attendance_shift_is_group(_shift_id))) then
    raise exception 'checked_in_elsewhere:%', coalesce((select public._shift_ref(a.shift_id) from public.client_attendance a
                                                          where a.employee_id = _session.employee_id and a.check_out is null
                                                          order by a.check_in desc limit 1), 'another shift')
      using hint = 'Clock out of the other shift first, or ask the office to close it.';
  end if;
$b$),
    -- the hourly billing sweep: a held shift is refused until decided, so it is not rescanned every run
    (9, 'public.bill_unbilled_completed_shifts(integer)', 'before', $a$    order by cs.completed_at nulls last
$a$, $b$      -- 20261225014700: nor a shift with a record held for its clock times (refused until a manager decides them,
      -- which bills it)
      and not exists (select 1 from public.client_attendance a
                       where a.shift_id = cs.id and a.check_out is not null and a.clock_times_held)
$b$)
  ) as t(n, fn, how, anchor, ins) order by n desc loop
    d := replace(pg_get_functiondef(p.fn::regprocedure), E'\r\n', E'\n');
    if position(p.ins in d) = 0 then
      fails := fails || coalesce('[P1 patch ' || p.n || ' is not in ' || p.fn || ' to take out] ', '[P1 failure (message had a NULL part)]');
      continue;
    end if;
    d := replace(d, case p.how when 'before' then p.ins || p.anchor when 'after' then p.anchor || p.ins else p.ins end, p.anchor);
    execute replace(d, E'\n', E'\r\n');
    if position(E'\r' in (select pr.prosrc from pg_proc pr where pr.oid = p.fn::regprocedure)) = 0 then
      fails := fails || coalesce('[P1 the unpatched ' || p.fn || ' was not stored with CRLF] ', '[P1 failure (message had a NULL part)]');
    end if;
  end loop;
  -- the migration's patch loop
  for p in select * from (values
    -- shift pay: a held record it would pay sends the shift to review
    (1, 'public._compute_shift_pay(uuid,uuid)', 'before', $a$  select count(*),
         sum(case when a.worked_hours > 0 then a.worked_hours
$a$, $b$  -- 20261225014700: a closed record held for its clock times is not paid until a manager decides its times
  -- (accept_device_clock_times); the shift's pay waits for review meanwhile.
  if exists (select 1 from public.client_attendance a
              where a.shift_id = _shift_id and a.tenant_id = s.tenant_id and a.employee_id = s.employee_id
                and a.check_out is not null and a.clock_times_held) then
    return public._shift_pay_mark_review(_shift_id, 'clock_times_undecided', '{}'::jsonb, null, 'attendance', _actor);
  end if;
$b$),
    -- the review's wording
    (3, 'public._shift_pay_mark_review(uuid,text,jsonb,numeric,text,uuid)', 'before', $a$      when 'calculation_error' then 'the pay calculation failed'
$a$, $b$      when 'clock_times_undecided' then 'a check-in or check-out reached the server more than 10 minutes from the device''s time and a manager has not decided which times to use (the shift''s clock alert)'
$b$),
    -- billing's supported hours: a held record supports none
    (4, 'public._shift_supported_hours(uuid)', 'replace', $a$    from (select case when a.worked_hours > 0 then a.worked_hours
$a$, $b$    from (select case when a.clock_times_held then 0 when a.worked_hours > 0 then a.worked_hours
$b$),
    -- billing's amount: while a closed record is held the shift bills no hours (not its roster)
    (5, 'public._shift_billable_amount(uuid)', 'replace', $a$  if v_hours is null or v_hours <= 0 then
$a$, $b$  -- 20261225014700: while a closed record is held for its clock times the shift supports no hours (not its roster)
  if exists (select 1 from public.client_attendance a where a.shift_id = _shift_id and a.check_out is not null and a.clock_times_held) then
    v_hours := 0;
  elsif v_hours is null or v_hours <= 0 then
$b$),
    -- billing itself: a held shift is not billed until its times are decided
    (6, 'public.bill_completed_shift(uuid,uuid)', 'before', $a$  -- Staff removed this shift from an invoice (a dispute correction): automatic billing leaves it alone.
$a$, $b$  -- 20261225014700: a closed record held for its clock times is not billed until a manager decides its times
  -- (accept_device_clock_times bills the shift then).
  if exists (select 1 from public.client_attendance a where a.shift_id = _shift_id and a.check_out is not null and a.clock_times_held) then
    return jsonb_build_object('billed', false, 'reason', 'clock_times_undecided');
  end if;
$b$),
    -- TS-01's auto-approval: a week with undecided times waits for a manager (whose approval is refused until decided)
    (7, 'public.run_timesheet_automation()', 'after', $a$    if not v_rule.enabled then continue; end if;
$a$, $b$    -- 20261225014700: a week with a record whose clock times are undecided (held, or open with a check-in that
    -- differs) is left for a manager
    if exists (select 1 from public.client_attendance a
                where a.tenant_id = rec.tenant_id and a.employee_id = rec.employee_id
                  and (a.clock_times_held
                       or (a.check_out is null and a.shift_id is not null and a.clock_times_decided_at is null
                           and abs(extract(epoch from (a.device_check_in - a.check_in))) > 600))
                  and public._timesheet_counted_range(rec.id) @> a.check_in) then continue; end if;
$b$),
    -- the phone app's check-in: one open record per worker, but for a group activity's (after its compliance check,
    -- before the geofence)
    (8, 'public.worker_mobile_check_in(text,uuid,double precision,double precision)', 'before', $a$  select latitude, longitude, coalesce(geofence_radius_meters, 100) as radius into _c
$a$, $b$  -- 20261225014700: one open record per worker (also the unique index client_attendance_one_open_per_employee), but for
  -- a group activity's: 'checked_in_elsewhere:<the open shift>'.
  if exists (select 1 from public.client_attendance a where a.employee_id = _session.employee_id and a.check_out is null
               and not (a.is_group and public._attendance_shift_is_group(_shift_id))) then
    raise exception 'checked_in_elsewhere:%', coalesce((select public._shift_ref(a.shift_id) from public.client_attendance a
                                                          where a.employee_id = _session.employee_id and a.check_out is null
                                                          order by a.check_in desc limit 1), 'another shift')
      using hint = 'Clock out of the other shift first, or ask the office to close it.';
  end if;
$b$),
    -- the hourly billing sweep: a held shift is refused until decided, so it is not rescanned every run
    (9, 'public.bill_unbilled_completed_shifts(integer)', 'before', $a$    order by cs.completed_at nulls last
$a$, $b$      -- 20261225014700: nor a shift with a record held for its clock times (refused until a manager decides them,
      -- which bills it)
      and not exists (select 1 from public.client_attendance a
                       where a.shift_id = cs.id and a.check_out is not null and a.clock_times_held)
$b$)
  ) as t(n, fn, how, anchor, ins) order by n loop
    d := replace(pg_get_functiondef(p.fn::regprocedure), E'\r\n', E'\n');
    if position(p.ins in d) > 0 then continue; end if;
    v_n := (length(d) - length(replace(d, p.anchor, ''))) / length(p.anchor);
    if v_n <> 1 then
      fails := fails || coalesce('[P2 patch ' || p.n || ' matched ' || v_n || ' time(s) on the CRLF copy of ' || p.fn || ', wanted 1] ', '[P2 failure (message had a NULL part)]');
      continue;
    end if;
    execute replace(d, p.anchor, case p.how when 'before' then p.ins || p.anchor when 'after' then p.anchor || p.ins else p.ins end);
  end loop;
  -- each function is the migration's result again
  for p in select * from ch_orig loop
    if pg_get_functiondef(p.fn::regprocedure) is distinct from p.def then
      fails := fails || coalesce('[P3 the CRLF copy of ' || p.fn || ', patched again, differs from the migration''s result] ', '[P3 failure (message had a NULL part)]');
    end if;
  end loop;
  if fails is distinct from '' then
    raise exception 'attendance clock hold regression (P) failed: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'attendance clock hold regression (P): the patches apply to CRLF copies';
end $$;

rollback;

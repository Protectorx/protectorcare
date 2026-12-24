-- P14 (4 of 4): a timesheet week is the organisation's own week (20261223204100_timesheet_weeks_in_tenant_time).
-- Runs in CI against a database built from migrations; everything is rolled back.
--
-- Pins (an organisation in Sydney, in July, so AEST, UTC+10):
--   W1 submit_timesheet counts the attendance from Monday 00:00 local to the next Monday 00:00 local: a Monday 07:00
--      shift (Sunday 21:00 UTC) is in its own week, a Sunday 23:00 shift (13:00 UTC) is too, and the next Monday
--      07:00 shift is not (under the old UTC bounds the first was in the previous week and the last in this one)
--   W2 review_timesheet locks exactly those rows on approval, and not the next week's
--   W3 the next week's timesheet counts the next Monday's shift
--   W4 an organisation in Perth (UTC+8) gets its own midnight: a Monday 07:00 Perth shift (Sunday 23:00 UTC) is in
--      the Monday week
--   W5 the two functions keep their access rules: a worker cannot approve, staff of another organisation cannot,
--      anon cannot call them
--   W6 each timesheet records the span it counted (counted_from / counted_to); one with none (submitted before
--      the change, when weeks were counted in UTC) is locked by its UTC week on approval, so approval locks the
--      rows it was counted over
--   W7 the switchover: when the week before was counted by its UTC week (no recorded span), this week starts where
--      that one ended (Monday 10:00 in Sydney), so a Monday 07:00 shift is not in both timesheets
--   W8 likewise when the week after already exists with no recorded span: this week ends where that one starts
--   W9 the nightly auto-approval (rule TS-01) locks the span the timesheet counted (a Perth Monday 07:00 shift,
--      before the UTC week starts)
--   W10 the Ops Inbox approve action locks the span the timesheet counted

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_p uuid; v_tb uuid;
  v_wrk uuid := gen_random_uuid(); v_mgr uuid := gen_random_uuid(); v_wrkp uuid := gen_random_uuid(); v_mgrb uuid := gen_random_uuid();
  v_emp uuid; v_empp uuid; v_client uuid; v_clientp uuid;
  v_mon uuid; v_wed uuid; v_sun uuid; v_next uuid; v_late uuid; v_perth uuid;
  v_sw1 uuid; v_sw2 uuid; v_ops uuid; v_ch uuid; v_ex uuid;
  v_j jsonb; v_ts uuid; v_ts2 uuid; v_ts10 uuid; v_tsp uuid; v_n int; v_s text; v_from timestamptz; v_to timestamptz;
  fails text := '';
begin
  insert into public.tenants (name, slug, plan, timezone) values ('TW Sydney', 'tw-s-' || substr(md5(random()::text), 1, 8), 'business', 'Australia/Sydney') returning id into v_t;
  insert into public.tenants (name, slug, plan, timezone) values ('TW Perth', 'tw-p-' || substr(md5(random()::text), 1, 8), 'business', 'Australia/Perth') returning id into v_p;
  insert into public.tenants (name, slug, plan, timezone) values ('TW Other', 'tw-o-' || substr(md5(random()::text), 1, 8), 'business', 'Australia/Sydney') returning id into v_tb;
  insert into auth.users (id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, aud, role)
  select u, 'tw-' || substr(md5(random()::text), 1, 10) || '@example.test', crypt('x', gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated', 'authenticated'
    from unnest(array[v_wrk, v_mgr, v_wrkp, v_mgrb]) u;
  insert into public.profiles (id, tenant_id, full_name) values
    (v_wrk, v_t, 'TW Worker'), (v_mgr, v_t, 'TW Manager'), (v_wrkp, v_p, 'TW Perth Worker'), (v_mgrb, v_tb, 'TW Other Manager')
  on conflict (id) do update set tenant_id = excluded.tenant_id;
  insert into public.user_roles (user_id, role) values (v_wrk, 'employee'), (v_mgr, 'manager'), (v_wrkp, 'employee'), (v_mgrb, 'manager')
  on conflict do nothing;
  insert into public.employees (tenant_id, full_name, hire_date, user_id) values (v_t, 'TW Worker', current_date - 400, v_wrk) returning id into v_emp;
  insert into public.employees (tenant_id, full_name, hire_date, user_id) values (v_p, 'TW Perth Worker', current_date - 400, v_wrkp) returning id into v_empp;
  insert into public.clients (tenant_id, name, segment, status) values (v_t, 'TW Client', 'ndis', 'active') returning id into v_client;
  insert into public.clients (tenant_id, name, segment, status) values (v_p, 'TW Perth Client', 'ndis', 'active') returning id into v_clientp;

  -- Week of Monday 6 July 2026 (Sydney, AEST).
  insert into public.client_attendance (tenant_id, client_id, employee_id, check_in, check_out, worked_hours)
  values (v_t, v_client, v_emp, '2026-07-06 07:00+10', '2026-07-06 11:00+10', 4) returning id into v_mon;   -- Sun 21:00 UTC
  insert into public.client_attendance (tenant_id, client_id, employee_id, check_in, check_out, worked_hours)
  values (v_t, v_client, v_emp, '2026-07-08 10:00+10', '2026-07-08 13:00+10', 3) returning id into v_wed;
  insert into public.client_attendance (tenant_id, client_id, employee_id, check_in, check_out, worked_hours)
  values (v_t, v_client, v_emp, '2026-07-12 23:00+10', '2026-07-13 01:00+10', 2) returning id into v_sun;   -- Sun 13:00 UTC
  insert into public.client_attendance (tenant_id, client_id, employee_id, check_in, check_out, worked_hours)
  values (v_t, v_client, v_emp, '2026-07-13 07:00+10', '2026-07-13 12:00+10', 5) returning id into v_next;  -- Sun 21:00 UTC
  -- Monday 20 July 09:00 local is Sunday 19 July 23:00 UTC: the local week of 20 July, the UTC week of 13 July.
  insert into public.client_attendance (tenant_id, client_id, employee_id, check_in, check_out, worked_hours)
  values (v_t, v_client, v_emp, '2026-07-20 09:00+10', '2026-07-20 10:00+10', 1) returning id into v_late;
  -- Perth (AWST, UTC+8): Monday 6 July 07:00 is Sunday 23:00 UTC.
  insert into public.client_attendance (tenant_id, client_id, employee_id, check_in, check_out, worked_hours)
  values (v_p, v_clientp, v_empp, '2026-07-06 07:00+08', '2026-07-06 10:00+08', 3) returning id into v_perth;

  -- W1: the worker submits the week of 6 July
  perform set_config('request.jwt.claims', json_build_object('sub', v_wrk, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  v_j := public.submit_timesheet('2026-07-06');
  perform set_config('role', 'postgres', true); perform set_config('request.jwt.claims', '', true);
  v_ts := (v_j ->> 'id')::uuid;
  if (v_j ->> 'total_hours')::numeric is distinct from 9 or (v_j ->> 'line_count')::int is distinct from 3 then
    fails := fails || coalesce('[W1 week of 6 Jul counted ' || coalesce(v_j::text, 'null') || ', expected 9 h in 3 records] ', '[W1 failure (message had a NULL part)]');
  end if;
  select counted_from, counted_to into v_from, v_to from public.worker_timesheets where id = v_ts;
  if v_from is distinct from '2026-07-06 00:00+10'::timestamptz or v_to is distinct from '2026-07-13 00:00+10'::timestamptz then
    fails := fails || coalesce('[W6a counted ' || coalesce(v_from::text, 'null') || ' to ' || coalesce(v_to::text, 'null')
      || ', expected 6 Jul 00:00 to 13 Jul 00:00 Sydney] ', '[W6a failure (message had a NULL part)]');
  end if;

  -- W5: a worker cannot approve, another organisation's manager cannot
  perform set_config('request.jwt.claims', json_build_object('sub', v_wrk, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  begin
    perform public.review_timesheet(v_ts, true, null);
    fails := fails || coalesce('[W5a a worker approved a timesheet] ', '[W5a failure (message had a NULL part)]');
  exception when others then
    if sqlerrm is distinct from 'not_authorised' then fails := fails || coalesce('[W5a unexpected: ' || sqlerrm || '] ', '[W5a failure (message had a NULL part)]'); end if;
  end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgrb, 'role', 'authenticated')::text, true);
  begin
    perform public.review_timesheet(v_ts, true, null);
    fails := fails || coalesce('[W5b another organisation approved a timesheet] ', '[W5b failure (message had a NULL part)]');
  exception when others then
    if sqlerrm is distinct from 'not_authorised' then fails := fails || coalesce('[W5b unexpected: ' || sqlerrm || '] ', '[W5b failure (message had a NULL part)]'); end if;
  end;
  perform set_config('role', 'postgres', true); perform set_config('request.jwt.claims', '', true);

  -- W2: the manager approves; exactly the three rows of the week are locked
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  v_j := public.review_timesheet(v_ts, true, null);
  perform set_config('role', 'postgres', true); perform set_config('request.jwt.claims', '', true);
  if (v_j ->> 'attendance_locked')::int is distinct from 3 then
    fails := fails || coalesce('[W2 locked ' || coalesce(v_j::text, 'null') || ', expected 3] ', '[W2 failure (message had a NULL part)]');
  end if;
  select string_agg(case id when v_mon then 'mon' when v_wed then 'wed' when v_sun then 'sun' when v_next then 'next' when v_late then 'late' end, ',' order by check_in)
    into v_s from public.client_attendance where employee_id = v_emp and is_locked;
  if v_s is distinct from 'mon,wed,sun' then
    fails := fails || coalesce('[W2b locked rows ' || coalesce(v_s, 'none') || ', expected mon,wed,sun] ', '[W2b failure (message had a NULL part)]');
  end if;

  -- W3: the next week's timesheet has the next Monday's shift
  perform set_config('request.jwt.claims', json_build_object('sub', v_wrk, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  v_j := public.submit_timesheet('2026-07-13');
  perform set_config('role', 'postgres', true); perform set_config('request.jwt.claims', '', true);
  v_ts2 := (v_j ->> 'id')::uuid;
  if (v_j ->> 'total_hours')::numeric is distinct from 5 or (v_j ->> 'line_count')::int is distinct from 1 then
    fails := fails || coalesce('[W3 week of 13 Jul counted ' || coalesce(v_j::text, 'null') || ', expected 5 h in 1 record] ', '[W3 failure (message had a NULL part)]');
  end if;

  -- W6c: a timesheet with no recorded span (as every one submitted before the change) is locked by its UTC week:
  -- 13 Jul 00:00 UTC to 20 Jul 00:00 UTC holds the 20 July 09:00 local shift and not the 13 July 07:00 one
  update public.worker_timesheets set counted_from = null, counted_to = null where id = v_ts2;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  v_j := public.review_timesheet(v_ts2, true, null);
  perform set_config('role', 'postgres', true); perform set_config('request.jwt.claims', '', true);
  select string_agg(case id when v_mon then 'mon' when v_wed then 'wed' when v_sun then 'sun' when v_next then 'next' when v_late then 'late' end, ',' order by check_in)
    into v_s from public.client_attendance where employee_id = v_emp and is_locked;
  if (v_j ->> 'attendance_locked')::int is distinct from 1 or v_s is distinct from 'mon,wed,sun,late' then
    fails := fails || coalesce('[W6c a timesheet with no recorded span locked ' || coalesce(v_j::text, 'null') || ' / ' || coalesce(v_s, 'none')
      || ', expected 1 and mon,wed,sun,late] ', '[W6c failure (message had a NULL part)]');
  end if;

  -- W4: Perth's own midnight
  perform set_config('request.jwt.claims', json_build_object('sub', v_wrkp, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  v_j := public.submit_timesheet('2026-07-06');
  perform set_config('role', 'postgres', true); perform set_config('request.jwt.claims', '', true);
  if (v_j ->> 'total_hours')::numeric is distinct from 3 or (v_j ->> 'line_count')::int is distinct from 1 then
    fails := fails || coalesce('[W4 Perth week of 6 Jul counted ' || coalesce(v_j::text, 'null') || ', expected 3 h in 1 record] ', '[W4 failure (message had a NULL part)]');
  end if;
  v_tsp := (v_j ->> 'id')::uuid;
  select counted_from into v_from from public.worker_timesheets where id = v_tsp;
  if v_from is distinct from '2026-07-06 00:00+08'::timestamptz then
    fails := fails || coalesce('[W6b Perth counted from ' || coalesce(v_from::text, 'null') || ', expected 6 Jul 00:00 Perth] ', '[W6b failure (message had a NULL part)]');
  end if;

  -- W7: the week of 27 Jul was submitted and approved before the change (no recorded span: its UTC week, to
  -- Mon 3 Aug 10:00 Sydney). The week of 3 Aug starts there: the Mon 3 Aug 07:00 shift stays in the old week.
  insert into public.worker_timesheets (tenant_id, employee_id, week_start, status, total_hours, line_count, submitted_at)
  values (v_t, v_emp, '2026-07-27', 'approved', 2, 1, now());
  insert into public.client_attendance (tenant_id, client_id, employee_id, check_in, check_out, worked_hours)
  values (v_t, v_client, v_emp, '2026-08-03 07:00+10', '2026-08-03 09:00+10', 2) returning id into v_sw1;   -- Sun 21:00 UTC
  insert into public.client_attendance (tenant_id, client_id, employee_id, check_in, check_out, worked_hours)
  values (v_t, v_client, v_emp, '2026-08-03 11:00+10', '2026-08-03 14:00+10', 3) returning id into v_sw2;
  perform set_config('request.jwt.claims', json_build_object('sub', v_wrk, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  v_j := public.submit_timesheet('2026-08-03');
  perform set_config('role', 'postgres', true); perform set_config('request.jwt.claims', '', true);
  select counted_from into v_from from public.worker_timesheets where id = (v_j ->> 'id')::uuid;
  if (v_j ->> 'total_hours')::numeric is distinct from 3 or (v_j ->> 'line_count')::int is distinct from 1
     or v_from is distinct from '2026-08-03 00:00+00'::timestamptz then
    fails := fails || coalesce('[W7 week of 3 Aug after a UTC week counted ' || coalesce(v_j::text, 'null') || ' from ' || coalesce(v_from::text, 'null')
      || ', expected 3 h in 1 record from 3 Aug 00:00 UTC] ', '[W7 failure (message had a NULL part)]');
  end if;

  -- W8: the week of 17 Aug was submitted before the change (its UTC week starts Mon 17 Aug 10:00 Sydney). The
  -- week of 10 Aug, submitted now, ends there: it has the Mon 17 Aug 08:00 shift, and its own Monday 07:00 one.
  insert into public.worker_timesheets (tenant_id, employee_id, week_start, status, total_hours, line_count, submitted_at)
  values (v_t, v_emp, '2026-08-17', 'submitted', 0, 0, now());
  insert into public.client_attendance (tenant_id, client_id, employee_id, check_in, check_out, worked_hours)
  values (v_t, v_client, v_emp, '2026-08-10 07:00+10', '2026-08-10 08:00+10', 1) returning id into v_ops;   -- Sun 21:00 UTC
  insert into public.client_attendance (tenant_id, client_id, employee_id, check_in, check_out, worked_hours)
  values (v_t, v_client, v_emp, '2026-08-17 08:00+10', '2026-08-17 12:00+10', 4) returning id into v_ch;    -- Sun 22:00 UTC
  perform set_config('request.jwt.claims', json_build_object('sub', v_wrk, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  v_j := public.submit_timesheet('2026-08-10');
  perform set_config('role', 'postgres', true); perform set_config('request.jwt.claims', '', true);
  v_ts10 := (v_j ->> 'id')::uuid;
  select counted_from, counted_to into v_from, v_to from public.worker_timesheets where id = v_ts10;
  if (v_j ->> 'total_hours')::numeric is distinct from 5 or (v_j ->> 'line_count')::int is distinct from 2
     or v_from is distinct from '2026-08-10 00:00+10'::timestamptz or v_to is distinct from '2026-08-17 00:00+00'::timestamptz then
    fails := fails || coalesce('[W8 week of 10 Aug before a UTC week counted ' || coalesce(v_j::text, 'null') || ' over ' || coalesce(v_from::text, 'null')
      || ' to ' || coalesce(v_to::text, 'null') || ', expected 5 h in 2 records, 10 Aug 00:00 Sydney to 17 Aug 00:00 UTC] ', '[W8 failure (message had a NULL part)]');
  end if;

  -- W9: rule TS-01 auto-approves the Perth week (attendance matches the roster) and locks its Monday 07:00 shift
  insert into public.ops_policy_rules (tenant_id, rule_id, enabled, params) values (v_p, 'TS-01', true, '{"tolerance_minutes": 15}'::jsonb)
  on conflict (tenant_id, rule_id) do update set enabled = true, params = excluded.params;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_p, v_clientp, v_empp, '2026-07-06', '07:00', '10:00', 'completed');
  perform public.run_timesheet_automation();
  select status into v_s from public.worker_timesheets where id = v_tsp;
  select count(*) into v_n from public.client_attendance where id = v_perth and is_locked;
  if v_s is distinct from 'approved' or v_n is distinct from 1 then
    fails := fails || coalesce('[W9 auto-approval left the Perth week ' || coalesce(v_s, 'null') || ' with ' || v_n
      || ' of its Monday 07:00 shift locked, expected approved and 1] ', '[W9 failure (message had a NULL part)]');
  end if;

  -- W10: approving the week of 10 Aug from the Ops Inbox locks both its rows (the Monday 07:00 one is before its
  -- UTC week)
  insert into public.ops_exceptions (tenant_id, type, severity, cause, source_table, source_id)
  values (v_t, 'timesheet_delta', 'money', 'P14 test', 'worker_timesheets', v_ts10::text) returning id into v_ex;
  perform set_config('app.ops_resolution', 'single', true);
  update public.ops_exceptions set status = 'resolved', resolution_action = 'approve', resolved_by = v_mgr, resolved_at = now()
   where id = v_ex;
  perform set_config('app.ops_resolution', '', true);
  select status into v_s from public.worker_timesheets where id = v_ts10;
  select count(*) into v_n from public.client_attendance where id in (v_ops, v_ch) and is_locked;
  if v_s is distinct from 'approved' or v_n is distinct from 2 then
    fails := fails || coalesce('[W10 Ops Inbox approval left the week of 10 Aug ' || coalesce(v_s, 'null') || ' with ' || v_n
      || ' of its 2 rows locked, expected approved and 2] ', '[W10 failure (message had a NULL part)]');
  end if;

  -- W5c: anon can call neither
  select count(*) into v_n from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname in ('submit_timesheet', 'review_timesheet') and has_function_privilege('anon', p.oid, 'execute');
  if v_n is distinct from 0 then fails := fails || coalesce('[W5c anon can execute ' || v_n || ' timesheet function(s)] ', '[W5c failure (message had a NULL part)]'); end if;

  if fails is distinct from '' then
    raise exception 'timesheet weeks regression failed: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'timesheet weeks regression: all checks passed';
end $$;

rollback;

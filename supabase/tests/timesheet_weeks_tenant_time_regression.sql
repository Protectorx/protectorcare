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
--   W6 each timesheet records the timezone it was counted in (week_tz); one with none (submitted before the
--      change, when weeks were counted in UTC) is locked by its UTC week on approval, so approval locks the rows
--      it was counted over

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_p uuid; v_tb uuid;
  v_wrk uuid := gen_random_uuid(); v_mgr uuid := gen_random_uuid(); v_wrkp uuid := gen_random_uuid(); v_mgrb uuid := gen_random_uuid();
  v_emp uuid; v_empp uuid; v_client uuid; v_clientp uuid;
  v_mon uuid; v_wed uuid; v_sun uuid; v_next uuid; v_late uuid; v_perth uuid;
  v_j jsonb; v_ts uuid; v_ts2 uuid; v_n int; v_s text;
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
  select week_tz into v_s from public.worker_timesheets where id = v_ts;
  if v_s is distinct from 'Australia/Sydney' then
    fails := fails || coalesce('[W6a week_tz ' || coalesce(v_s, 'null') || ', expected Australia/Sydney] ', '[W6a failure (message had a NULL part)]');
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

  -- W6c: a timesheet with no week_tz (as every one submitted before the change) is locked by its UTC week:
  -- 13 Jul 00:00 UTC to 20 Jul 00:00 UTC holds the 20 July 09:00 local shift and not the 13 July 07:00 one
  update public.worker_timesheets set week_tz = null where id = v_ts2;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  v_j := public.review_timesheet(v_ts2, true, null);
  perform set_config('role', 'postgres', true); perform set_config('request.jwt.claims', '', true);
  select string_agg(case id when v_mon then 'mon' when v_wed then 'wed' when v_sun then 'sun' when v_next then 'next' when v_late then 'late' end, ',' order by check_in)
    into v_s from public.client_attendance where employee_id = v_emp and is_locked;
  if (v_j ->> 'attendance_locked')::int is distinct from 1 or v_s is distinct from 'mon,wed,sun,late' then
    fails := fails || coalesce('[W6c a timesheet with no week_tz locked ' || coalesce(v_j::text, 'null') || ' / ' || coalesce(v_s, 'none')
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
  select week_tz into v_s from public.worker_timesheets where id = (v_j ->> 'id')::uuid;
  if v_s is distinct from 'Australia/Perth' then
    fails := fails || coalesce('[W6b Perth week_tz ' || coalesce(v_s, 'null') || ', expected Australia/Perth] ', '[W6b failure (message had a NULL part)]');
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

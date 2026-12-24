-- Q08: a phone-app (PIN) worker submits their weekly timesheet (20261224102400_worker_mobile_submit_timesheet).
-- Runs in CI against a database built from migrations; everything is rolled back.
--
-- Pins (an organisation in Sydney; workers with no login, only a PIN session, unless said):
--   M1 worker_mobile_submit_timesheet counts the week as submit_timesheet does (local midnight to local midnight,
--      the span recorded), and writes the audit row (source: mobile, no login)
--   M2 the week then reaches the manager's approval, which locks its rows
--   M3 an approved week cannot be submitted again
--   M4 refused, writing nothing: a bad, revoked or expired session, an inactive worker, a subcontractor's worker,
--      a week not starting on a Monday, the week in progress, a future week
--   M5 a week with a manual entry still waiting for a manager is refused; once reviewed, it submits; a pending
--      entry in another week does not block it
--   M6 a returned (rejected) week can be submitted again, and so can a submitted one (recounted)
--   M7 a session submits only its own worker's week
--   M8 submit_timesheet (the web path, now sharing the body) still counts the same and writes the same audit row
--   M9 grants: the internal body is closed to anon and authenticated; the phone function is open to anon (the
--      session token is the credential, as for every worker_mobile_* function); submit_timesheet stays login-only
--   M10 a week with an attendance still open (clocked in) is refused
--   M11 a week with nothing in it is refused
--   M12 a worker with a login who submits from the phone: the audit row names that login
--   M13 no manual entry for a week already submitted or approved; once returned, entries are accepted again
--   M14 the week view says whether the worker is a subcontractor's

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_c uuid; v_e uuid; v_emp uuid; v_emp2 uuid; v_emp3 uuid; v_semp uuid; v_lemp uuid; v_wemp uuid;
  v_mgr uuid := gen_random_uuid(); v_wrk uuid := gen_random_uuid(); v_lusr uuid := gen_random_uuid();
  v_tok text; v_tok2 text; v_tok3 text; v_stok text; v_ltok text;
  v_mon date := date_trunc('week', (now() at time zone 'Australia/Sydney')::date)::date;
  v_rw date; v_j jsonb; v_ts uuid; v_n int; v_s text; v_from timestamptz; v_to timestamptz; v_m uuid; v_a1 uuid; v_a2 uuid; v_a3 uuid;
  fails text := '';
begin
  v_rw := v_mon - 7;   -- last week: over, and within the manual-entry window
  insert into public.tenants (name, slug, plan, timezone) values ('MS Sydney', 'ms-' || substr(md5(random()::text), 1, 8), 'business', 'Australia/Sydney') returning id into v_t;
  -- a subcontractor's worker needs a subcontractor of the platform organisation: this one, for the test
  update public.tenants set is_platform = false where is_platform and id <> v_t;
  update public.tenants set is_platform = true where id = v_t;
  insert into public.business_entities (tenant_id, entity_type, legal_name) values (v_t, 'provider', 'MS Sub Pty Ltd') returning id into v_e;
  insert into public.clients (tenant_id, name, segment, status) values (v_t, 'MS Client', 'ndis', 'active') returning id into v_c;
  insert into auth.users (id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, aud, role)
  select u, 'ms-' || substr(md5(random()::text), 1, 10) || '@example.test', crypt('x', gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated', 'authenticated'
    from unnest(array[v_mgr, v_wrk, v_lusr]) u;
  insert into public.profiles (id, tenant_id, full_name) values (v_mgr, v_t, 'MS Manager'), (v_wrk, v_t, 'MS Web Worker'), (v_lusr, v_t, 'MS Login Worker')
  on conflict (id) do update set tenant_id = excluded.tenant_id;
  insert into public.user_roles (user_id, role) values (v_mgr, 'manager'), (v_wrk, 'employee'), (v_lusr, 'employee') on conflict do nothing;
  insert into public.employees (tenant_id, full_name, is_active, hire_date) values (v_t, 'MS Phone Worker', true, current_date - 400) returning id into v_emp;
  insert into public.employees (tenant_id, full_name, is_active, hire_date) values (v_t, 'MS Second Worker', true, current_date - 400) returning id into v_emp2;
  insert into public.employees (tenant_id, full_name, is_active, hire_date) values (v_t, 'MS Third Worker', true, current_date - 400) returning id into v_emp3;
  insert into public.employees (tenant_id, full_name, is_active, hire_date, subcontractor_entity_id) values (v_t, 'MS Space Worker', true, current_date - 400, v_e) returning id into v_semp;
  insert into public.employees (tenant_id, full_name, is_active, hire_date, user_id) values (v_t, 'MS Login Worker', true, current_date - 400, v_lusr) returning id into v_lemp;
  insert into public.employees (tenant_id, full_name, is_active, hire_date, user_id) values (v_t, 'MS Web Worker', true, current_date - 400, v_wrk) returning id into v_wemp;
  select session_token into v_tok from public.worker_mobile_issue_session(v_emp, '{}'::jsonb);
  select session_token into v_tok2 from public.worker_mobile_issue_session(v_emp2, '{}'::jsonb);
  select session_token into v_tok3 from public.worker_mobile_issue_session(v_emp3, '{}'::jsonb);
  select session_token into v_stok from public.worker_mobile_issue_session(v_semp, '{}'::jsonb);
  select session_token into v_ltok from public.worker_mobile_issue_session(v_lemp, '{}'::jsonb);

  -- The week of Mon 6 Jul 2026 (AEST): Monday 07:00 (Sunday 21:00 UTC) is in it, the next Monday 07:00 is not.
  insert into public.client_attendance (tenant_id, client_id, employee_id, check_in, check_out, worked_hours)
  values (v_t, v_c, v_emp, '2026-07-06 07:00+10', '2026-07-06 11:00+10', 4) returning id into v_a1;
  insert into public.client_attendance (tenant_id, client_id, employee_id, check_in, check_out, worked_hours)
  values (v_t, v_c, v_emp, '2026-07-10 09:00+10', '2026-07-10 12:30+10', 3.5) returning id into v_a2;
  insert into public.client_attendance (tenant_id, client_id, employee_id, check_in, check_out, worked_hours)
  values (v_t, v_c, v_emp, '2026-07-13 07:00+10', '2026-07-13 09:00+10', 2) returning id into v_a3;

  -- M1: the phone submits the week
  v_j := public.worker_mobile_submit_timesheet(v_tok, '2026-07-06');
  v_ts := (v_j ->> 'id')::uuid;
  select counted_from, counted_to into v_from, v_to from public.worker_timesheets where id = v_ts and employee_id = v_emp and status = 'submitted';
  if (v_j ->> 'total_hours')::numeric is distinct from 7.5 or (v_j ->> 'line_count')::int is distinct from 2
     or v_from is distinct from '2026-07-06 00:00+10'::timestamptz or v_to is distinct from '2026-07-13 00:00+10'::timestamptz then
    fails := fails || coalesce('[M1 phone submit ' || coalesce(v_j::text, 'null') || ' over ' || coalesce(v_from::text, 'null') || ' to ' || coalesce(v_to::text, 'null')
      || ', expected 7.5 h in 2 records, 6 Jul 00:00 to 13 Jul 00:00 Sydney] ', '[M1 failure (message had a NULL part)]');
  end if;
  select count(*) into v_n from public.audit_logs
   where entity_id = v_ts and action = 'timesheet_submitted' and new_data ->> 'source' = 'mobile' and user_id is null
     and (new_data ->> 'total_hours')::numeric = 7.5;
  if v_n is distinct from 1 then fails := fails || coalesce('[M1b audit rows ' || v_n || ', expected 1 from the phone] ', '[M1b failure (message had a NULL part)]'); end if;

  -- M2: the manager approves it; its two rows lock, the next week's does not
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  v_j := public.review_timesheet(v_ts, true, null);
  perform set_config('role', 'postgres', true); perform set_config('request.jwt.claims', '', true);
  select count(*) filter (where id in (v_a1, v_a2) and is_locked) + 10 * count(*) filter (where id = v_a3 and is_locked) into v_n
    from public.client_attendance where employee_id = v_emp;
  if (v_j ->> 'attendance_locked')::int is distinct from 2 or v_n is distinct from 2 then
    fails := fails || coalesce('[M2 approval locked ' || coalesce(v_j::text, 'null') || ' / ' || v_n || ', expected 2 rows of the week] ', '[M2 failure (message had a NULL part)]');
  end if;

  -- M3: an approved week cannot be submitted again
  begin
    perform public.worker_mobile_submit_timesheet(v_tok, '2026-07-06');
    fails := fails || coalesce('[M3 an approved week was submitted again] ', '[M3 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm is distinct from 'already_approved' then fails := fails || coalesce('[M3 unexpected: ' || sqlerrm || '] ', '[M3 failure (message had a NULL part)]'); end if;
  end;

  -- M4: refusals, none of which writes a timesheet or an audit row
  insert into public.client_attendance (tenant_id, client_id, employee_id, check_in, check_out, worked_hours)
  values (v_t, v_c, v_emp3, '2026-07-07 09:00+10', '2026-07-07 10:00+10', 1),
         (v_t, v_c, v_semp, '2026-07-07 09:00+10', '2026-07-07 10:00+10', 1);
  update public.worker_mobile_sessions set expires_at = now() - interval '1 minute' where employee_id = v_emp3;
  declare
    r record;
  begin
    for r in
      select * from (values
        ('M4a bad token', 'not-a-token', date '2026-07-13', 'Invalid or expired session'),
        ('M4b a Tuesday', v_tok, date '2026-07-14', 'invalid_week'),
        ('M4c the week in progress', v_tok, v_mon, 'week_not_finished'),
        ('M4d next week', v_tok, v_mon + 7, 'week_not_finished'),
        ('M4e expired session', v_tok3, date '2026-07-06', 'Invalid or expired session'),
        ('M4f a subcontractor''s worker', v_stok, date '2026-07-06', 'not_available_in_subcontractor_space')
      ) x(label, tok, wk, expected)
    loop
      begin
        perform public.worker_mobile_submit_timesheet(r.tok, r.wk);
        fails := fails || coalesce('[' || r.label || ' was accepted] ', '[M4 failure (message had a NULL part)]');
      exception when others then
        if sqlerrm is distinct from r.expected then fails := fails || coalesce('[' || r.label || ' unexpected: ' || sqlerrm || '] ', '[M4 failure (message had a NULL part)]'); end if;
      end;
    end loop;
  end;
  update public.worker_mobile_sessions set expires_at = now() + interval '1 day' where employee_id = v_emp3;
  update public.employees set is_active = false where id = v_emp3;
  begin
    perform public.worker_mobile_submit_timesheet(v_tok3, '2026-07-06');
    fails := fails || coalesce('[M4g an inactive worker submitted] ', '[M4g failure (message had a NULL part)]');
  exception when others then
    if sqlerrm is distinct from 'Invalid or expired session' then fails := fails || coalesce('[M4g unexpected: ' || sqlerrm || '] ', '[M4g failure (message had a NULL part)]'); end if;
  end;
  update public.worker_mobile_sessions set revoked_at = now() where employee_id = v_emp2;
  begin
    perform public.worker_mobile_submit_timesheet(v_tok2, '2026-07-06');
    fails := fails || coalesce('[M4h a revoked session submitted] ', '[M4h failure (message had a NULL part)]');
  exception when others then
    if sqlerrm is distinct from 'Invalid or expired session' then fails := fails || coalesce('[M4h unexpected: ' || sqlerrm || '] ', '[M4h failure (message had a NULL part)]'); end if;
  end;
  select count(*) into v_n from public.worker_timesheets
   where employee_id in (v_emp2, v_emp3, v_semp) or (employee_id = v_emp and week_start <> '2026-07-06');
  select v_n + count(*) into v_n from public.audit_logs a join public.worker_timesheets t on t.id = a.entity_id
   where a.action = 'timesheet_submitted' and t.employee_id = v_emp and t.week_start <> '2026-07-06';
  if v_n is distinct from 0 then fails := fails || coalesce('[M4i refused submits left ' || v_n || ' timesheet or audit row(s)] ', '[M4i failure (message had a NULL part)]'); end if;

  -- M5: last week has a manual entry waiting for the manager: refused; reviewed, it submits, and a pending
  -- entry in this week does not block it
  v_m := public.worker_mobile_add_manual_timesheet(v_tok, v_rw, '05:00', '06:00', 'forgot to check in');
  begin
    perform public.worker_mobile_submit_timesheet(v_tok, v_rw);
    fails := fails || coalesce('[M5a submitted with a manual entry pending] ', '[M5a failure (message had a NULL part)]');
  exception when others then
    if sqlerrm is distinct from 'manual_entries_pending' then fails := fails || coalesce('[M5a unexpected: ' || sqlerrm || '] ', '[M5a failure (message had a NULL part)]'); end if;
  end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  perform public.review_manual_timesheet(v_m, true, v_c, 'ok');
  perform set_config('role', 'postgres', true); perform set_config('request.jwt.claims', '', true);
  perform public.worker_mobile_add_manual_timesheet(v_tok, v_mon, '05:00', '05:30', 'this week');
  v_j := public.worker_mobile_submit_timesheet(v_tok, v_rw);
  if v_j ->> 'status' is distinct from 'submitted' or (v_j ->> 'total_hours')::numeric is distinct from 1 then
    fails := fails || coalesce('[M5b after review the week submitted ' || coalesce(v_j::text, 'null') || ', expected 1 h] ', '[M5b failure (message had a NULL part)]');
  end if;

  -- M13: no manual entry for a week already submitted
  begin
    perform public.worker_mobile_add_manual_timesheet(v_tok, v_rw + 1, '05:00', '06:00', 'late');
    fails := fails || coalesce('[M13a a manual entry was added to a submitted week] ', '[M13a failure (message had a NULL part)]');
  exception when others then
    if sqlerrm is distinct from 'week_already_submitted' then fails := fails || coalesce('[M13a unexpected: ' || sqlerrm || '] ', '[M13a failure (message had a NULL part)]'); end if;
  end;
  begin
    perform public.worker_mobile_add_manual_timesheet(v_tok, date '2026-07-08', '05:00', '06:00', 'late');
    fails := fails || coalesce('[M13b a manual entry was added to an approved week] ', '[M13b failure (message had a NULL part)]');
  exception when others then
    if sqlerrm is distinct from 'week_already_submitted' then fails := fails || coalesce('[M13b unexpected: ' || sqlerrm || '] ', '[M13b failure (message had a NULL part)]'); end if;
  end;

  -- M6: the manager returns the week; a manual entry is accepted again, and once reviewed the week submits
  -- again; a submitted week can also be submitted again (recounted)
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  perform public.review_timesheet((v_j ->> 'id')::uuid, false, 'check Tuesday');
  perform set_config('role', 'postgres', true); perform set_config('request.jwt.claims', '', true);
  v_m := public.worker_mobile_add_manual_timesheet(v_tok, v_rw + 1, '05:00', '07:00', 'Tuesday');
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  perform public.review_manual_timesheet(v_m, true, v_c, 'ok');
  perform set_config('role', 'postgres', true); perform set_config('request.jwt.claims', '', true);
  v_j := public.worker_mobile_submit_timesheet(v_tok, v_rw);
  select status || '|' || coalesce(review_note, '') || '|' || (total_hours = 3) into v_s from public.worker_timesheets where id = (v_j ->> 'id')::uuid;
  if v_s is distinct from 'submitted||true' then fails := fails || coalesce('[M6a a returned week resubmitted as ' || coalesce(v_s, 'null') || ', expected submitted with 3 h] ', '[M6a failure (message had a NULL part)]'); end if;
  insert into public.client_attendance (tenant_id, client_id, employee_id, check_in, check_out, worked_hours)
  values (v_t, v_c, v_emp, (v_rw + 3 + time '09:00') at time zone 'Australia/Sydney', (v_rw + 3 + time '10:00') at time zone 'Australia/Sydney', 1);
  v_j := public.worker_mobile_submit_timesheet(v_tok, v_rw);
  if (v_j ->> 'total_hours')::numeric is distinct from 4 or (v_j ->> 'line_count')::int is distinct from 3 then
    fails := fails || coalesce('[M6b a submitted week resubmitted as ' || coalesce(v_j::text, 'null') || ', expected 4 h in 3 records] ', '[M6b failure (message had a NULL part)]');
  end if;

  -- M7: the second worker's session (re-issued) submits only their own week
  insert into public.client_attendance (tenant_id, client_id, employee_id, check_in, check_out, worked_hours)
  values (v_t, v_c, v_emp2, '2026-07-08 09:00+10', '2026-07-08 11:00+10', 2);
  select session_token into v_tok2 from public.worker_mobile_issue_session(v_emp2, '{}'::jsonb);
  v_j := public.worker_mobile_submit_timesheet(v_tok2, '2026-07-06');
  select employee_id::text || '|' || line_count || '|' || (total_hours = 2) into v_s from public.worker_timesheets where id = (v_j ->> 'id')::uuid;
  if v_s is distinct from v_emp2::text || '|1|true' then fails := fails || coalesce('[M7 the second session submitted ' || coalesce(v_s, 'null') || '] ', '[M7 failure (message had a NULL part)]'); end if;

  -- M10: a week with an attendance still open is refused
  insert into public.client_attendance (tenant_id, client_id, employee_id, check_in, check_out, worked_hours)
  values (v_t, v_c, v_emp2, '2026-07-14 09:00+10', '2026-07-14 11:00+10', 2),
         (v_t, v_c, v_emp2, '2026-07-15 09:00+10', null, null);
  begin
    perform public.worker_mobile_submit_timesheet(v_tok2, '2026-07-13');
    fails := fails || coalesce('[M10 a week with an open attendance was submitted] ', '[M10 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm is distinct from 'attendance_open' then fails := fails || coalesce('[M10 unexpected: ' || sqlerrm || '] ', '[M10 failure (message had a NULL part)]'); end if;
  end;

  -- M11: a week with nothing in it is refused
  begin
    perform public.worker_mobile_submit_timesheet(v_tok2, '2026-07-20');
    fails := fails || coalesce('[M11 an empty week was submitted] ', '[M11 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm is distinct from 'nothing_to_submit' then fails := fails || coalesce('[M11 unexpected: ' || sqlerrm || '] ', '[M11 failure (message had a NULL part)]'); end if;
  end;

  -- M12: a worker with a login submits from the phone: the audit row names that login
  insert into public.client_attendance (tenant_id, client_id, employee_id, check_in, check_out, worked_hours)
  values (v_t, v_c, v_lemp, '2026-07-07 09:00+10', '2026-07-07 10:00+10', 1);
  v_j := public.worker_mobile_submit_timesheet(v_ltok, '2026-07-06');
  select count(*) into v_n from public.audit_logs where entity_id = (v_j ->> 'id')::uuid and action = 'timesheet_submitted'
     and user_id = v_lusr and new_data ->> 'source' = 'mobile';
  if v_n is distinct from 1 then fails := fails || coalesce('[M12 audit rows naming the login ' || v_n || ', expected 1] ', '[M12 failure (message had a NULL part)]'); end if;

  -- M8: the web path still counts the same way, through the shared body, with the same audit row
  insert into public.client_attendance (tenant_id, client_id, employee_id, check_in, check_out, worked_hours)
  values (v_t, v_c, v_wemp, '2026-07-06 07:00+10', '2026-07-06 10:00+10', 3);
  perform set_config('request.jwt.claims', json_build_object('sub', v_wrk, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  v_j := public.submit_timesheet('2026-07-06');
  perform set_config('role', 'postgres', true); perform set_config('request.jwt.claims', '', true);
  select counted_from into v_from from public.worker_timesheets where id = (v_j ->> 'id')::uuid and employee_id = v_wemp;
  select count(*) into v_n from public.audit_logs where entity_id = (v_j ->> 'id')::uuid and action = 'timesheet_submitted'
     and user_id = v_wrk and not (new_data ? 'source');
  if (v_j ->> 'total_hours')::numeric is distinct from 3 or v_from is distinct from '2026-07-06 00:00+10'::timestamptz or v_n is distinct from 1 then
    fails := fails || coalesce('[M8 web submit ' || coalesce(v_j::text, 'null') || ' from ' || coalesce(v_from::text, 'null') || ', audit rows ' || v_n
      || ', expected 3 h from 6 Jul 00:00 Sydney and 1 audit row by the worker] ', '[M8 failure (message had a NULL part)]');
  end if;

  -- M14: the week view says who is a subcontractor's worker
  if (public.worker_mobile_get_timesheet_week(v_stok, '2026-07-06') ->> 'space_worker')::boolean is distinct from true
     or (public.worker_mobile_get_timesheet_week(v_tok, '2026-07-06') ->> 'space_worker')::boolean is distinct from false then
    fails := fails || coalesce('[M14 the week view does not tell a subcontractor''s worker apart] ', '[M14 failure (message had a NULL part)]');
  end if;

  -- M9: grants
  select string_agg(r || ':' || f, ',' order by r, f) into v_s
    from (values ('anon'), ('authenticated')) roles(r)
    cross join (values ('_submit_timesheet_for(uuid,uuid,date,uuid,text)'), ('worker_mobile_submit_timesheet(text,date)'), ('submit_timesheet(date)')) fns(f)
   where has_function_privilege(r, ('public.' || f)::regprocedure, 'execute');
  if v_s is distinct from 'anon:worker_mobile_submit_timesheet(text,date),authenticated:submit_timesheet(date),authenticated:worker_mobile_submit_timesheet(text,date)' then
    fails := fails || coalesce('[M9 executable: ' || coalesce(v_s, 'none') || '] ', '[M9 failure (message had a NULL part)]');
  end if;

  if fails is distinct from '' then
    raise exception 'worker mobile submit timesheet regression failed: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'worker mobile submit timesheet regression: all checks passed';
end $$;

rollback;

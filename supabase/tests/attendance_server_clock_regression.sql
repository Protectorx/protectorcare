-- SEC7 part a: own clock-in and clock-out are stamped by the server (20261224151000_attendance_server_clock).
-- Runs in CI against a database built from migrations; everything is rolled back.
--
-- Pins (a worker login writing client_attendance through the API, as the web portal does, unless said):
--   C1 a check-in gets the server's time whatever the browser sent; the browser's time is kept as device_check_in,
--      and a difference over 10 minutes raises a 'clock_time_differs' alert on the shift
--   C2 a record cannot be inserted already checked out
--   C3 the worker cannot change check_in or set worked_hours
--   C4 a check-out gets the server's time; the hours come from the two server times; the browser's time is kept
--      as device_check_out, and a difference over 10 minutes raises the alert and holds the pay (C22)
--   C5 after check-out the worker cannot change check_in, check_out (nor clear it) or worked_hours, and sending the same
--      check-out again changes nothing and does not fail
--   C6 the roster guard still caps the server's hours (held at the roster until a manager approves)
--   C7 a check-in sent late (the device's time in the window, the server's later) is kept at the server's time, with
--      the alert; a late check-out adds to that open alert
--   C8 no alert when the browser's time is within 10 minutes
--   C9 staff recording someone else's times, and server functions, write the times they give
--   C10 grants: the trigger functions are not callable by anon or authenticated; accept_device_clock_times only by
--       authenticated
--   C11 a check-in on a shift rostered to someone else is refused for permissions (42501), as before, also with a
--       check-out in it
--   C12 a worker cannot move a record to another shift or client
--   C13 a worker cannot check in without a shift
--   C14 an upsert by the worker gets no further than an update
--   C15 the server's time may not be before the window opens (no checking in now to a later shift), nor more than
--       24 hours after it closes; 20 hours after is kept
--   C16 a manager's own attendance is stamped like a worker's, and stays on its shift
--   C17 accept_device_clock_times: a manager takes the device's times on a shift (hours worked out again, alert resolved,
--       audit row); a worker cannot, nor a manager on their own shift
--   C18 one record at a time: no check-in while another of one's own records is open
--   C19 staff cannot move a record to or from their own employee record
--   C20 accept_device_clock_times never takes a device check-out later than the server's, clears an earlier overrun
--       approval so the cap applies again (and raises the over-roster alert afresh), and refuses a locked record and
--       one's own record
--   C21 approve_hours_overrun refuses one's own hours
--   C22 a record whose device time differs by more than 10 minutes is held at check-out (worked_hours 0, the server's
--       hours kept as recorded_hours); accept_device_clock_times with _use_server takes the server's times, capped at
--       the roster as usual, and resolves the alert
--   C23 approve_hours_overrun refuses a record held for its clock times (the clock decision comes first)

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_ca uuid; v_cb uuid; v_cc uuid; v_cd uuid; v_ce uuid; v_cf uuid; v_cg uuid; v_ch uuid; v_ck uuid; v_cj uuid;
  v_wrk uuid := gen_random_uuid(); v_mgr uuid := gen_random_uuid(); v_emp uuid; v_memp uuid; v_col uuid;
  v_tz text := 'Australia/Sydney'; v_now timestamptz := now();
  v_sa uuid; v_sb uuid; v_sc uuid; v_sd uuid; v_se uuid; v_sf uuid; v_sg uuid; v_sh uuid; v_sk uuid; v_sj uuid;
  v_a uuid; v_b uuid; v_c2 uuid; v_d uuid; v_e uuid; v_s uuid; v_h uuid; v_j uuid; v_k uuid;
  r record; v_n int; v_txt text; v_res jsonb; v_res2 jsonb;
  fails text := '';
begin
  insert into public.tenants (name, slug, plan, timezone) values ('SC Sydney', 'sc-' || substr(md5(random()::text), 1, 8), 'business', v_tz) returning id into v_t;
  -- one client per shift: a client has one shift at a time
  insert into public.clients (tenant_id, name, segment, status) select v_t, 'SC Client ' || x, 'ndis', 'active' from unnest(array['A','B','C','D','E','F','G','H','K','J']) x;
  select id into v_ca from public.clients where tenant_id = v_t and name = 'SC Client A';
  select id into v_cb from public.clients where tenant_id = v_t and name = 'SC Client B';
  select id into v_cc from public.clients where tenant_id = v_t and name = 'SC Client C';
  select id into v_cd from public.clients where tenant_id = v_t and name = 'SC Client D';
  select id into v_ce from public.clients where tenant_id = v_t and name = 'SC Client E';
  select id into v_cf from public.clients where tenant_id = v_t and name = 'SC Client F';
  select id into v_cg from public.clients where tenant_id = v_t and name = 'SC Client G';
  select id into v_ch from public.clients where tenant_id = v_t and name = 'SC Client H';
  select id into v_ck from public.clients where tenant_id = v_t and name = 'SC Client K';
  select id into v_cj from public.clients where tenant_id = v_t and name = 'SC Client J';
  insert into auth.users (id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, aud, role)
  select u, 'sc-' || substr(md5(random()::text), 1, 10) || '@example.test', crypt('x', gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated', 'authenticated'
    from unnest(array[v_wrk, v_mgr]) u;
  insert into public.profiles (id, tenant_id, full_name) values (v_wrk, v_t, 'SC Worker'), (v_mgr, v_t, 'SC Manager')
  on conflict (id) do update set tenant_id = excluded.tenant_id;
  insert into public.user_roles (user_id, role) values (v_wrk, 'employee'), (v_mgr, 'manager') on conflict do nothing;
  insert into public.employees (tenant_id, full_name, is_active, hire_date, user_id) values (v_t, 'SC Worker', true, current_date - 400, v_wrk) returning id into v_emp;
  -- the manager also works shifts (C16), so the staff rule is about whose record it is
  insert into public.employees (tenant_id, full_name, is_active, hire_date, user_id) values (v_t, 'SC Manager', true, current_date - 400, v_mgr) returning id into v_memp;
  insert into public.employees (tenant_id, full_name, is_active, hire_date) values (v_t, 'SC Colleague', true, current_date - 400) returning id into v_col;

  -- The worker's shifts, end to end around the current time in Sydney (a worker has one shift at a time; the check-in
  -- window is 2 h either side):
  --   A [now, +2h]  C [-2h, now]  B [-4h, -3h] (1 h roster)  K [-6h, -5h] (the colleague's, C11)
  --   D [-10h, -9h] (late delivery)  E [-12h, -11h] (a manager's entry)  J [-24h, -23h] (20 h late)
  --   F [+5h, +6h] (later)  G [-30h, -29h] (too late)
  -- and the manager's own H [-1h, +1h].
  create temp table sc_sh (k text, emp uuid, cl uuid, a interval, b interval) on commit drop;
  insert into sc_sh values ('A', v_emp, v_ca, '0', '2 hours'), ('C', v_emp, v_cc, '-2 hours', '0'), ('B', v_emp, v_cb, '-4 hours', '-3 hours'),
    ('K', v_emp, v_ck, '-6 hours', '-5 hours'), ('D', v_emp, v_cd, '-10 hours', '-9 hours'), ('E', v_emp, v_ce, '-12 hours', '-11 hours'),
    ('J', v_emp, v_cj, '-24 hours', '-23 hours'),
    ('F', v_emp, v_cf, '5 hours', '6 hours'), ('G', v_emp, v_cg, '-30 hours', '-29 hours'), ('H', v_memp, v_ch, '-1 hour', '1 hour');
  for r in select * from sc_sh loop
    insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
    values (v_t, r.cl, r.emp, ((v_now + r.a) at time zone v_tz)::date, ((v_now + r.a) at time zone v_tz)::time, ((v_now + r.b) at time zone v_tz)::time, 'scheduled')
    returning id into v_s;
    case r.k when 'A' then v_sa := v_s; when 'B' then v_sb := v_s; when 'C' then v_sc := v_s; when 'D' then v_sd := v_s; when 'E' then v_se := v_s;
             when 'F' then v_sf := v_s; when 'G' then v_sg := v_s; when 'H' then v_sh := v_s; when 'K' then v_sk := v_s; when 'J' then v_sj := v_s; end case;
  end loop;
  update public.client_shifts set employee_id = v_col where id = v_sk;

  -- As the worker, through the API
  perform set_config('request.jwt.claims', json_build_object('sub', v_wrk, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);

  -- C1: a check-in on shift A claiming 90 minutes ago (still in A's window)
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, worked_hours)
  values (v_t, v_ca, v_emp, v_sa, v_now - interval '90 minutes', 9) returning id into v_a;
  -- C2: a record already checked out
  begin
    insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours)
    values (v_t, v_cc, v_emp, v_sc, v_now - interval '1 hour', v_now, 1);
    fails := fails || coalesce('[C2 a checked-out record was inserted] ', '[C2 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm is distinct from 'check_out_separately' then fails := fails || coalesce('[C2 unexpected: ' || sqlerrm || '] ', '[C2 failure (message had a NULL part)]'); end if;
  end;
  -- C3: check_in and worked_hours stay the server's
  update public.client_attendance set check_in = v_now - interval '5 hours', worked_hours = 7 where id = v_a;
  -- C12: nor can the record move to another shift or client
  update public.client_attendance set shift_id = v_sc, client_id = v_cc where id = v_a;
  update public.client_attendance set shift_id = null where id = v_a;
  -- check out of A (now: 0 h), so nothing is open
  update public.client_attendance set check_out = v_now where id = v_a;
  -- C8: shift C checked in with the right time: no alert yet
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in)
  values (v_t, v_cc, v_emp, v_sc, v_now - interval '2 minutes') returning id into v_c2;
  -- C18: one record at a time
  begin
    insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in) values (v_t, v_ca, v_emp, v_sa, v_now);
    fails := fails || coalesce('[C18 a second record was opened beside an open one] ', '[C18 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm is distinct from 'already_checked_in' then fails := fails || coalesce('[C18 unexpected: ' || sqlerrm || '] ', '[C18 failure (message had a NULL part)]'); end if;
  end;
  -- C13: no record without a shift
  begin
    insert into public.client_attendance (tenant_id, client_id, employee_id, check_in) values (v_t, v_ca, v_emp, v_now);
    fails := fails || coalesce('[C13 a worker checked in without a shift] ', '[C13 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm is distinct from 'shift_required' then fails := fails || coalesce('[C13 unexpected: ' || sqlerrm || '] ', '[C13 failure (message had a NULL part)]'); end if;
  end;
  -- C11: a shift rostered to someone else is refused for permissions, also with a check-out in it
  begin
    insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in) values (v_t, v_ck, v_emp, v_sk, v_now - interval '5 hours 30 minutes');
    fails := fails || coalesce('[C11 a worker checked in to a colleague''s shift] ', '[C11 failure (message had a NULL part)]');
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out)
    values (v_t, v_ck, v_emp, v_sk, v_now - interval '5 hours 30 minutes', v_now - interval '5 hours');
    fails := fails || coalesce('[C11b a closed record on a colleague''s shift was accepted] ', '[C11b failure (message had a NULL part)]');
  exception when insufficient_privilege then null;
    when others then fails := fails || coalesce('[C11b refused, but not as a colleague''s shift: ' || sqlerrm || '] ', '[C11b failure (message had a NULL part)]');
  end;
  perform set_config('role', 'postgres', true); perform set_config('request.jwt.claims', '', true);

  select check_in, device_check_in, worked_hours, shift_id, client_id into r from public.client_attendance where id = v_a;
  if r.check_in is distinct from v_now or r.device_check_in is distinct from v_now - interval '90 minutes' or r.worked_hours is distinct from 0.00 then
    fails := fails || coalesce('[C1/C3 check-in stored ' || r.check_in || ' device ' || coalesce(r.device_check_in::text, 'null') || ' hours ' || coalesce(r.worked_hours::text, 'null')
      || ', expected the server time, the device time kept and the server''s 0.00 h] ', '[C1 failure (message had a NULL part)]');
  end if;
  if r.shift_id is distinct from v_sa or r.client_id is distinct from v_ca then
    fails := fails || coalesce('[C12 the worker moved the record to ' || coalesce(r.shift_id::text, 'no shift') || ' / ' || coalesce(r.client_id::text, 'null') || '] ', '[C12 failure (message had a NULL part)]');
  end if;
  select count(*) into v_n from public.shift_alerts where shift_id = v_sa and alert_type = 'clock_time_differs' and status = 'open';
  if v_n is distinct from 1 then fails := fails || coalesce('[C1b alerts on shift A ' || v_n || ', expected 1] ', '[C1b failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.shift_alerts where shift_id = v_sc and alert_type = 'clock_time_differs';
  if v_n is distinct from 0 then fails := fails || coalesce('[C8 a 2-minute difference raised ' || v_n || ' alert(s)] ', '[C8 failure (message had a NULL part)]'); end if;

  -- C4: time passes (moved back as the owner, which the stamp does not touch, the device's time with it), then the
  -- worker checks out of C
  update public.client_attendance set check_in = v_now - interval '2 hours', device_check_in = v_now - interval '2 hours 2 minutes' where id = v_c2;
  perform set_config('request.jwt.claims', json_build_object('sub', v_wrk, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  update public.client_attendance set check_out = v_now - interval '30 minutes', worked_hours = 5 where id = v_c2;
  -- nothing is open now
  -- C15: the server's time before the window opens (a later shift), or more than 24 hours after it closes
  begin
    insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in) values (v_t, v_cf, v_emp, v_sf, v_now + interval '4 hours');
    fails := fails || coalesce('[C15a a check-in now on a later shift was accepted] ', '[C15a failure (message had a NULL part)]');
  exception when others then
    if sqlerrm is distinct from 'outside_shift_window' then fails := fails || coalesce('[C15a unexpected: ' || sqlerrm || '] ', '[C15a failure (message had a NULL part)]'); end if;
  end;
  begin
    insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in) values (v_t, v_cg, v_emp, v_sg, v_now - interval '29 hours 30 minutes');
    fails := fails || coalesce('[C15b a check-in more than 24 hours after the window was accepted] ', '[C15b failure (message had a NULL part)]');
  exception when others then
    if sqlerrm is distinct from 'outside_shift_window' then fails := fails || coalesce('[C15b unexpected: ' || sqlerrm || '] ', '[C15b failure (message had a NULL part)]'); end if;
  end;
  -- C15c: 20 hours after J's window closed is kept; its check-out sent with a device time an hour AFTER the server's
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in)
  values (v_t, v_cj, v_emp, v_sj, v_now - interval '23 hours 30 minutes') returning id into v_j;
  update public.client_attendance set check_out = v_now + interval '1 hour' where id = v_j;
  -- C7: a check-in sent late on shift D (the device's time in its window, the server's 8 hours after it closed), and
  -- its late check-out (the device's 8 h 30 ago)
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in)
  values (v_t, v_cd, v_emp, v_sd, v_now - interval '9 hours 30 minutes') returning id into v_d;
  update public.client_attendance set check_out = v_now - interval '8 hours 30 minutes', worked_hours = 1 where id = v_d;
  perform set_config('role', 'postgres', true); perform set_config('request.jwt.claims', '', true);

  select check_out, device_check_out, worked_hours, recorded_hours into r from public.client_attendance where id = v_c2;
  if r.check_out is distinct from v_now or r.device_check_out is distinct from v_now - interval '30 minutes'
     or r.worked_hours is distinct from 0 or r.recorded_hours is distinct from 2.00 then
    fails := fails || coalesce('[C4/C22 check-out stored ' || coalesce(r.check_out::text, 'null') || ' device ' || coalesce(r.device_check_out::text, 'null')
      || ' hours ' || coalesce(r.worked_hours::text, 'null') || ' recorded ' || coalesce(r.recorded_hours::text, 'null')
      || ', expected the server time, the device time kept, and 2.00 server hours held (0 worked)] ', '[C4 failure (message had a NULL part)]');
  end if;
  select count(*) into v_n from public.shift_alerts where shift_id = v_sc and alert_type = 'clock_time_differs' and status = 'open';
  if v_n is distinct from 1 then fails := fails || coalesce('[C4b alerts on shift C ' || v_n || ', expected 1 for the check-out] ', '[C4b failure (message had a NULL part)]'); end if;
  select check_in, device_check_in into r from public.client_attendance where id = v_d;
  if r.check_in is distinct from v_now or r.device_check_in is distinct from v_now - interval '9 hours 30 minutes' then
    fails := fails || coalesce('[C7 a late check-in stored ' || coalesce(r.check_in::text, 'null') || ' device ' || coalesce(r.device_check_in::text, 'null')
      || ', expected the server time and the device time kept] ', '[C7 failure (message had a NULL part)]');
  end if;
  select count(*), max(description) into v_n, v_txt from public.shift_alerts where shift_id = v_sd and alert_type = 'clock_time_differs' and status = 'open';
  if v_n is distinct from 1 or v_txt not like '%check-in%' or v_txt not like '%check-out%' then
    fails := fails || coalesce('[C7c the late check-out was not added to the open alert: ' || v_n || ' / ' || coalesce(v_txt, 'null') || '] ', '[C7c failure (message had a NULL part)]');
  end if;
  select check_in, device_check_in into r from public.client_attendance where id = v_j;
  if r.check_in is distinct from v_now or r.device_check_in is distinct from v_now - interval '23 hours 30 minutes' then
    fails := fails || coalesce('[C15c a check-in 20 hours after the window was not kept: ' || row_to_json(r)::text || '] ', '[C15c failure (message had a NULL part)]');
  end if;

  -- C5: after check-out the worker changes nothing, nor clears the check-out; the same check-out sent again does not fail
  perform set_config('request.jwt.claims', json_build_object('sub', v_wrk, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  update public.client_attendance set check_in = v_now - interval '6 hours', check_out = v_now + interval '1 hour', worked_hours = 8,
         device_check_out = null, recorded_hours = 8 where id = v_c2;
  update public.client_attendance set check_out = null where id = v_c2;
  update public.client_attendance set check_out = v_now - interval '30 minutes', worked_hours = 5 where id = v_c2;
  -- C14: an upsert of the same record gets no further than an update (its proposed row passes the check-in window)
  insert into public.client_attendance (id, tenant_id, client_id, employee_id, shift_id, check_in)
  values (v_c2, v_t, v_cc, v_emp, v_sc, v_now - interval '3 hours')
  on conflict (id) do update set check_in = excluded.check_in, worked_hours = 9, check_out = v_now + interval '2 hours';
  perform set_config('role', 'postgres', true); perform set_config('request.jwt.claims', '', true);
  select check_in, check_out, device_check_out, worked_hours, recorded_hours into r from public.client_attendance where id = v_c2;
  if r.check_in is distinct from v_now - interval '2 hours' or r.check_out is distinct from v_now or r.device_check_out is distinct from v_now - interval '30 minutes'
     or r.worked_hours is distinct from 0 or r.recorded_hours is distinct from 2.00 then
    fails := fails || coalesce('[C5/C14 the worker changed a checked-out record: ' || row_to_json(r)::text || '] ', '[C5 failure (message had a NULL part)]');
  end if;

  -- C6: shift B has a 1 h roster; a check-in 3.5 h ago (written as the owner), checked out now: 3.5 h is held at 1 h
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in)
  values (v_t, v_cb, v_emp, v_sb, v_now - interval '3.5 hours') returning id into v_b;
  perform set_config('request.jwt.claims', json_build_object('sub', v_wrk, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  update public.client_attendance set check_out = v_now where id = v_b;
  -- C17a: a worker cannot accept device times
  begin
    perform public.accept_device_clock_times(v_sd, null);
    fails := fails || coalesce('[C17a a worker accepted device times] ', '[C17a failure (message had a NULL part)]');
  exception when others then
    if sqlerrm is distinct from 'not_authorised' then fails := fails || coalesce('[C17a unexpected: ' || sqlerrm || '] ', '[C17a failure (message had a NULL part)]'); end if;
  end;
  perform set_config('role', 'postgres', true); perform set_config('request.jwt.claims', '', true);
  select worked_hours, recorded_hours into r from public.client_attendance where id = v_b;
  if r.worked_hours is distinct from 1.00 or r.recorded_hours is distinct from 3.50 then
    fails := fails || coalesce('[C6 cap: worked ' || coalesce(r.worked_hours::text, 'null') || ' recorded ' || coalesce(r.recorded_hours::text, 'null') || ', expected 1.00 and 3.50] ', '[C6 failure (message had a NULL part)]');
  end if;

  -- set-up as the owner for C20 to C22: J's record carries an earlier overrun approval; C's record is locked; the
  -- manager has a record (with a device time) on the colleague's shift K; A's record (held) reached the server an hour
  -- before its check-out
  update public.client_attendance set check_in = v_now - interval '1 hour' where id = v_a;
  update public.client_attendance set overrun_approved_at = now(), overrun_approved_by = v_mgr where id = v_j;
  -- (locked with triggers off: since 20261225014700 a held record cannot be locked, but one locked while still open,
  -- before its check-out held it, can be)
  set local session_replication_role = replica;
  update public.client_attendance set is_locked = true where id = v_c2;
  set local session_replication_role = origin;
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours, device_check_in)
  values (v_t, v_ck, v_memp, v_sk, v_now - interval '5 hours 30 minutes', v_now - interval '5 hours', 0.5, v_now - interval '6 hours') returning id into v_k;

  -- As the manager
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  -- C9a: a manager records someone else's times as given
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours)
  values (v_t, v_ce, v_emp, v_se, v_now - interval '11 hours 30 minutes', v_now - interval '11 hours', 0.5) returning id into v_e;
  -- C16: the manager's own check-in is stamped
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in)
  values (v_t, v_ch, v_memp, v_sh, v_now - interval '45 minutes') returning id into v_h;
  -- C16b: and stays on its shift
  update public.client_attendance set shift_id = null where id = v_h;
  -- C19: no moving a record to or from one's own
  begin
    update public.client_attendance set employee_id = v_memp where id = v_e;
    fails := fails || coalesce('[C19a a manager moved a worker''s record to their own] ', '[C19a failure (message had a NULL part)]');
  exception when others then
    if sqlerrm is distinct from 'attendance_owner_fixed' then fails := fails || coalesce('[C19a unexpected: ' || sqlerrm || '] ', '[C19a failure (message had a NULL part)]'); end if;
  end;
  begin
    update public.client_attendance set employee_id = v_emp where id = v_h;
    fails := fails || coalesce('[C19b a manager moved their own record to a worker] ', '[C19b failure (message had a NULL part)]');
  exception when others then
    if sqlerrm is distinct from 'attendance_owner_fixed' then fails := fails || coalesce('[C19b unexpected: ' || sqlerrm || '] ', '[C19b failure (message had a NULL part)]'); end if;
  end;
  -- C17: the manager accepts the device's times on shift D (in: 9 h 30 ago, out: 8 h 30 ago -> 1 h)
  v_res := public.accept_device_clock_times(v_sd, 'was offline');
  -- C17b: but not on their own shift
  begin
    perform public.accept_device_clock_times(v_sh, null);
    fails := fails || coalesce('[C17b a manager accepted device times on their own shift] ', '[C17b failure (message had a NULL part)]');
  exception when others then
    if sqlerrm is distinct from 'not_your_own_shift' then fails := fails || coalesce('[C17b unexpected: ' || sqlerrm || '] ', '[C17b failure (message had a NULL part)]'); end if;
  end;
  -- C20a: J: the device check-out (an hour after the server's) is not taken; the earlier overrun approval is cleared
  perform public.accept_device_clock_times(v_sj, null);
  -- C20b: a locked record (C) is refused
  begin
    perform public.accept_device_clock_times(v_sc, null);
    fails := fails || coalesce('[C20b device times accepted on a locked record] ', '[C20b failure (message had a NULL part)]');
  exception when others then
    if sqlerrm is distinct from 'attendance_locked' then fails := fails || coalesce('[C20b unexpected: ' || sqlerrm || '] ', '[C20b failure (message had a NULL part)]'); end if;
  end;
  -- C20c: the manager's own record on a colleague's shift is refused
  begin
    perform public.accept_device_clock_times(v_sk, null);
    fails := fails || coalesce('[C20c a manager accepted device times on their own record] ', '[C20c failure (message had a NULL part)]');
  exception when others then
    if sqlerrm is distinct from 'not_your_own_record' then fails := fails || coalesce('[C20c unexpected: ' || sqlerrm || '] ', '[C20c failure (message had a NULL part)]'); end if;
  end;
  -- C22: A takes the server's times (1 h, inside its 2 h roster)
  v_res2 := public.accept_device_clock_times(v_sa, null, true);
  -- C23: C's held record cannot be approved as an overrun
  begin
    perform public.approve_hours_overrun(v_sc, null, null);
    fails := fails || coalesce('[C23 a record held for its clock times was approved as an overrun] ', '[C23 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm is distinct from 'clock_times_undecided' then fails := fails || coalesce('[C23 unexpected: ' || sqlerrm || '] ', '[C23 failure (message had a NULL part)]'); end if;
  end;
  perform set_config('role', 'postgres', true); perform set_config('request.jwt.claims', '', true);
  -- C21: the manager's own hours over the roster (set up as the owner) cannot be approved by the manager
  update public.client_attendance set recorded_hours = 5 where id = v_h;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  begin
    perform public.approve_hours_overrun(v_sh, null, null);
    fails := fails || coalesce('[C21 a manager approved their own hours] ', '[C21 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm is distinct from 'not_your_own_hours' then fails := fails || coalesce('[C21 unexpected: ' || sqlerrm || '] ', '[C21 failure (message had a NULL part)]'); end if;
  end;
  perform set_config('role', 'postgres', true); perform set_config('request.jwt.claims', '', true);

  select check_in, check_out, worked_hours, device_check_in into r from public.client_attendance where id = v_e;
  if r.check_in is distinct from v_now - interval '11 hours 30 minutes' or r.check_out is distinct from v_now - interval '11 hours'
     or r.worked_hours is distinct from 0.5 or r.device_check_in is not null then
    fails := fails || coalesce('[C9a a manager''s times for someone else were changed: ' || row_to_json(r)::text || '] ', '[C9a failure (message had a NULL part)]');
  end if;
  select check_in, device_check_in, shift_id into r from public.client_attendance where id = v_h;
  if r.check_in is distinct from v_now or r.device_check_in is distinct from v_now - interval '45 minutes' or r.shift_id is distinct from v_sh then
    fails := fails || coalesce('[C16 a manager''s own check-in was not stamped, or left its shift: ' || row_to_json(r)::text || '] ', '[C16 failure (message had a NULL part)]');
  end if;
  select check_in, check_out, worked_hours into r from public.client_attendance where id = v_d;
  select count(*) into v_n from public.audit_logs where entity_id = v_d and action = 'attendance_device_times_accepted' and user_id = v_mgr;
  if (v_res ->> 'records')::int is distinct from 1 or r.check_in is distinct from v_now - interval '9 hours 30 minutes'
     or r.check_out is distinct from v_now - interval '8 hours 30 minutes' or r.worked_hours is distinct from 1.00 or v_n is distinct from 1
     or exists (select 1 from public.shift_alerts where shift_id = v_sd and alert_type = 'clock_time_differs' and status <> 'resolved') then
    fails := fails || coalesce('[C17 accepting the device times gave ' || coalesce(v_res::text, 'null') || ' / ' || row_to_json(r)::text || ' / audit ' || v_n
      || ', expected 1 record at 9 h 30 to 8 h 30 ago, 1.00 h, an audit row and the alert resolved] ', '[C17 failure (message had a NULL part)]');
  end if;
  -- C20a: J now runs from the device's check-in (23 h 30 ago) to the SERVER's check-out (now): 23.5 h, held at J's 1 h
  -- roster because the earlier overrun approval was cleared, and the over-roster alert raised afresh
  select check_in, check_out, worked_hours, recorded_hours, overrun_approved_at into r from public.client_attendance where id = v_j;
  select count(*) into v_n from public.shift_alerts where shift_id = v_sj and alert_type = 'hours_over_roster' and status = 'open';
  if r.check_in is distinct from v_now - interval '23 hours 30 minutes' or r.check_out is distinct from v_now
     or r.worked_hours is distinct from 1.00 or r.recorded_hours is distinct from 23.50 or r.overrun_approved_at is not null or v_n is distinct from 1 then
    fails := fails || coalesce('[C20a accepting J gave ' || row_to_json(r)::text || ' / over-roster alerts ' || v_n
      || ', expected device in, server out, 1.00 h held from 23.50 h, no overrun approval, 1 open alert] ', '[C20a failure (message had a NULL part)]');
  end if;

  -- C22: A on the server's times
  select check_in, check_out, worked_hours, recorded_hours into r from public.client_attendance where id = v_a;
  select count(*) into v_n from public.audit_logs where entity_id = v_a and action = 'attendance_device_times_accepted' and new_data ->> 'times' = 'server';
  if (v_res2 ->> 'records')::int is distinct from 1 or r.check_in is distinct from v_now - interval '1 hour' or r.check_out is distinct from v_now
     or r.worked_hours is distinct from 1.00 or r.recorded_hours is not null or v_n is distinct from 1
     or exists (select 1 from public.shift_alerts where shift_id = v_sa and alert_type = 'clock_time_differs' and status <> 'resolved') then
    fails := fails || coalesce('[C22 the server''s times gave ' || coalesce(v_res2::text, 'null') || ' / ' || row_to_json(r)::text || ' / audit ' || v_n
      || ', expected 1 record, the server times, 1.00 h, no hold, an audit row and the alert resolved] ', '[C22 failure (message had a NULL part)]');
  end if;

  -- C9b: a server function (running as its owner) called by the worker writes the times it gives
  create function public._sc_test_write(_t uuid, _c uuid, _e uuid, _s uuid, _ci timestamptz, _co timestamptz) returns uuid
    language sql security definer set search_path = public as
    $f$ insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours)
        values (_t, _c, _e, _s, _ci, _co, 0.5) returning id $f$;
  grant execute on function public._sc_test_write(uuid, uuid, uuid, uuid, timestamptz, timestamptz) to authenticated;
  perform set_config('request.jwt.claims', json_build_object('sub', v_wrk, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  v_s := public._sc_test_write(v_t, v_ca, v_emp, v_sa, v_now - interval '40 minutes', v_now - interval '10 minutes');
  perform set_config('role', 'postgres', true); perform set_config('request.jwt.claims', '', true);
  select check_in, check_out into r from public.client_attendance where id = v_s;
  if r.check_in is distinct from v_now - interval '40 minutes' or r.check_out is distinct from v_now - interval '10 minutes' then
    fails := fails || coalesce('[C9b a server function''s times were changed: ' || row_to_json(r)::text || '] ', '[C9b failure (message had a NULL part)]');
  end if;

  -- C10: grants
  select string_agg(r2 || ':' || f, ',' order by r2, f) into v_txt
    from (values ('anon'), ('authenticated')) roles(r2)
    cross join (values ('tg_attendance_server_clock()'), ('tg_attendance_clock_alert()'), ('accept_device_clock_times(uuid,text,boolean)')) fns(f)
   where has_function_privilege(r2, ('public.' || f)::regprocedure, 'execute');
  if v_txt is distinct from 'authenticated:accept_device_clock_times(uuid,text,boolean)' then fails := fails || coalesce('[C10 executable: ' || coalesce(v_txt, 'none') || '] ', '[C10 failure (message had a NULL part)]'); end if;

  if fails is distinct from '' then
    raise exception 'attendance server clock regression failed: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'attendance server clock regression: all checks passed';
end $$;

rollback;

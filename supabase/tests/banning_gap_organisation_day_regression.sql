-- 20261226034800_banning_gap_organisation_day (Q35): the banning order gate judges a support on its own day, and "now"
-- is the organisation's today. Runs in CI against a database built from migrations; everything is rolled back.
--
-- The clock: the session's time zone is UTC-12 and the organisation's UTC+12, exactly a day apart, so the
-- organisation's date is always current_date + 1. That is the situation in Australia every morning before 10 or 11 am,
-- when the database's current_date (UTC) is still yesterday, made to hold whatever the hour. Below, D is the
-- organisation's today and D - 1, its yesterday, equals current_date: the value the old gate took for today.
--
-- Pins:
--   K  the clock: the organisation's today is current_date + 1
--   G  _banning_order_gap: a ban checked today blocks today, later days and "no day", not yesterday or before; one
--      checked yesterday blocks yesterday; worker_compliance_gap the same, its default is no day, and "no day" is
--      today for its expiry checks too (a document that expired yesterday blocks now)
--   T  the gates: a shift recorded as delivered, an offer, a rostering (shifts and SIL house shifts) and an attendance
--      entered afterwards with its own times, on yesterday's shift, are not refused for a ban recorded today; on today's
--      shift they are; a live start or check-in is judged on today, whatever the shift's day
--   N  "now" callers: the worker app's alerts and check-in, and the capacity week, see a ban recorded today
--   P  the eight patches: each function holds the new call once and the old one nowhere; the migration's patch, run on
--      a CRLF copy of the old body, gives the same definition; run again, it changes nothing
--   S  catalogue: _employee_today is closed to anon, authenticated and PUBLIC; _banning_order_gap and
--      worker_compliance_gap stay SECURITY DEFINER with a fixed search_path, executable by service_role only

\set ON_ERROR_STOP on
begin;
set local timezone = 'Etc/GMT+12';   -- POSIX sign: UTC-12

create temp table bg_ids (k text primary key, v uuid not null) on commit drop;
create temp table bg_fail (msg text not null) on commit drop;
create temp table bg_res (probe text not null) on commit drop;
grant select on bg_ids to authenticated;

create function pg_temp.id(p_k text) returns uuid language sql stable as $$ select v from bg_ids where k = p_k $$;
-- the organisation's today
create function pg_temp.d() returns date language sql stable as $$
  select (now() at time zone public.tenant_tz(pg_temp.id('t')))::date $$;

-- Runs one statement as the owner, keeping its effects: 'rows:<n>', or 'err:<sqlstate>:<message>'.
create function pg_temp.try(p_sql text) returns text language plpgsql as $f$
declare n bigint; v_state text; v_msg text;
begin
  execute p_sql;
  get diagnostics n = row_count;
  return 'rows:' || n;
exception when others then
  get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  return 'err:' || v_state || ':' || v_msg;
end $f$;

-- Records a failure unless the result starts with the expected prefix.
create function pg_temp.expect(p_label text, p_got text, p_prefix text) returns void language plpgsql as $f$
begin
  insert into bg_res values (p_label);
  if p_got is null or left(p_got, length(p_prefix)) is distinct from p_prefix then
    insert into bg_fail values (coalesce('[' || p_label || ' expected ' || p_prefix || ', got ' || p_got || ']',
                                         '[banning_gap_organisation_day_regression.sql: expect failure (message had a NULL part)]'));
  end if;
end $f$;

-- Records a failure unless the condition holds.
create function pg_temp.check(p_label text, p_ok boolean, p_detail text default '') returns void language plpgsql as $f$
begin
  insert into bg_res values (p_label);
  if p_ok is not true then
    insert into bg_fail values (coalesce('[' || p_label || ' failed ' || p_detail || ']',
                                         '[banning_gap_organisation_day_regression.sql: check failure (message had a NULL part)]'));
  end if;
end $f$;

-- The migration's in-place patch, for one function (P).
create function pg_temp.patch(p_sig text, p_old text, p_new text) returns void language plpgsql as $f$
declare d text; n int; m int;
begin
  d := replace(pg_get_functiondef(p_sig::regprocedure), E'\r\n', E'\n');
  p_old := replace(p_old, E'\r\n', E'\n');
  p_new := replace(p_new, E'\r\n', E'\n');
  n := (length(d) - length(replace(d, p_old, ''))) / length(p_old);
  m := (length(d) - length(replace(d, p_new, ''))) / length(p_new);
  if n = 0 and m = 1 then return; end if;   -- already applied
  if n <> 1 then raise exception 'Q35: patch of % expected 1 match, found %', p_sig, n; end if;
  execute replace(d, p_old, p_new);
end $f$;

-- ---- fixtures, written as the owner with triggers off ------------------------------------------------------------
do $$
declare t uuid := gen_random_uuid(); k text;
begin
  set local session_replication_role = replica;
  insert into bg_ids values ('t', t), ('mgr', gen_random_uuid()), ('c', gen_random_uuid());
  insert into public.tenants (id, name, slug, timezone)
  values (t, 'BG Provider', 'bg-' || substr(md5(random()::text), 1, 10), 'Etc/GMT-12');   -- POSIX sign: UTC+12
  insert into auth.users (id, aud, role, email, created_at, updated_at)
  values (pg_temp.id('mgr'), 'authenticated', 'authenticated', 'mgr-' || pg_temp.id('mgr') || '@bg.test', now(), now());
  insert into public.profiles (id, tenant_id, full_name) values (pg_temp.id('mgr'), t, 'BG Manager')
  on conflict (id) do update set tenant_id = t;
  insert into public.user_roles (user_id, role) values (pg_temp.id('mgr'), 'manager');
  foreach k in array array['w_ban', 'w_yday', 'w_clean', 'w_doc'] loop
    insert into bg_ids values (k, gen_random_uuid());
  end loop;
  insert into bg_ids values ('u_ban', gen_random_uuid());
  insert into auth.users (id, aud, role, email, created_at, updated_at)
  values (pg_temp.id('u_ban'), 'authenticated', 'authenticated', 'bo-' || pg_temp.id('u_ban') || '@bg.test', now(), now());
  insert into public.profiles (id, tenant_id, full_name) values (pg_temp.id('u_ban'), t, 'Bo Bannedtoday')
  on conflict (id) do update set tenant_id = t;
  insert into public.user_roles (user_id, role) values (pg_temp.id('u_ban'), 'employee');
  insert into public.employees (id, tenant_id, full_name, is_active, schads_employment_type, user_id) values
    (pg_temp.id('w_ban'), t, 'Bo Bannedtoday', true, 'casual', pg_temp.id('u_ban'));
  insert into public.employees (id, tenant_id, full_name, is_active, schads_employment_type) values
    (pg_temp.id('w_yday'), t, 'Yan Bannedyesterday', true, 'casual'),
    (pg_temp.id('w_clean'), t, 'Cal Clean', true, 'casual'),
    (pg_temp.id('w_doc'), t, 'Dot Docexpired', true, 'casual');
  -- Dot: a document that blocks shifts expired yesterday
  insert into public.document_compliance (tenant_id, employee_id, document_type, document_name, status, expiry_date, blocks_shifts)
  values (t, pg_temp.id('w_doc'), 'police_check', 'Police check', 'valid', pg_temp.d() - 1, true);
  insert into public.clients (id, tenant_id, name, segment, status) values (pg_temp.id('c'), t, 'Pia Participant', 'ndis', 'active');
  insert into bg_ids values ('house', gen_random_uuid());
  insert into public.sil_houses (id, tenant_id, name) values (pg_temp.id('house'), t, 'BG House');
  -- shifts written before the bans: open ones for offers and rostering, and today's for the worker app
  insert into bg_ids values ('s_y', gen_random_uuid()), ('s_d', gen_random_uuid()), ('s_app', gen_random_uuid());
  insert into public.client_shifts (id, tenant_id, client_id, employee_id, shift_date, start_time, end_time, status) values
    (pg_temp.id('s_y'), t, pg_temp.id('c'), null, pg_temp.d() - 1, '13:00', '14:00', 'scheduled'),
    (pg_temp.id('s_d'), t, pg_temp.id('c'), null, pg_temp.d(), '13:00', '14:00', 'scheduled'),
    (pg_temp.id('s_app'), t, pg_temp.id('c'), pg_temp.id('w_ban'), pg_temp.d(), '20:00', '21:00', 'scheduled');
  -- Yan is checked in (since before the ban) on a shift of her own today
  insert into bg_ids values ('s_yd', gen_random_uuid()), ('att_yday', gen_random_uuid());
  insert into public.client_shifts (id, tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (pg_temp.id('s_yd'), t, pg_temp.id('c'), pg_temp.id('w_yday'), pg_temp.d(), '06:00', '07:00', 'in_progress');
  insert into public.client_attendance (id, tenant_id, client_id, employee_id, shift_id, check_in)
  values (pg_temp.id('att_yday'), t, pg_temp.id('c'), pg_temp.id('w_yday'), pg_temp.id('s_yd'), now() - interval '1 hour');
  -- Bo: a banning order found today; Yan: one found yesterday (both NDIS Act register, in force)
  insert into public.register_checks (tenant_id, subject_kind, employee_id, searched_name, checked_on, result, action_types,
                                      details, next_check_due, recorded_by, register, banning_order_in_force) values
    (t, 'worker', pg_temp.id('w_ban'), 'Bo Bannedtoday', pg_temp.d(), 'record_found', '{banning_order}',
     'Order found on the register', pg_temp.d() + 90, pg_temp.id('mgr'), 'ndis_act', true),
    (t, 'worker', pg_temp.id('w_yday'), 'Yan Bannedyesterday', pg_temp.d() - 1, 'record_found', '{banning_order}',
     'Order found on the register', pg_temp.d() + 89, pg_temp.id('mgr'), 'ndis_act', true);
  set local session_replication_role = origin;
end $$;

-- ---- K: the clock -------------------------------------------------------------------------------------------------
select pg_temp.check('K1 the organisation''s today is current_date + 1', pg_temp.d() = current_date + 1,
                     pg_temp.d()::text || ' vs ' || current_date::text);

-- ---- G: the gap ---------------------------------------------------------------------------------------------------
select pg_temp.check('G1 a ban checked today blocks today', public._banning_order_gap(pg_temp.id('w_ban'), pg_temp.d()) like 'a banning order is in force%');
select pg_temp.check('G2 and "no day" (now)', public._banning_order_gap(pg_temp.id('w_ban')) like 'a banning order is in force%');
select pg_temp.check('G3 but not yesterday, which is current_date (the Q35 case)',
                     public._banning_order_gap(pg_temp.id('w_ban'), pg_temp.d() - 1) is null,
                     coalesce(public._banning_order_gap(pg_temp.id('w_ban'), pg_temp.d() - 1), ''));
select pg_temp.check('G3b nor current_date passed as such', public._banning_order_gap(pg_temp.id('w_ban'), current_date) is null);
select pg_temp.check('G4 nor the day before', public._banning_order_gap(pg_temp.id('w_ban'), pg_temp.d() - 2) is null);
select pg_temp.check('G5 a later day is blocked', public._banning_order_gap(pg_temp.id('w_ban'), pg_temp.d() + 3) is not null);
select pg_temp.check('G6 a ban checked yesterday blocks yesterday', public._banning_order_gap(pg_temp.id('w_yday'), pg_temp.d() - 1) is not null);
select pg_temp.check('G7 and not the day before', public._banning_order_gap(pg_temp.id('w_yday'), pg_temp.d() - 2) is null);
select pg_temp.check('G8 a clean worker has none, now', public._banning_order_gap(pg_temp.id('w_clean')) is null);
select pg_temp.check('G9 worker_compliance_gap: not yesterday', public.worker_compliance_gap(pg_temp.id('w_ban'), pg_temp.d() - 1) is null);
select pg_temp.check('G10 worker_compliance_gap: its default is now', public.worker_compliance_gap(pg_temp.id('w_ban')) like 'a banning order is in force%');
select pg_temp.check('G11 worker_compliance_gap: no day is now', public.worker_compliance_gap(pg_temp.id('w_ban'), null) like 'a banning order is in force%');
select pg_temp.check('G12 worker_compliance_gap: a clean worker has none', public.worker_compliance_gap(pg_temp.id('w_clean')) is null);
select pg_temp.check('G12b worker_compliance_gap: a document that expired yesterday blocks now',
                     public.worker_compliance_gap(pg_temp.id('w_doc')) like 'a required screening/compliance document%');
select pg_temp.check('G12c and not yesterday, its last valid day', public.worker_compliance_gap(pg_temp.id('w_doc'), pg_temp.d() - 1) is null);
select pg_temp.check('G13 worker_compliance_gap''s default is no day',
                     pg_get_function_arguments('public.worker_compliance_gap(uuid,date)'::regprocedure) = '_employee uuid, _on date DEFAULT NULL::date');
select pg_temp.check('G14 _employee_today is the organisation''s date', public._employee_today(pg_temp.id('w_ban')) = pg_temp.d());
select pg_temp.check('G15 _employee_today of nobody is Sydney''s date',
                     public._employee_today(gen_random_uuid()) = (now() at time zone 'Australia/Sydney')::date);

-- ---- T: the gates -------------------------------------------------------------------------------------------------
do $$
begin
  execute 'set constraints public.client_shift_worker_no_overlap immediate';
  alter table public.client_shifts disable trigger trg_client_shifts_completion_date;
  execute 'set constraints public.client_shift_worker_no_overlap deferred';
  perform pg_temp.expect('T1 a delivered shift yesterday is not refused for a ban recorded today', pg_temp.try(format(
    'insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status) values (%L, %L, %L, %L, ''09:00'', ''10:00'', ''completed'')',
    pg_temp.id('t'), pg_temp.id('c'), pg_temp.id('w_ban'), pg_temp.d() - 1)), 'rows:1');
  perform pg_temp.expect('T2 a delivered shift today is refused', pg_temp.try(format(
    'insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status) values (%L, %L, %L, %L, ''09:00'', ''10:00'', ''completed'')',
    pg_temp.id('t'), pg_temp.id('c'), pg_temp.id('w_ban'), pg_temp.d())), 'err:23514:Cannot start this shift: a banning order is in force');
  execute 'set constraints public.client_shift_worker_no_overlap immediate';
  alter table public.client_shifts enable trigger trg_client_shifts_completion_date;
  execute 'set constraints public.client_shift_worker_no_overlap deferred';
  perform pg_temp.expect('T3 an offer of yesterday''s shift is not refused', pg_temp.try(format(
    'insert into public.shift_offers (tenant_id, shift_id, offered_to_employee_id, status, offered_at) values (%L, %L, %L, ''pending'', now())',
    pg_temp.id('t'), pg_temp.id('s_y'), pg_temp.id('w_ban'))), 'rows:1');
  perform pg_temp.expect('T4 an offer of today''s shift is refused', pg_temp.try(format(
    'insert into public.shift_offers (tenant_id, shift_id, offered_to_employee_id, status, offered_at) values (%L, %L, %L, ''pending'', now())',
    pg_temp.id('t'), pg_temp.id('s_d'), pg_temp.id('w_ban'))), 'err:23514:Cannot offer this shift: a banning order is in force');
  perform pg_temp.expect('T5 rostering on yesterday''s shift is not refused', pg_temp.try(format(
    'update public.client_shifts set employee_id = %L where id = %L', pg_temp.id('w_ban'), pg_temp.id('s_y'))), 'rows:1');
  perform pg_temp.expect('T6 rostering on today''s shift is refused', pg_temp.try(format(
    'update public.client_shifts set employee_id = %L where id = %L', pg_temp.id('w_ban'), pg_temp.id('s_d'))),
    'err:23514:Cannot roster this worker: a banning order is in force');
  -- a live start of yesterday's shift (now rostered to Bo) is judged on today
  perform pg_temp.expect('T7 starting yesterday''s shift now is refused', pg_temp.try(format(
    'update public.client_shifts set status = ''in_progress'' where id = %L', pg_temp.id('s_y'))),
    'err:23514:Cannot start this shift: a banning order is in force');
  -- attendance: entered afterwards with yesterday's times, or checked in now
  perform pg_temp.expect('T8 attendance entered afterwards for yesterday''s shift is not refused', pg_temp.try(format(
    'insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out) values (%L, %L, %L, %L, %L, %L)',
    pg_temp.id('t'), pg_temp.id('c'), pg_temp.id('w_ban'), pg_temp.id('s_y'),
    ((pg_temp.d() - 1) + time '13:00') at time zone public.tenant_tz(pg_temp.id('t')),
    ((pg_temp.d() - 1) + time '14:00') at time zone public.tenant_tz(pg_temp.id('t')))), 'rows:1');
  perform pg_temp.expect('T9 a check-in now on yesterday''s shift is refused', pg_temp.try(format(
    'insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in) values (%L, %L, %L, %L, now())',
    pg_temp.id('t'), pg_temp.id('c'), pg_temp.id('w_ban'), pg_temp.id('s_y'))), 'err:23514:Cannot check in: a banning order is in force');
  perform pg_temp.expect('T10 a check-in now on today''s shift is refused', pg_temp.try(format(
    'insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in) values (%L, %L, %L, %L, now())',
    pg_temp.id('t'), pg_temp.id('c'), pg_temp.id('w_ban'), pg_temp.id('s_app'))), 'err:23514:Cannot check in: a banning order is in force');
  perform pg_temp.expect('T11 a check-in now for a worker banned yesterday is refused', pg_temp.try(format(
    'insert into public.client_attendance (tenant_id, client_id, employee_id, check_in) values (%L, %L, %L, now())',
    pg_temp.id('t'), pg_temp.id('c'), pg_temp.id('w_yday'))), 'err:23514:Cannot check in: a banning order is in force');
  -- SIL house shifts (tg_sil_coverage_screening_gate)
  perform pg_temp.expect('T12 a SIL house shift yesterday is not refused', pg_temp.try(format(
    'insert into public.sil_coverage_shifts (tenant_id, house_id, employee_id, shift_date, start_time, end_time, coverage_type, status) values (%L, %L, %L, %L, ''09:00'', ''17:00'', ''active_day'', ''scheduled'')',
    pg_temp.id('t'), pg_temp.id('house'), pg_temp.id('w_ban'), pg_temp.d() - 1)), 'rows:1');
  perform pg_temp.expect('T13 a SIL house shift today is refused', pg_temp.try(format(
    'insert into public.sil_coverage_shifts (tenant_id, house_id, employee_id, shift_date, start_time, end_time, coverage_type, status) values (%L, %L, %L, %L, ''09:00'', ''17:00'', ''active_day'', ''scheduled'')',
    pg_temp.id('t'), pg_temp.id('house'), pg_temp.id('w_ban'), pg_temp.d())), 'err:23514:Cannot roster this worker on the house: a banning order is in force');
  -- an open record is judged as now, whatever time it carries
  perform pg_temp.expect('T14 an open record with yesterday''s check-in time is refused', pg_temp.try(format(
    'insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in) values (%L, %L, %L, %L, %L)',
    pg_temp.id('t'), pg_temp.id('c'), pg_temp.id('w_ban'), pg_temp.id('s_y'),
    ((pg_temp.d() - 1) + time '23:00') at time zone public.tenant_tz(pg_temp.id('t')))), 'err:23514:Cannot check in: a banning order is in force');
  -- reopening the record entered afterwards (T8), or moving it to today's shift, is judged again
  perform pg_temp.expect('T16 reopening yesterday''s closed record is refused', pg_temp.try(format(
    'update public.client_attendance set check_out = null where employee_id = %L and shift_id = %L and check_out is not null',
    pg_temp.id('w_ban'), pg_temp.id('s_y'))), 'err:23514:Cannot check in: a banning order is in force');
  perform pg_temp.expect('T18 moving it to today''s shift is refused', pg_temp.try(format(
    'update public.client_attendance set shift_id = %L where employee_id = %L and shift_id = %L',
    pg_temp.id('s_d'), pg_temp.id('w_ban'), pg_temp.id('s_y'))), 'err:23514:Cannot check in: a banning order is in force');
  -- a check-out alone is never refused: Yan, banned yesterday, checked in before it, can leave
  perform pg_temp.expect('T17 a check-out of a banned worker is not refused', pg_temp.try(format(
    'update public.client_attendance set check_out = now() where id = %L', pg_temp.id('att_yday'))), 'rows:1');
end $$;

-- T15: Bo's own login, posting a check-in with yesterday's device time (the server stamps its own time only after the
-- banning order trigger)
do $$
declare v text;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', pg_temp.id('u_ban'), 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  v := pg_temp.try(format(
    'insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in) values (%L, %L, %L, %L, %L)',
    pg_temp.id('t'), pg_temp.id('c'), pg_temp.id('w_ban'), pg_temp.id('s_y'),
    ((pg_temp.d() - 1) + time '23:00') at time zone public.tenant_tz(pg_temp.id('t'))));
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('request.jwt.claims', null, true);
  perform pg_temp.expect('T15 a worker''s own check-in with a backdated device time is refused', v,
                         'err:23514:Cannot check in: a banning order is in force');
end $$;

-- ---- N: "now" callers ---------------------------------------------------------------------------------------------
do $$
declare v_tok text; v text;
begin
  select session_token into v_tok from public.worker_mobile_issue_session(pg_temp.id('w_ban'), '{}'::jsonb);
  perform pg_temp.check('N1 the worker app''s alerts show a ban recorded today',
                        public.worker_mobile_get_alerts(v_tok)->>'compliance_gap' like 'a banning order is in force%',
                        coalesce(public.worker_mobile_get_alerts(v_tok)::text, 'null'));
  v := pg_temp.try(format('select public.worker_mobile_check_in(%L, %L, null, null)', v_tok, pg_temp.id('s_app')));
  perform pg_temp.expect('N2 the worker app refuses a check-in today', v, 'err:P0001:compliance_blocked:a banning order is in force');
  -- the capacity week of yesterday (so its Monday is never after current_date, which the old call fell back to)
  perform set_config('request.jwt.claims', json_build_object('sub', pg_temp.id('mgr'), 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  select w.blocked_reason into v from public.worker_capacity_week(date_trunc('week', pg_temp.d() - 1)::date) w
   where w.employee_id = pg_temp.id('w_ban');
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('request.jwt.claims', null, true);
  perform pg_temp.check('N3 the capacity week blocks a worker banned today', v like '%a banning order is in force%', coalesce(v, 'null'));
end $$;

-- ---- P: the eight patches -----------------------------------------------------------------------------------------
do $$
declare r record; d_now text; d_old text; d_again text;
begin
  for r in
    select * from (values
      ('P1', 'public.worker_mobile_check_in(text,uuid,double precision,double precision)',
             'public.worker_compliance_gap(_session.employee_id, current_date)',
             'public.worker_compliance_gap(_session.employee_id, null)'),
      ('P2', 'public.worker_mobile_get_alerts(text)',
             'public.worker_compliance_gap(_session.employee_id, current_date)',
             'public.worker_compliance_gap(_session.employee_id, null)'),
      ('P3', 'public.worker_capacity_week(date)',
             'public.worker_compliance_gap(e.id, greatest(v_mon, current_date))',
             'public.worker_compliance_gap(e.id, greatest(v_mon, (now() at time zone public.tenant_tz(v_tenant))::date))'),
      ('P4', 'public.tg_shift_screening_gate()',
             'public.worker_compliance_gap(new.employee_id, coalesce(new.shift_date, current_date))',
             'public.worker_compliance_gap(new.employee_id, new.shift_date)'),
      ('P5', 'public.tg_sil_coverage_screening_gate()',
             'public.worker_compliance_gap(new.employee_id, coalesce(new.shift_date, current_date))',
             'public.worker_compliance_gap(new.employee_id, new.shift_date)'),
      ('P6', 'public.tg_shift_offers_banning_order()',
             'public._banning_order_gap(new.offered_to_employee_id, coalesce(v_day, current_date))',
             'public._banning_order_gap(new.offered_to_employee_id, v_day)'),
      ('P7', 'public.tg_shift_start_banning_order()',
             'public._banning_order_gap(new.employee_id, coalesce(new.shift_date, current_date))',
             E'public._banning_order_gap(new.employee_id, case when new.status = ''in_progress'' then greatest(new.shift_date, (now() at time zone public.tenant_tz(new.tenant_id))::date) else new.shift_date end)'),
      ('P8', 'public.tg_attendance_banning_order()',
             E'  if new.employee_id is null then return new; end if;\n  select s.shift_date into v_day from public.client_shifts s where s.id = new.shift_id;\n  v_day := coalesce(v_day, (coalesce(new.check_in, now()) at time zone public.tenant_tz(new.tenant_id))::date);',
             E'  if new.employee_id is null then return new; end if;\n  -- a check-out alone is never refused: a worker banned mid-visit can still leave (Q35)\n  if tg_op = ''UPDATE'' and new.check_out is not null and new.employee_id is not distinct from old.employee_id\n     and new.shift_id is not distinct from old.shift_id and new.check_in is not distinct from old.check_in then\n    return new;\n  end if;\n  select s.shift_date into v_day from public.client_shifts s where s.id = new.shift_id;\n  -- an open record is judged as now, whatever time it carries (a worker''s own check-in is stamped with the server''s\n  -- time only after this trigger); a closed one, entered afterwards, on the later of the shift''s day and its\n  -- check-in''s day where the organisation is (Q35)\n  v_day := greatest(v_day, ((case when new.check_out is null then now() else coalesce(new.check_in, now()) end)\n                            at time zone public.tenant_tz(new.tenant_id))::date);')
    ) as t(label, sig, old, new)
  loop
    d_now := replace(pg_get_functiondef(r.sig::regprocedure), E'\r\n', E'\n');
    perform pg_temp.check(r.label || ' ' || r.sig || ' holds the new call once',
                          (length(d_now) - length(replace(d_now, r.new, ''))) / length(r.new) = 1);
    perform pg_temp.check(r.label || 'b ' || r.sig || ' holds the old call nowhere', strpos(d_now, r.old) = 0);
    -- the old body, with CRLF line ends as production may store it, then the migration's patch again (a patch that
    -- cannot apply is recorded as a failure of c, d and e, not raised)
    begin
      d_old := replace(d_now, r.new, r.old);
      execute replace(d_old, E'\n', E'\r\n');
      perform pg_temp.check(r.label || 'c the CRLF copy holds the old call', strpos(pg_get_functiondef(r.sig::regprocedure), E'\r\n') > 0
                            and strpos(replace(pg_get_functiondef(r.sig::regprocedure), E'\r\n', E'\n'), r.old) > 0);
      perform pg_temp.patch(r.sig, r.old, r.new);
      d_again := pg_get_functiondef(r.sig::regprocedure);
      perform pg_temp.check(r.label || 'd the patch on a CRLF copy gives the same definition',
                            replace(d_again, E'\r\n', E'\n') = d_now);
      perform pg_temp.patch(r.sig, r.old, r.new);
      perform pg_temp.check(r.label || 'e run again, the patch changes nothing', pg_get_functiondef(r.sig::regprocedure) = d_again);
    exception when others then
      perform pg_temp.check(r.label || 'c-e the patch re-run on a CRLF copy', false, sqlerrm);
    end;
  end loop;
end $$;

-- ---- S: catalogue -------------------------------------------------------------------------------------------------
do $$
declare f text;
begin
  foreach f in array array['public._employee_today(uuid)', 'public._banning_order_gap(uuid,date)', 'public.worker_compliance_gap(uuid,date)'] loop
    perform pg_temp.check('S1 anon cannot execute ' || f, not has_function_privilege('anon', f, 'execute'));
    perform pg_temp.check('S2 authenticated cannot execute ' || f, not has_function_privilege('authenticated', f, 'execute'));
    perform pg_temp.check('S3 PUBLIC has no grant on ' || f,
                          not exists (select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                                       where p.oid = f::regprocedure and a.grantee = 0));
    perform pg_temp.check('S4 service_role can execute ' || f, has_function_privilege('service_role', f, 'execute'));
  end loop;
  foreach f in array array['public._banning_order_gap(uuid,date)', 'public.worker_compliance_gap(uuid,date)'] loop
    perform pg_temp.check('S5 ' || f || ' is SECURITY DEFINER with a fixed search_path',
                          (select p.prosecdef and p.proconfig @> array['search_path=public, pg_catalog'] from pg_proc p where p.oid = f::regprocedure));
  end loop;
  perform pg_temp.check('S6 _employee_today is not SECURITY DEFINER',
                        not (select p.prosecdef from pg_proc p where p.oid = 'public._employee_today(uuid)'::regprocedure));
end $$;

-- ---- result -------------------------------------------------------------------------------------------------------
do $$
declare fails text := ''; r record; n int;
begin
  for r in select msg from bg_fail loop
    fails := fails || coalesce(r.msg || ' ', '[banning_gap_organisation_day_regression.sql: failure (message had a NULL part)]');
  end loop;
  select count(*) into n from bg_res;
  if n < 95 then
    fails := fails || coalesce('[only ' || n || ' probes ran]', '[banning_gap_organisation_day_regression.sql: probe count (message had a NULL part)]');
  end if;
  if fails is distinct from '' then
    raise exception 'banning gap organisation day regression FAILED: %', coalesce(fails, '[banning_gap_organisation_day_regression.sql: NULL failure list]');
  end if;
  raise notice 'banning gap organisation day regression PASS (% probes)', n;
end $$;

rollback;

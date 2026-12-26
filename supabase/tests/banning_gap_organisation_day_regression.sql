-- 20261226034800_banning_gap_organisation_day (Q35), 20261226045400_banning_gap_followups (Q35B),
-- 20261226060100_banning_gap_final (Q35C) and 20261226124900_banning_gap_open_cover (Q35D): the banning order gate
-- judges a support on its own day, "now" is the organisation's today, and an offer is always judged as now. Runs in CI
-- against a database built from migrations; everything is rolled back.
--
-- The attendance rule (Q35C, Q35D): the days a record covers run from its own day (the later of its shift's day and its
-- check-in's day where the organisation is) to its check-out's day, or, while it is open, from its own day through today.
-- A check-out of an open record that leaves its check-in alone and is not in the future always goes through. An insert,
-- a reopen, or a change of worker or shift is refused if the worker is barred on any day the record covers or, while it
-- is open, today. A correction or extension is refused if it adds to the days the record covers any day on which the
-- worker is barred; removing barred days, or keeping the same days, is allowed. A shift re-date moves the days its
-- attendance records cover: each is judged as a correction for its own worker (Q35D).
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
--   T  the gates: a shift recorded as delivered, a rostering (shifts and SIL house shifts) and an attendance entered
--      afterwards with its own times, on yesterday's shift, are not refused for a ban recorded today; on today's shift
--      they are; a live start or check-in, and any offer, are judged on today, whatever the shift's day
--   U  corrections (Q35B, Q35C, Q35D): a check-out, a correction within the days already covered, a whole-row save, a
--      shrink and a move onto a clear day go through for a banned worker; reopening, moving to another worker or shift,
--      and any correction or extension that adds a barred day (later, earlier, or across an earlier order period) do
--      not; an open record covers its own day through today, so one entered, reopened or moved back across an order
--      period is refused (the Lou case, U29), and closing one in a save that also corrects its check-in goes through (U30)
--   R  shift re-dates (Q35D): every worker with attendance on the shift is judged, not only the rostered one (and when
--      no one is rostered), on the new day and on the days the move adds to their record (an open one through today)
--   O  offers (Q35B): broadcast_shift_offer holds back a worker banned today from a shift dated yesterday, and the
--      client portal's re-offer picks someone else
--   N  "now" callers: the worker app's alerts and check-in, and the capacity week, see a ban recorded today
--   P  the patches of the four migrations, in order: each function holds each final text once and the texts replaced
--      nowhere; the patches, run in order on a CRLF copy of the old body, give the same definition; run again, they
--      change nothing
--   H  the helpers: _banning_order_last_barred_day, _attendance_covered_days, _banning_order_added_barred_day
--   S  catalogue: _employee_today and the three helpers are closed to anon, authenticated and PUBLIC and are not
--      SECURITY DEFINER; _banning_order_gap and worker_compliance_gap stay SECURITY DEFINER with a fixed search_path,
--      executable by service_role only; the attendance banning order trigger fires after every BEFORE trigger that sets
--      the record's times, worker or shift (by name, the order Postgres fires them in)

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

-- The migrations' in-place patch, for one replacement (P).
create function pg_temp.patch(p_sig text, p_old text, p_new text) returns void language plpgsql as $f$
declare d text; n int; m int;
begin
  d := replace(pg_get_functiondef(p_sig::regprocedure), E'\r\n', E'\n');
  p_old := replace(p_old, E'\r\n', E'\n');
  p_new := replace(p_new, E'\r\n', E'\n');
  n := (length(d) - length(replace(d, p_old, ''))) / length(p_old);
  m := (length(d) - length(replace(d, p_new, ''))) / length(p_new);
  -- already applied: the new text once, and the old text only where the new text itself holds it
  if m = 1 and n = (length(p_new) - length(replace(p_new, p_old, ''))) / length(p_old) then return; end if;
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
  -- Lou: a banning order found 30 days ago, lifted by a clean check today
  insert into bg_ids values ('w_lift', gen_random_uuid());
  insert into public.employees (id, tenant_id, full_name, is_active, schads_employment_type)
  values (pg_temp.id('w_lift'), t, 'Lou Lifted', true, 'casual');
  -- Ola: an order checked two days ago, and a record opened five days ago never closed; Noe: an order checked yesterday,
  -- recorded during her visit last night, lifted by a clean check today
  insert into bg_ids values ('w_old2', gen_random_uuid()), ('w_nl', gen_random_uuid());
  insert into public.employees (id, tenant_id, full_name, is_active, schads_employment_type) values
    (pg_temp.id('w_old2'), t, 'Ola Openrecord', true, 'casual'),
    (pg_temp.id('w_nl'), t, 'Noe Nightlifted', true, 'casual');
  -- Nia: checked in last night, and a banning order (checked yesterday) recorded during the visit
  insert into bg_ids values ('w_night', gen_random_uuid()), ('s_night', gen_random_uuid()), ('att_night', gen_random_uuid());
  insert into public.employees (id, tenant_id, full_name, is_active, schads_employment_type)
  values (pg_temp.id('w_night'), t, 'Nia Nightshift', true, 'casual');
  update public.employees set onboarding_status = 'approved' where tenant_id = t;   -- offerable (O2)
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
  insert into public.client_attendance (id, tenant_id, client_id, employee_id, shift_id, check_in, device_check_in)
  values (pg_temp.id('att_yday'), t, pg_temp.id('c'), pg_temp.id('w_yday'), pg_temp.id('s_yd'), now() - interval '1 hour',
          now() - interval '90 minutes');   -- the device's time differs (U9)
  -- Yan's visit yesterday morning, recorded then (a ban checked yesterday covers all of yesterday)
  insert into bg_ids values ('s_ydm', gen_random_uuid()), ('att_ydm', gen_random_uuid());
  insert into public.client_shifts (id, tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (pg_temp.id('s_ydm'), t, pg_temp.id('c'), pg_temp.id('w_yday'), pg_temp.d() - 1, '06:00', '07:00', 'completed');
  insert into public.client_attendance (id, tenant_id, client_id, employee_id, shift_id, check_in, check_out)
  values (pg_temp.id('att_ydm'), t, pg_temp.id('c'), pg_temp.id('w_yday'), pg_temp.id('s_ydm'),
          ((pg_temp.d() - 1) + time '06:00') at time zone 'Etc/GMT-12', ((pg_temp.d() - 1) + time '07:00') at time zone 'Etc/GMT-12');
  -- Cal is checked in now on a shift of his own today (U7 hands the record to Bo)
  insert into bg_ids values ('s_cl', gen_random_uuid()), ('att_cl', gen_random_uuid());
  insert into public.client_shifts (id, tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (pg_temp.id('s_cl'), t, pg_temp.id('c'), pg_temp.id('w_clean'), pg_temp.d(), '03:00', '04:00', 'in_progress');
  insert into public.client_attendance (id, tenant_id, client_id, employee_id, shift_id, check_in)
  values (pg_temp.id('att_cl'), t, pg_temp.id('c'), pg_temp.id('w_clean'), pg_temp.id('s_cl'), now() - interval '30 minutes');
  insert into bg_ids values ('c_night', gen_random_uuid());
  insert into public.clients (id, tenant_id, name, segment, status) values (pg_temp.id('c_night'), t, 'Ned Night', 'ndis', 'active');
  insert into public.client_shifts (id, tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (pg_temp.id('s_night'), t, pg_temp.id('c_night'), pg_temp.id('w_night'), pg_temp.d() - 1, '22:00', '06:00', 'in_progress');
  insert into public.client_attendance (id, tenant_id, client_id, employee_id, shift_id, check_in)
  values (pg_temp.id('att_night'), t, pg_temp.id('c_night'), pg_temp.id('w_night'), pg_temp.id('s_night'),
          ((pg_temp.d() - 1) + time '22:00') at time zone 'Etc/GMT-12');
  insert into public.client_attendance (tenant_id, client_id, employee_id, check_in) values
    (t, pg_temp.id('c'), pg_temp.id('w_old2'), ((pg_temp.d() - 5) + time '09:00') at time zone 'Etc/GMT-12'),
    (t, pg_temp.id('c'), pg_temp.id('w_nl'), ((pg_temp.d() - 1) + time '22:00') at time zone 'Etc/GMT-12');
  -- Cal's shift delivered two days ago (T20 re-dates it); Lou is working a shift now (T21 re-dates it)
  insert into bg_ids values ('s_cd', gen_random_uuid()), ('s_lp', gen_random_uuid());
  insert into public.client_shifts (id, tenant_id, client_id, employee_id, shift_date, start_time, end_time, status) values
    (pg_temp.id('s_cd'), t, pg_temp.id('c'), pg_temp.id('w_clean'), pg_temp.d() - 2, '11:00', '12:00', 'completed'),
    (pg_temp.id('s_lp'), t, pg_temp.id('c'), pg_temp.id('w_lift'), pg_temp.d(), '08:00', '09:00', 'in_progress');
  -- Yan's visit today with no shift, closed (U18 moves it to yesterday); Bo's running shift dated today by mistake (T22)
  -- (Mo's id sorts after Ada's, so a re-date of their shift that judged only the first of its records would miss him: R1)
  insert into bg_ids values ('att_y2', gen_random_uuid()), ('s_bor', gen_random_uuid()), ('w_ovn', gen_random_uuid()),
                            ('w_multi', ('f' || substr(gen_random_uuid()::text, 2))::uuid);
  -- Mo: an order found 20 days ago, a clean check 10 days ago, and another order found 5 days ago (H3); checked in six
  -- days ago at 22:00, a clear day, and still open (U23 to U26)
  insert into public.employees (id, tenant_id, full_name, is_active, schads_employment_type)
  values (pg_temp.id('w_multi'), t, 'Mo Multi', true, 'casual');
  insert into bg_ids values ('att_mo', gen_random_uuid()), ('att_bo_d', gen_random_uuid()), ('att_lou1', gen_random_uuid());
  -- Bo's visit early today, recorded before his order (U27); Lou's visit yesterday, recorded then (U28)
  insert into public.client_attendance (id, tenant_id, client_id, employee_id, check_in, check_out) values
    (pg_temp.id('att_bo_d'), t, pg_temp.id('c'), pg_temp.id('w_ban'), (pg_temp.d() + time '00:00') at time zone 'Etc/GMT-12', now()),
    (pg_temp.id('att_lou1'), t, pg_temp.id('c'), pg_temp.id('w_lift'),
     ((pg_temp.d() - 1) + time '20:00') at time zone 'Etc/GMT-12', ((pg_temp.d() - 1) + time '21:00') at time zone 'Etc/GMT-12');
  insert into public.client_attendance (id, tenant_id, client_id, employee_id, check_in)
  values (pg_temp.id('att_mo'), t, pg_temp.id('c'), pg_temp.id('w_multi'), ((pg_temp.d() - 6) + time '22:00') at time zone 'Etc/GMT-12');
  -- Ovi: checked in last night with no shift; a banning order found today, during the visit (U19)
  insert into public.employees (id, tenant_id, full_name, is_active, schads_employment_type)
  values (pg_temp.id('w_ovn'), t, 'Ovi Overnight', true, 'casual');
  insert into public.client_attendance (tenant_id, client_id, employee_id, check_in)
  values (t, pg_temp.id('c'), pg_temp.id('w_ovn'), ((pg_temp.d() - 1) + time '22:00') at time zone 'Etc/GMT-12');
  -- Lou's visit 40 days ago, recorded then (U29b; U29a opens another for him, one open record each)
  insert into bg_ids values ('att_lou40', gen_random_uuid()), ('att_lou_now', gen_random_uuid());
  insert into public.client_attendance (id, tenant_id, client_id, employee_id, check_in, check_out)
  values (pg_temp.id('att_lou40'), t, pg_temp.id('c'), pg_temp.id('w_lift'),
          ((pg_temp.d() - 40) + time '09:00') at time zone 'Etc/GMT-12', ((pg_temp.d() - 40) + time '10:00') at time zone 'Etc/GMT-12');
  -- Una: checked in last night with no shift; a banning order found today, during the visit (U30)
  insert into bg_ids values ('w_one', gen_random_uuid()), ('att_one', gen_random_uuid());
  insert into public.employees (id, tenant_id, full_name, is_active, schads_employment_type)
  values (pg_temp.id('w_one'), t, 'Una Onesave', true, 'casual');
  insert into public.client_attendance (id, tenant_id, client_id, employee_id, check_in)
  values (pg_temp.id('att_one'), t, pg_temp.id('c'), pg_temp.id('w_one'), ((pg_temp.d() - 1) + time '22:00') at time zone 'Etc/GMT-12');
  -- shifts rostered to Cal and delivered, with attendance for Mo too: eight days ago (a clear day for Mo), with Ada's as
  -- well (R1 to R3), and three days ago with Mo's visit recorded five days ago (R5); Yan's booking two days ago (R4)
  insert into bg_ids values ('c_two', gen_random_uuid()), ('s_two', gen_random_uuid()), ('att_two_cal', gen_random_uuid()),
                            ('att_two_mo', gen_random_uuid()), ('s_three', gen_random_uuid()), ('att_three_mo', gen_random_uuid()),
                            ('s_yb', gen_random_uuid()), ('w_ada', ('0' || substr(gen_random_uuid()::text, 2))::uuid),
                            ('att_two_ada', gen_random_uuid()), ('s_four', gen_random_uuid()), ('att_four_mo', gen_random_uuid());
  insert into public.employees (id, tenant_id, full_name, is_active, schads_employment_type)
  values (pg_temp.id('w_ada'), t, 'Ada Clear', true, 'casual');
  insert into public.clients (id, tenant_id, name, segment, status) values (pg_temp.id('c_two'), t, 'Tia Twoworker', 'ndis', 'active');
  insert into public.client_shifts (id, tenant_id, client_id, employee_id, shift_date, start_time, end_time, status) values
    (pg_temp.id('s_two'), t, pg_temp.id('c_two'), pg_temp.id('w_clean'), pg_temp.d() - 8, '10:00', '11:00', 'completed'),
    (pg_temp.id('s_three'), t, pg_temp.id('c_two'), pg_temp.id('w_clean'), pg_temp.d() - 3, '13:00', '14:00', 'completed'),
    (pg_temp.id('s_yb'), t, pg_temp.id('c_two'), pg_temp.id('w_yday'), pg_temp.d() - 2, '15:00', '16:00', 'scheduled'),
    (pg_temp.id('s_four'), t, pg_temp.id('c_two'), null, pg_temp.d() - 8, '17:00', '18:00', 'scheduled');
  -- Mo's record on s_four runs from eight days ago to four, over barred days (R8)
  insert into public.client_attendance (id, tenant_id, client_id, employee_id, shift_id, check_in, check_out) values
    (pg_temp.id('att_two_ada'), t, pg_temp.id('c_two'), pg_temp.id('w_ada'), pg_temp.id('s_two'),
     ((pg_temp.d() - 8) + time '10:00') at time zone 'Etc/GMT-12', ((pg_temp.d() - 8) + time '11:00') at time zone 'Etc/GMT-12'),
    (pg_temp.id('att_four_mo'), t, pg_temp.id('c_two'), pg_temp.id('w_multi'), pg_temp.id('s_four'),
     ((pg_temp.d() - 8) + time '17:00') at time zone 'Etc/GMT-12', ((pg_temp.d() - 4) + time '10:00') at time zone 'Etc/GMT-12');
  insert into public.client_attendance (id, tenant_id, client_id, employee_id, shift_id, check_in, check_out) values
    (pg_temp.id('att_two_cal'), t, pg_temp.id('c_two'), pg_temp.id('w_clean'), pg_temp.id('s_two'),
     ((pg_temp.d() - 8) + time '10:00') at time zone 'Etc/GMT-12', ((pg_temp.d() - 8) + time '11:00') at time zone 'Etc/GMT-12'),
    (pg_temp.id('att_two_mo'), t, pg_temp.id('c_two'), pg_temp.id('w_multi'), pg_temp.id('s_two'),
     ((pg_temp.d() - 8) + time '10:00') at time zone 'Etc/GMT-12', ((pg_temp.d() - 8) + time '11:00') at time zone 'Etc/GMT-12'),
    (pg_temp.id('att_three_mo'), t, pg_temp.id('c_two'), pg_temp.id('w_multi'), pg_temp.id('s_three'),
     ((pg_temp.d() - 5) + time '09:00') at time zone 'Etc/GMT-12', ((pg_temp.d() - 5) + time '10:00') at time zone 'Etc/GMT-12');
  -- a shift eight days ago with no one rostered and Mo's visit on it (R6); Rex (like Lou: an order found 30 days ago,
  -- lifted by a clean check today) on a shift dated tomorrow by mistake, his visit on it open since 40 days ago (R7)
  insert into bg_ids values ('s_none', gen_random_uuid()), ('att_none_mo', gen_random_uuid()), ('w_rex', gen_random_uuid()),
                            ('s_rex_t', gen_random_uuid()), ('att_rex_t', gen_random_uuid());
  insert into public.employees (id, tenant_id, full_name, is_active, schads_employment_type)
  values (pg_temp.id('w_rex'), t, 'Rex Redated', true, 'casual');
  insert into public.client_shifts (id, tenant_id, client_id, employee_id, shift_date, start_time, end_time, status) values
    (pg_temp.id('s_none'), t, pg_temp.id('c_two'), null, pg_temp.d() - 8, '13:00', '14:00', 'scheduled'),
    (pg_temp.id('s_rex_t'), t, pg_temp.id('c_two'), pg_temp.id('w_rex'), pg_temp.d() + 1, '05:00', '06:00', 'in_progress');
  insert into public.client_attendance (id, tenant_id, client_id, employee_id, shift_id, check_in, check_out) values
    (pg_temp.id('att_none_mo'), t, pg_temp.id('c_two'), pg_temp.id('w_multi'), pg_temp.id('s_none'),
     ((pg_temp.d() - 8) + time '13:00') at time zone 'Etc/GMT-12', ((pg_temp.d() - 8) + time '14:00') at time zone 'Etc/GMT-12'),
    (pg_temp.id('att_rex_t'), t, pg_temp.id('c_two'), pg_temp.id('w_rex'), pg_temp.id('s_rex_t'),
     ((pg_temp.d() - 40) + time '09:00') at time zone 'Etc/GMT-12', null);
  insert into public.client_attendance (id, tenant_id, client_id, employee_id, check_in, check_out)
  values (pg_temp.id('att_y2'), t, pg_temp.id('c'), pg_temp.id('w_yday'), (pg_temp.d() + time '00:00') at time zone 'Etc/GMT-12', now());
  insert into public.client_shifts (id, tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (pg_temp.id('s_bor'), t, pg_temp.id('c'), pg_temp.id('w_ban'), pg_temp.d(), '01:00', '02:00', 'in_progress');
  -- Bo's shift delivered yesterday (T19 re-dates it), and an open shift 10 days ago (O3)
  insert into bg_ids values ('s_rd', gen_random_uuid()), ('s_lo', gen_random_uuid());
  insert into public.client_shifts (id, tenant_id, client_id, employee_id, shift_date, start_time, end_time, status) values
    (pg_temp.id('s_rd'), t, pg_temp.id('c'), pg_temp.id('w_ban'), pg_temp.d() - 1, '15:00', '16:00', 'completed'),
    (pg_temp.id('s_lo'), t, pg_temp.id('c'), null, pg_temp.d() - 10, '10:00', '11:00', 'scheduled');
  -- two more open shifts dated yesterday, still to fill (Q35B offers)
  insert into bg_ids values ('s_y2', gen_random_uuid()), ('s_y3', gen_random_uuid());
  insert into public.client_shifts (id, tenant_id, client_id, employee_id, shift_date, start_time, end_time, status) values
    (pg_temp.id('s_y2'), t, pg_temp.id('c'), null, pg_temp.d() - 1, '22:00', '23:00', 'scheduled'),
    (pg_temp.id('s_y3'), t, pg_temp.id('c'), null, pg_temp.d() - 1, '20:00', '21:00', 'scheduled');
  -- Bo: a banning order found today; Yan: one found yesterday (both NDIS Act register, in force)
  insert into public.register_checks (tenant_id, subject_kind, employee_id, searched_name, checked_on, result, action_types,
                                      details, next_check_due, recorded_by, register, banning_order_in_force) values
    (t, 'worker', pg_temp.id('w_ban'), 'Bo Bannedtoday', pg_temp.d(), 'record_found', '{banning_order}',
     'Order found on the register', pg_temp.d() + 90, pg_temp.id('mgr'), 'ndis_act', true),
    (t, 'worker', pg_temp.id('w_yday'), 'Yan Bannedyesterday', pg_temp.d() - 1, 'record_found', '{banning_order}',
     'Order found on the register', pg_temp.d() + 89, pg_temp.id('mgr'), 'ndis_act', true),
    (t, 'worker', pg_temp.id('w_lift'), 'Lou Lifted', pg_temp.d() - 30, 'record_found', '{banning_order}',
     'Order found on the register', pg_temp.d() + 60, pg_temp.id('mgr'), 'ndis_act', true),
    (t, 'worker', pg_temp.id('w_ovn'), 'Ovi Overnight', pg_temp.d(), 'record_found', '{banning_order}',
     'Order found on the register', pg_temp.d() + 90, pg_temp.id('mgr'), 'ndis_act', true),
    (t, 'worker', pg_temp.id('w_one'), 'Una Onesave', pg_temp.d(), 'record_found', '{banning_order}',
     'Order found on the register', pg_temp.d() + 90, pg_temp.id('mgr'), 'ndis_act', true),
    (t, 'worker', pg_temp.id('w_rex'), 'Rex Redated', pg_temp.d() - 30, 'record_found', '{banning_order}',
     'Order found on the register', pg_temp.d() + 60, pg_temp.id('mgr'), 'ndis_act', true),
    (t, 'worker', pg_temp.id('w_multi'), 'Mo Multi', pg_temp.d() - 20, 'record_found', '{banning_order}',
     'Order found on the register', pg_temp.d() + 70, pg_temp.id('mgr'), 'ndis_act', true),
    (t, 'worker', pg_temp.id('w_multi'), 'Mo Multi', pg_temp.d() - 5, 'record_found', '{banning_order}',
     'Order found on the register', pg_temp.d() + 85, pg_temp.id('mgr'), 'ndis_act', true),
    (t, 'worker', pg_temp.id('w_night'), 'Nia Nightshift', pg_temp.d() - 1, 'record_found', '{banning_order}',
     'Order found on the register', pg_temp.d() + 89, pg_temp.id('mgr'), 'ndis_act', true),
    (t, 'worker', pg_temp.id('w_old2'), 'Ola Openrecord', pg_temp.d() - 2, 'record_found', '{banning_order}',
     'Order found on the register', pg_temp.d() + 88, pg_temp.id('mgr'), 'ndis_act', true),
    (t, 'worker', pg_temp.id('w_nl'), 'Noe Nightlifted', pg_temp.d() - 1, 'record_found', '{banning_order}',
     'Order found on the register', pg_temp.d() + 89, pg_temp.id('mgr'), 'ndis_act', true);
  insert into public.register_checks (tenant_id, subject_kind, employee_id, searched_name, checked_on, result, action_types,
                                      next_check_due, recorded_by, register) values
    (t, 'worker', pg_temp.id('w_lift'), 'Lou Lifted', pg_temp.d(), 'no_record', '{}', pg_temp.d() + 90, pg_temp.id('mgr'), 'ndis_act'),
    (t, 'worker', pg_temp.id('w_nl'), 'Noe Nightlifted', pg_temp.d(), 'no_record', '{}', pg_temp.d() + 90, pg_temp.id('mgr'), 'ndis_act'),
    (t, 'worker', pg_temp.id('w_rex'), 'Rex Redated', pg_temp.d(), 'no_record', '{}', pg_temp.d() + 90, pg_temp.id('mgr'), 'ndis_act'),
    (t, 'worker', pg_temp.id('w_multi'), 'Mo Multi', pg_temp.d() - 10, 'no_record', '{}', pg_temp.d() + 80, pg_temp.id('mgr'), 'ndis_act');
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
declare v text;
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
  -- an offer is always live (Q35B): one of yesterday's shift, still to fill, is judged on today
  perform pg_temp.expect('T3 an offer of yesterday''s shift is refused', pg_temp.try(format(
    'insert into public.shift_offers (tenant_id, shift_id, offered_to_employee_id, status, offered_at) values (%L, %L, %L, ''pending'', now())',
    pg_temp.id('t'), pg_temp.id('s_y'), pg_temp.id('w_ban'))), 'err:23514:Cannot offer this shift: a banning order is in force');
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
  -- Lou: a record entered today (his order lifted today), then moved back to a day his order covered (Q35B)
  perform pg_temp.expect('U8 a closed record today for a worker whose order was lifted today goes through', pg_temp.try(format(
    'insert into public.client_attendance (tenant_id, client_id, employee_id, check_in, check_out) values (%L, %L, %L, %L, %L)',
    pg_temp.id('t'), pg_temp.id('c'), pg_temp.id('w_lift'),
    (pg_temp.d() + time '00:00') at time zone public.tenant_tz(pg_temp.id('t')), now())), 'rows:1');
  perform pg_temp.expect('U8b moving it back to a day the order covered is refused', pg_temp.try(format(
    'update public.client_attendance set check_in = %L, check_out = %L where employee_id = %L and check_in = %L',
    ((pg_temp.d() - 10) + time '09:00') at time zone public.tenant_tz(pg_temp.id('t')),
    ((pg_temp.d() - 10) + time '10:00') at time zone public.tenant_tz(pg_temp.id('t')),
    pg_temp.id('w_lift'), (pg_temp.d() + time '00:00') at time zone public.tenant_tz(pg_temp.id('t')))),
    'err:23514:Cannot record this attendance: a banning order is in force');
  perform pg_temp.expect('O3 an offer of a shift on a day his order covered is refused', pg_temp.try(format(
    'insert into public.shift_offers (tenant_id, shift_id, offered_to_employee_id, status, offered_at) values (%L, %L, %L, ''pending'', now())',
    pg_temp.id('t'), pg_temp.id('s_lo'), pg_temp.id('w_lift'))), 'err:23514:Cannot offer this shift: a banning order is in force');
  -- a delivered shift re-dated onto a day the worker is barred is judged again (Q35B)
  perform pg_temp.expect('T19 re-dating Bo''s delivered shift to today is refused', pg_temp.try(format(
    'update public.client_shifts set shift_date = %L where id = %L', pg_temp.d(), pg_temp.id('s_rd'))),
    'err:23514:Cannot start this shift: a banning order is in force');
  perform pg_temp.expect('T20 re-dating a clean worker''s delivered shift goes through', pg_temp.try(format(
    'update public.client_shifts set shift_date = %L where id = %L', pg_temp.d() - 3, pg_temp.id('s_cd'))), 'rows:1');
  perform pg_temp.expect('T21 re-dating Lou''s running shift onto a day his order covered is refused', pg_temp.try(format(
    'update public.client_shifts set shift_date = %L where id = %L', pg_temp.d() - 10, pg_temp.id('s_lp'))),
    'err:23514:Cannot start this shift: a banning order is in force');
  perform pg_temp.expect('U21 a check-out in the future is not a check-out: Ola''s open record stretched a month ahead is refused', pg_temp.try(format(
    'update public.client_attendance set check_out = %L where employee_id = %L and check_out is null',
    ((pg_temp.d() + 30) + time '17:00') at time zone public.tenant_tz(pg_temp.id('t')), pg_temp.id('w_old2'))),
    'err:23514:Cannot record this attendance: a banning order is in force');
  -- Ola's record has been open since five days ago, from before her order: it covers those days through today, so
  -- closing it onto one of them adds none (Q35D; Q35B and Q35C took it to cover its own day only and refused this, while
  -- a check-out now followed by the same correction went through)
  perform pg_temp.expect('U12 Ola''s open record from five days ago closed onto a day it covers, one her order covers, goes through', pg_temp.try(format(
    'update public.client_attendance set check_in = %L, check_out = %L where employee_id = %L',
    ((pg_temp.d() - 2) + time '09:00') at time zone public.tenant_tz(pg_temp.id('t')),
    ((pg_temp.d() - 2) + time '17:00') at time zone public.tenant_tz(pg_temp.id('t')),
    pg_temp.id('w_old2'))), 'rows:1');
  -- a check-out goes through whatever the register says now: Noe's order, recorded during her visit, lifted today
  perform pg_temp.expect('U13 Noe''s check-out of last night''s visit goes through', pg_temp.try(format(
    'update public.client_attendance set check_out = %L where employee_id = %L and check_out is null',
    ((pg_temp.d() - 1) + time '23:30') at time zone public.tenant_tz(pg_temp.id('t')), pg_temp.id('w_nl'))), 'rows:1');
  -- an open record entered with a past time is judged on that day too
  perform pg_temp.expect('U14 an open record for Lou entered with a time his order covered is refused', pg_temp.try(format(
    'insert into public.client_attendance (tenant_id, client_id, employee_id, check_in) values (%L, %L, %L, %L)',
    pg_temp.id('t'), pg_temp.id('c'), pg_temp.id('w_lift'),
    ((pg_temp.d() - 10) + time '09:00') at time zone public.tenant_tz(pg_temp.id('t')))), 'err:23514:Cannot check in: a banning order is in force');
  perform pg_temp.expect('T22 Bo''s running shift, dated today by mistake, put back on yesterday goes through', pg_temp.try(format(
    'update public.client_shifts set shift_date = %L where id = %L', pg_temp.d() - 1, pg_temp.id('s_bor'))), 'rows:1');
  perform pg_temp.expect('U22 a closed record entered for Bo from last night into today is refused', pg_temp.try(format(
    'insert into public.client_attendance (tenant_id, client_id, employee_id, check_in, check_out) values (%L, %L, %L, %L, %L)',
    pg_temp.id('t'), pg_temp.id('c'), pg_temp.id('w_ban'),
    ((pg_temp.d() - 1) + time '22:00') at time zone public.tenant_tz(pg_temp.id('t')),
    (pg_temp.d() + time '00:00') at time zone public.tenant_tz(pg_temp.id('t')))), 'err:23514:Cannot check in: a banning order is in force');
  perform pg_temp.expect('T23 starting yesterday''s shift and re-dating it to a clear day in one change is refused', pg_temp.try(format(
    'update public.client_shifts set status = ''in_progress'', shift_date = %L where id = %L', pg_temp.d() - 2, pg_temp.id('s_y'))),
    'err:23514:Cannot start this shift: a banning order is in force');
  perform pg_temp.expect('T24 handing Lou''s running shift to Bo while re-dating it is refused', pg_temp.try(format(
    'update public.client_shifts set employee_id = %L, shift_date = %L where id = %L', pg_temp.id('w_ban'), pg_temp.d() - 2, pg_temp.id('s_lp'))),
    'err:23514:Cannot start this shift: a banning order is in force');
  -- from one barred day to a later one (Q35C)
  perform pg_temp.expect('U15 Yan''s closed visit yesterday moved to today is refused', pg_temp.try(format(
    'update public.client_attendance set check_in = %L, check_out = %L where id = %L',
    (pg_temp.d() + time '00:00') at time zone public.tenant_tz(pg_temp.id('t')), now(), pg_temp.id('att_ydm'))),
    'err:23514:Cannot record this attendance: a banning order is in force');
  perform pg_temp.expect('U15b and moved three days ahead is refused', pg_temp.try(format(
    'update public.client_attendance set check_in = %L, check_out = %L where id = %L',
    ((pg_temp.d() + 3) + time '09:00') at time zone public.tenant_tz(pg_temp.id('t')),
    ((pg_temp.d() + 3) + time '10:00') at time zone public.tenant_tz(pg_temp.id('t')), pg_temp.id('att_ydm'))),
    'err:23514:Cannot record this attendance: a banning order is in force');
  -- a check-out moved into later barred days (Q35C)
  perform pg_temp.expect('U16 Bo''s closed record yesterday with its check-out moved into today is refused', pg_temp.try(format(
    'update public.client_attendance set check_out = %L where employee_id = %L and shift_id = %L',
    (pg_temp.d() + time '23:00') at time zone public.tenant_tz(pg_temp.id('t')), pg_temp.id('w_ban'), pg_temp.id('s_y'))),
    'err:23514:Cannot record this attendance: a banning order is in force');
  perform pg_temp.expect('U17 Yan''s closed visit yesterday with its check-out moved into today is refused', pg_temp.try(format(
    'update public.client_attendance set check_out = %L where id = %L',
    (pg_temp.d() + time '00:30') at time zone public.tenant_tz(pg_temp.id('t')), pg_temp.id('att_ydm'))),
    'err:23514:Cannot record this attendance: a banning order is in force');
  -- a check-out goes through even when it carries the visit into a barred day (Q35C)
  perform pg_temp.expect('U19 Ovi''s check-out this morning of last night''s visit goes through', pg_temp.try(format(
    'update public.client_attendance set check_out = now() where employee_id = %L and check_out is null', pg_temp.id('w_ovn'))), 'rows:1');
  perform pg_temp.expect('U20 then moving its check-in onto today, a day it already covers, goes through (a shrink)', pg_temp.try(format(
    'update public.client_attendance set check_in = %L where employee_id = %L',
    (pg_temp.d() + time '00:00') at time zone public.tenant_tz(pg_temp.id('t')), pg_temp.id('w_ovn'))), 'rows:1');
  -- Mo: checked out now, then moved or stretched over the earlier order period (Q35C)
  perform pg_temp.expect('U23 Mo''s check-out now of the visit he began six days ago goes through', pg_temp.try(format(
    'update public.client_attendance set check_out = now() where id = %L', pg_temp.id('att_mo'))), 'rows:1');
  perform pg_temp.expect('U23b moving it back into his first order (15 days ago) is refused', pg_temp.try(format(
    'update public.client_attendance set check_in = %L, check_out = %L where id = %L',
    ((pg_temp.d() - 15) + time '09:00') at time zone public.tenant_tz(pg_temp.id('t')),
    ((pg_temp.d() - 15) + time '10:00') at time zone public.tenant_tz(pg_temp.id('t')), pg_temp.id('att_mo'))),
    'err:23514:Cannot record this attendance: a banning order is in force');
  perform pg_temp.expect('U24 stretching its check-in back over the first order (21 days ago) is refused', pg_temp.try(format(
    'update public.client_attendance set check_in = %L where id = %L',
    ((pg_temp.d() - 21) + time '09:00') at time zone public.tenant_tz(pg_temp.id('t')), pg_temp.id('att_mo'))),
    'err:23514:Cannot record this attendance: a banning order is in force');
  perform pg_temp.expect('U26 shrinking it to its first day, dropping the barred days, goes through', pg_temp.try(format(
    'update public.client_attendance set check_out = %L where id = %L',
    ((pg_temp.d() - 6) + time '23:00') at time zone public.tenant_tz(pg_temp.id('t')), pg_temp.id('att_mo'))), 'rows:1');
  -- adding clear days next to barred ones the record already covers goes through (Q35C)
  perform pg_temp.expect('U27 Bo''s visit early today stretched back to yesterday evening, a clear day, goes through', pg_temp.try(format(
    'update public.client_attendance set check_in = %L where id = %L',
    ((pg_temp.d() - 1) + time '20:00') at time zone public.tenant_tz(pg_temp.id('t')), pg_temp.id('att_bo_d'))), 'rows:1');
  perform pg_temp.expect('U28 Lou''s visit yesterday with its check-out moved into today, his clear day, goes through', pg_temp.try(format(
    'update public.client_attendance set check_out = %L where id = %L',
    (pg_temp.d() + time '00:00') at time zone public.tenant_tz(pg_temp.id('t')), pg_temp.id('att_lou1'))), 'rows:1');
  perform pg_temp.expect('U25 moving it onto a clear day (8 days ago) goes through', pg_temp.try(format(
    'update public.client_attendance set check_in = %L, check_out = %L where id = %L',
    ((pg_temp.d() - 8) + time '09:00') at time zone public.tenant_tz(pg_temp.id('t')),
    ((pg_temp.d() - 8) + time '10:00') at time zone public.tenant_tz(pg_temp.id('t')), pg_temp.id('att_mo'))), 'rows:1');
  -- a barred day it did not cover is added, even an earlier one (Q35C: staff void such a record and record it again)
  perform pg_temp.expect('U18 Yan''s visit today moved to yesterday, also barred, is refused', pg_temp.try(format(
    'update public.client_attendance set check_in = %L, check_out = %L where id = %L',
    ((pg_temp.d() - 1) + time '20:00') at time zone public.tenant_tz(pg_temp.id('t')),
    ((pg_temp.d() - 1) + time '21:00') at time zone public.tenant_tz(pg_temp.id('t')), pg_temp.id('att_y2'))),
    'err:23514:Cannot record this attendance: a banning order is in force');
  perform pg_temp.expect('U5 a correction moving yesterday''s closed record to today is refused', pg_temp.try(format(
    'update public.client_attendance set check_in = %L, check_out = %L where employee_id = %L and shift_id = %L',
    (pg_temp.d() + time '13:00') at time zone public.tenant_tz(pg_temp.id('t')),
    (pg_temp.d() + time '14:00') at time zone public.tenant_tz(pg_temp.id('t')),
    pg_temp.id('w_ban'), pg_temp.id('s_y'))), 'err:23514:Cannot record this attendance: a banning order is in force');
  -- Yan, banned (checked yesterday) while her visit was open: its times can still be decided and saved (Q35B)
  perform set_config('request.jwt.claims', json_build_object('sub', pg_temp.id('mgr'), 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  v := pg_temp.try(format('select public.accept_device_clock_times(%L, %L, false)', pg_temp.id('s_yd'), 'Device times accepted'));
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('request.jwt.claims', null, true);
  perform pg_temp.expect('U9 a manager accepting the device''s times on her open record goes through', v, 'rows:1');
  perform pg_temp.check('U9b and the record now has the device''s check-in time',
                        (select a.check_in = a.device_check_in from public.client_attendance a where a.id = pg_temp.id('att_yday')));
  perform pg_temp.expect('U1 correcting the check-in of a banned worker''s open record goes through', pg_temp.try(format(
    'update public.client_attendance set check_in = check_in - interval ''20 minutes'' where id = %L', pg_temp.id('att_yday'))), 'rows:1');
  perform pg_temp.expect('U2 a whole-row save of that open record goes through', pg_temp.try(format(
    'update public.client_attendance set check_in = check_in, check_out = check_out, shift_id = shift_id, employee_id = employee_id where id = %L',
    pg_temp.id('att_yday'))), 'rows:1');
  perform pg_temp.expect('U3 correcting the times of her closed visit yesterday, within that day, goes through', pg_temp.try(format(
    'update public.client_attendance set check_in = check_in - interval ''10 minutes'', check_out = check_out + interval ''5 minutes'' where id = %L',
    pg_temp.id('att_ydm'))), 'rows:1');
  perform pg_temp.expect('U4 reopening that closed visit is refused', pg_temp.try(format(
    'update public.client_attendance set check_out = null where id = %L', pg_temp.id('att_ydm'))), 'err:23514:Cannot check in: a banning order is in force');
  -- a check-out alone is never refused: Yan, banned yesterday, checked in before it, can leave
  perform pg_temp.expect('T17 a check-out of a banned worker is not refused', pg_temp.try(format(
    'update public.client_attendance set check_out = now() where id = %L', pg_temp.id('att_yday'))), 'rows:1');
  perform pg_temp.expect('U7 handing an open record to a worker banned today is refused', pg_temp.try(format(
    'update public.client_attendance set employee_id = %L where id = %L', pg_temp.id('w_ban'), pg_temp.id('att_cl'))),
    'err:23514:Cannot check in: a banning order is in force');
  perform pg_temp.expect('U10 Nia''s check-out of last night''s visit (her order checked yesterday) goes through', pg_temp.try(format(
    'update public.client_attendance set check_out = %L where id = %L',
    ((pg_temp.d() - 1) + time '23:00') at time zone public.tenant_tz(pg_temp.id('t')), pg_temp.id('att_night'))), 'rows:1');
  -- reopening it the same day does not move its judged day, and is still judged (Q35B)
  perform pg_temp.expect('U6 reopening a record closed today is refused', pg_temp.try(format(
    'update public.client_attendance set check_out = null where id = %L', pg_temp.id('att_yday'))), 'err:23514:Cannot check in: a banning order is in force');
  -- the Lou case (Q35D): an open record covers its own day through today, so one reaching back over his order period
  -- (30 days ago, lifted today) is judged on it when entered, reopened or moved back. A worker has one open record at
  -- most (client_attendance_one_open_per_employee): U29 and U29b run once he has none, so only the gate can refuse them.
  perform pg_temp.expect('U29a Lou''s check-in ten minutes ago, his order lifted today, goes through', pg_temp.try(format(
    'insert into public.client_attendance (id, tenant_id, client_id, employee_id, check_in) values (%L, %L, %L, %L, now() - interval ''10 minutes'')',
    pg_temp.id('att_lou_now'), pg_temp.id('t'), pg_temp.id('c'), pg_temp.id('w_lift'))), 'rows:1');
  perform pg_temp.expect('U29c moving the check-in of his open visit today back 40 days is refused', pg_temp.try(format(
    'update public.client_attendance set check_in = %L where id = %L',
    ((pg_temp.d() - 40) + time '09:00') at time zone public.tenant_tz(pg_temp.id('t')), pg_temp.id('att_lou_now'))),
    'err:23514:Cannot record this attendance: a banning order is in force');
  perform pg_temp.expect('U29d his check-out now of that visit goes through', pg_temp.try(format(
    'update public.client_attendance set check_out = now() where id = %L', pg_temp.id('att_lou_now'))), 'rows:1');
  perform pg_temp.expect('U29e then moving it into his order period (25 days ago) is refused', pg_temp.try(format(
    'update public.client_attendance set check_in = %L, check_out = %L where id = %L',
    ((pg_temp.d() - 25) + time '09:00') at time zone public.tenant_tz(pg_temp.id('t')),
    ((pg_temp.d() - 25) + time '10:00') at time zone public.tenant_tz(pg_temp.id('t')), pg_temp.id('att_lou_now'))),
    'err:23514:Cannot record this attendance: a banning order is in force');
  perform pg_temp.check('U29f he now has no open record', not exists (
    select 1 from public.client_attendance a where a.employee_id = pg_temp.id('w_lift') and a.check_out is null));
  perform pg_temp.expect('U29 an open record for Lou entered with a check-in 40 days ago is refused', pg_temp.try(format(
    'insert into public.client_attendance (tenant_id, client_id, employee_id, check_in) values (%L, %L, %L, %L)',
    pg_temp.id('t'), pg_temp.id('c'), pg_temp.id('w_lift'),
    ((pg_temp.d() - 40) + time '09:00') at time zone public.tenant_tz(pg_temp.id('t')))), 'err:23514:Cannot check in: a banning order is in force');
  perform pg_temp.expect('U29b reopening his closed visit of 40 days ago is refused', pg_temp.try(format(
    'update public.client_attendance set check_out = null where id = %L', pg_temp.id('att_lou40'))),
    'err:23514:Cannot check in: a banning order is in force');
  -- Una, banned today during last night's visit: one save that checks her out and corrects her check-in adds no day
  perform pg_temp.expect('U30 closing Una''s visit and correcting its check-in in one save goes through', pg_temp.try(format(
    'update public.client_attendance set check_in = check_in + interval ''5 minutes'', check_out = now() where id = %L',
    pg_temp.id('att_one'))), 'rows:1');
end $$;

-- ---- R: shift re-dates (Q35D) ------------------------------------------------------------------------------------
do $$
begin
  perform pg_temp.expect('R1 re-dating the two-worker shift to 4 days ago, a day Mo (attendance on it) is barred and Cal (rostered) is not, is refused', pg_temp.try(format(
    'update public.client_shifts set shift_date = %L where id = %L', pg_temp.d() - 4, pg_temp.id('s_two'))),
    'err:23514:Cannot move this shift: a banning order is in force');
  perform pg_temp.expect('R2 re-dating it to 7 days ago, clear for both, goes through', pg_temp.try(format(
    'update public.client_shifts set shift_date = %L where id = %L', pg_temp.d() - 7, pg_temp.id('s_two'))), 'rows:1');
  perform pg_temp.check('R2b and its three records now cover that day',
                        (select count(*) from public.client_attendance a, public.client_shifts s,
                                lateral public._attendance_covered_days(s.shift_date, a.check_in, a.check_out, a.tenant_id) c
                          where a.shift_id = pg_temp.id('s_two') and s.id = a.shift_id
                            and c.first_day = pg_temp.d() - 7 and c.last_day = pg_temp.d() - 7) = 3);
  perform pg_temp.check('R2c Mo''s id sorts after Ada''s (R1 judges every record, not the first)',
                        pg_temp.id('w_ada') < pg_temp.id('w_multi'));
  perform pg_temp.expect('R8 re-dating a shift to 7 days ago, a clear day, goes through though Mo''s record on it (8 to 4 days ago) covers barred days: it adds none', pg_temp.try(format(
    'update public.client_shifts set shift_date = %L where id = %L', pg_temp.d() - 7, pg_temp.id('s_four'))), 'rows:1');
  perform pg_temp.expect('R3 re-dating it to 15 days ago, a day Mo is barred, is refused though his record stays on its check-in day', pg_temp.try(format(
    'update public.client_shifts set shift_date = %L where id = %L', pg_temp.d() - 15, pg_temp.id('s_two'))),
    'err:23514:Cannot move this shift: a banning order is in force');
  perform pg_temp.expect('R5 re-dating the shift of three days ago to 7 days ago, clear for both, is refused: Mo''s record now covers its check-in day (5 days ago, barred)', pg_temp.try(format(
    'update public.client_shifts set shift_date = %L where id = %L', pg_temp.d() - 7, pg_temp.id('s_three'))),
    'err:23514:Cannot move this shift: a banning order is in force');
  perform pg_temp.expect('R6 re-dating a shift with no one rostered to 4 days ago, a day Mo (attendance on it) is barred, is refused', pg_temp.try(format(
    'update public.client_shifts set shift_date = %L where id = %L', pg_temp.d() - 4, pg_temp.id('s_none'))),
    'err:23514:Cannot move this shift: a banning order is in force');
  perform pg_temp.expect('R7 re-dating Rex''s shift from tomorrow to 40 days ago, a clear day, is refused: his visit, open since then, would cover his order period through today', pg_temp.try(format(
    'update public.client_shifts set shift_date = %L where id = %L', pg_temp.d() - 40, pg_temp.id('s_rex_t'))),
    'err:23514:Cannot move this shift: a banning order is in force');
  -- the rostered worker of a booking is judged by the screening gate, as before
  perform pg_temp.expect('R4 re-dating Yan''s booking onto yesterday, a day she is barred, is refused', pg_temp.try(format(
    'update public.client_shifts set shift_date = %L where id = %L', pg_temp.d() - 1, pg_temp.id('s_yb'))),
    'err:23514:Cannot roster this worker: a banning order is in force');
end $$;

-- T15: Bo's own login, posting a check-in with yesterday's device time (the server stamps its own time first, and the
-- banning order trigger, after the clock triggers since Q35C, judges that)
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

-- ---- O: offers (Q35B) --------------------------------------------------------------------------------------------
do $$
declare v jsonb; v_emp uuid;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', pg_temp.id('mgr'), 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  begin
    v := public.broadcast_shift_offer(pg_temp.id('s_y2'), array[pg_temp.id('w_ban'), pg_temp.id('w_clean')]);
  exception when others then
    v := jsonb_build_object('error', sqlerrm);
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('request.jwt.claims', null, true);
  perform pg_temp.check('O1 a broadcast of yesterday''s shift holds back the worker banned today',
                        (v->>'held_back_banned') = '1' and (v->>'offered') = '1', coalesce(v::text, 'null'));
  perform pg_temp.expect('O4 pointing Cal''s pending offer at the worker banned today is refused', pg_temp.try(format(
    'update public.shift_offers set offered_to_employee_id = %L where shift_id = %L and offered_to_employee_id = %L and status = ''pending''',
    pg_temp.id('w_ban'), pg_temp.id('s_y2'), pg_temp.id('w_clean'))), 'err:23514:Cannot offer this shift: a banning order is in force');
  begin
    v_emp := public._mportal_offer_next(pg_temp.id('s_y3'), pg_temp.id('mgr'));
  exception when others then
    v_emp := null;
    perform pg_temp.check('O2b the client portal''s re-offer did not fail', false, sqlerrm);
  end;
  perform pg_temp.check('O2 the client portal''s re-offer of yesterday''s shift picks the clean worker',
                        v_emp is not distinct from pg_temp.id('w_clean'), coalesce(v_emp::text, 'null'));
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

-- ---- P: the patches of both migrations, in order -------------------------------------------------------------------
create temp table bg_patch (ord int primary key, label text, sig text, old text, new text, final boolean, orig boolean) on commit drop;
insert into bg_patch values
      (1, 'Q35-1', 'public.worker_mobile_check_in(text,uuid,double precision,double precision)',
             'public.worker_compliance_gap(_session.employee_id, current_date)',
             'public.worker_compliance_gap(_session.employee_id, null)', true, true),
      (2, 'Q35-2', 'public.worker_mobile_get_alerts(text)',
             'public.worker_compliance_gap(_session.employee_id, current_date)',
             'public.worker_compliance_gap(_session.employee_id, null)', true, true),
      (3, 'Q35-3', 'public.worker_capacity_week(date)',
             'public.worker_compliance_gap(e.id, greatest(v_mon, current_date))',
             'public.worker_compliance_gap(e.id, greatest(v_mon, (now() at time zone public.tenant_tz(v_tenant))::date))', true, true),
      (4, 'Q35-4', 'public.tg_shift_screening_gate()',
             'public.worker_compliance_gap(new.employee_id, coalesce(new.shift_date, current_date))',
             'public.worker_compliance_gap(new.employee_id, new.shift_date)', true, true),
      (5, 'Q35-5', 'public.tg_sil_coverage_screening_gate()',
             'public.worker_compliance_gap(new.employee_id, coalesce(new.shift_date, current_date))',
             'public.worker_compliance_gap(new.employee_id, new.shift_date)', true, true),
      (6, 'Q35-6', 'public.tg_shift_offers_banning_order()',
             'public._banning_order_gap(new.offered_to_employee_id, coalesce(v_day, current_date))',
             'public._banning_order_gap(new.offered_to_employee_id, v_day)', false, true),
      (7, 'Q35-7', 'public.tg_shift_start_banning_order()',
             'public._banning_order_gap(new.employee_id, coalesce(new.shift_date, current_date))',
             E'public._banning_order_gap(new.employee_id, case when new.status = ''in_progress'' then greatest(new.shift_date, (now() at time zone public.tenant_tz(new.tenant_id))::date) else new.shift_date end)', true, true),
      (8, 'Q35-8', 'public.tg_attendance_banning_order()',
             E'  if new.employee_id is null then return new; end if;\n  select s.shift_date into v_day from public.client_shifts s where s.id = new.shift_id;\n  v_day := coalesce(v_day, (coalesce(new.check_in, now()) at time zone public.tenant_tz(new.tenant_id))::date);',
             E'  if new.employee_id is null then return new; end if;\n  -- a check-out alone is never refused: a worker banned mid-visit can still leave (Q35)\n  if tg_op = ''UPDATE'' and new.check_out is not null and new.employee_id is not distinct from old.employee_id\n     and new.shift_id is not distinct from old.shift_id and new.check_in is not distinct from old.check_in then\n    return new;\n  end if;\n  select s.shift_date into v_day from public.client_shifts s where s.id = new.shift_id;\n  -- an open record is judged as now, whatever time it carries (a worker''s own check-in is stamped with the server''s\n  -- time only after this trigger); a closed one, entered afterwards, on the later of the shift''s day and its\n  -- check-in''s day where the organisation is (Q35)\n  v_day := greatest(v_day, ((case when new.check_out is null then now() else coalesce(new.check_in, now()) end)\n                            at time zone public.tenant_tz(new.tenant_id))::date);', false, true),
      (9, 'Q35B-1', 'public.tg_attendance_banning_order()',
             E'declare v_day date; v_reason text;',
             E'declare v_day date; v_old_day date; v_reason text;', false, true),
      (10, 'Q35B-2', 'public.tg_attendance_banning_order()',
             E'  if new.employee_id is null then return new; end if;\n  -- a check-out alone is never refused: a worker banned mid-visit can still leave (Q35)\n  if tg_op = ''UPDATE'' and new.check_out is not null and new.employee_id is not distinct from old.employee_id\n     and new.shift_id is not distinct from old.shift_id and new.check_in is not distinct from old.check_in then\n    return new;\n  end if;\n  select s.shift_date into v_day from public.client_shifts s where s.id = new.shift_id;\n  -- an open record is judged as now, whatever time it carries (a worker''s own check-in is stamped with the server''s\n  -- time only after this trigger); a closed one, entered afterwards, on the later of the shift''s day and its\n  -- check-in''s day where the organisation is (Q35)\n  v_day := greatest(v_day, ((case when new.check_out is null then now() else coalesce(new.check_in, now()) end)\n                            at time zone public.tenant_tz(new.tenant_id))::date);\n  v_reason := public._banning_order_gap(new.employee_id, v_day);\n  if v_reason is not null then\n    raise exception ''Cannot check in: % (no role may override)'', v_reason using errcode = ''23514'';\n  end if;\n',
             E'  if new.employee_id is null then return new; end if;\n  select s.shift_date into v_day from public.client_shifts s where s.id = new.shift_id;\n  -- the support''s own day: the later of the shift''s day and the check-in''s day where the organisation is (Q35)\n  v_day := greatest(v_day, (coalesce(new.check_in, now()) at time zone public.tenant_tz(new.tenant_id))::date);\n  if tg_op = ''UPDATE'' and new.employee_id is not distinct from old.employee_id and new.shift_id is not distinct from old.shift_id then\n    -- a check-out goes through: a worker banned mid-visit can still leave, whatever the register says now (Q35B)\n    if old.check_out is null and new.check_out is not null and new.check_in is not distinct from old.check_in then\n      return new;\n    end if;\n    -- a correction of the times is refused only when it moves the record from a day no banning order covered onto one\n    -- an order covers, both days being the support''s own (Q35B); a reopened record is judged below as a check-in now\n    if not (old.check_out is not null and new.check_out is null) then\n      select s.shift_date into v_old_day from public.client_shifts s where s.id = old.shift_id;\n      v_old_day := greatest(v_old_day, (coalesce(old.check_in, now()) at time zone public.tenant_tz(old.tenant_id))::date);\n      v_reason := public._banning_order_gap(new.employee_id, v_day);\n      if v_reason is null or public._banning_order_gap(old.employee_id, v_old_day) is not null then\n        return new;\n      end if;\n      raise exception ''Cannot record this attendance: % (no role may override)'', v_reason using errcode = ''23514'';\n    end if;\n  end if;\n  -- a record still open is a check-in now: judged on today and on its own day (a worker''s own check-in carries the\n  -- device''s time until a later trigger stamps the server''s; an open record entered with a past time is judged on that\n  -- day too); a closed one, entered afterwards, on its own day (Q35, Q35B)\n  if new.check_out is null then\n    v_reason := coalesce(public._banning_order_gap(new.employee_id, (now() at time zone public.tenant_tz(new.tenant_id))::date),\n                         public._banning_order_gap(new.employee_id, v_day));\n  else\n    v_reason := public._banning_order_gap(new.employee_id, v_day);\n  end if;\n  if v_reason is not null then\n    raise exception ''Cannot check in: % (no role may override)'', v_reason using errcode = ''23514'';\n  end if;\n', false, true),
      (11, 'Q35B-3', 'public.tg_shift_offers_banning_order()',
             E'public._banning_order_gap(new.offered_to_employee_id, v_day)',
             E'coalesce(public._banning_order_gap(new.offered_to_employee_id, v_day), public._banning_order_gap(new.offered_to_employee_id, (now() at time zone public.tenant_tz(new.tenant_id))::date))', true, false),
      (12, 'Q35B-4', 'public.broadcast_shift_offer(uuid,uuid[],text,timestamp with time zone)',
             E'if public._banning_order_gap(e, s.shift_date) is not null then v_banned := v_banned + 1; continue; end if;',
             E'if coalesce(public._banning_order_gap(e, s.shift_date), public._banning_order_gap(e, (now() at time zone public.tenant_tz(v_tenant))::date)) is not null then v_banned := v_banned + 1; continue; end if;', true, true),
      (13, 'Q35B-5', 'public._mportal_offer_next(uuid,uuid)',
             E'coalesce(public.worker_compliance_gap(e.id, s.shift_date), public._platform_offer_gap(e.id, s.id)) is null',
             E'coalesce(public.worker_compliance_gap(e.id, s.shift_date), public.worker_compliance_gap(e.id, greatest(s.shift_date, (now() at time zone public.tenant_tz(s.tenant_id))::date)), public._platform_offer_gap(e.id, s.id)) is null', true, true),
      (14, 'Q35B-6', 'public.tg_shift_start_banning_order()',
             E'          or (new.status = ''completed'' and coalesce(old.status, '''') not in (''in_progress'', ''completed''))) then\n',
             E'          or (new.status = ''completed'' and coalesce(old.status, '''') not in (''in_progress'', ''completed''))\n          or new.shift_date is distinct from old.shift_date) then\n', true, true),
      (15, 'Q35B-7', 'public.tg_shift_start_banning_order()',
             E'public._banning_order_gap(new.employee_id, case when new.status = ''in_progress'' then greatest(new.shift_date, (now() at time zone public.tenant_tz(new.tenant_id))::date) else new.shift_date end)',
             E'coalesce(public._banning_order_gap(new.employee_id, case when new.status = ''in_progress'' then greatest(new.shift_date, (now() at time zone public.tenant_tz(new.tenant_id))::date) else new.shift_date end),\n                                 case when tg_op = ''UPDATE'' and new.shift_date is distinct from old.shift_date\n                                      then public._banning_order_gap(new.employee_id, new.shift_date) end)', true, false),
      (16, 'Q35C-1', 'public.tg_attendance_banning_order()',
             E'declare v_day date; v_old_day date; v_reason text;',
             E'declare v_day date; v_old_day date; v_end date; v_old_end date; v_barred date; v_reason text;', true, true),
      (17, 'Q35C-2', 'public.tg_attendance_banning_order()',
             E'  if new.employee_id is null then return new; end if;\n  select s.shift_date into v_day from public.client_shifts s where s.id = new.shift_id;\n  -- the support''s own day: the later of the shift''s day and the check-in''s day where the organisation is (Q35)\n  v_day := greatest(v_day, (coalesce(new.check_in, now()) at time zone public.tenant_tz(new.tenant_id))::date);\n  if tg_op = ''UPDATE'' and new.employee_id is not distinct from old.employee_id and new.shift_id is not distinct from old.shift_id then\n    -- a check-out goes through: a worker banned mid-visit can still leave, whatever the register says now (Q35B)\n    if old.check_out is null and new.check_out is not null and new.check_in is not distinct from old.check_in then\n      return new;\n    end if;\n    -- a correction of the times is refused only when it moves the record from a day no banning order covered onto one\n    -- an order covers, both days being the support''s own (Q35B); a reopened record is judged below as a check-in now\n    if not (old.check_out is not null and new.check_out is null) then\n      select s.shift_date into v_old_day from public.client_shifts s where s.id = old.shift_id;\n      v_old_day := greatest(v_old_day, (coalesce(old.check_in, now()) at time zone public.tenant_tz(old.tenant_id))::date);\n      v_reason := public._banning_order_gap(new.employee_id, v_day);\n      if v_reason is null or public._banning_order_gap(old.employee_id, v_old_day) is not null then\n        return new;\n      end if;\n      raise exception ''Cannot record this attendance: % (no role may override)'', v_reason using errcode = ''23514'';\n    end if;\n  end if;\n  -- a record still open is a check-in now: judged on today and on its own day (a worker''s own check-in carries the\n  -- device''s time until a later trigger stamps the server''s; an open record entered with a past time is judged on that\n  -- day too); a closed one, entered afterwards, on its own day (Q35, Q35B)\n  if new.check_out is null then\n    v_reason := coalesce(public._banning_order_gap(new.employee_id, (now() at time zone public.tenant_tz(new.tenant_id))::date),\n                         public._banning_order_gap(new.employee_id, v_day));\n  else\n    v_reason := public._banning_order_gap(new.employee_id, v_day);\n  end if;\n  if v_reason is not null then\n    raise exception ''Cannot check in: % (no role may override)'', v_reason using errcode = ''23514'';\n  end if;\n',
             E'  if new.employee_id is null then return new; end if;\n  -- The days a record covers run from its own day (the later of its shift''s day and its check-in''s day where the\n  -- organisation is) to its check-out''s day, or are just its own day while it is open. A check-out of an open record\n  -- that leaves its check-in alone and is not in the future always goes through. An insert, a reopen, or a change of\n  -- worker or shift is refused if the worker is barred on any day the record covers or, while it is open, today. A\n  -- correction or extension is refused if it adds to the days the record covers any day on which the worker is barred\n  -- (Q35C).\n  select s.shift_date into v_day from public.client_shifts s where s.id = new.shift_id;\n  v_day := greatest(v_day, (coalesce(new.check_in, now()) at time zone public.tenant_tz(new.tenant_id))::date);\n  v_end := case when new.check_out is null then v_day\n                else greatest(v_day, (new.check_out at time zone public.tenant_tz(new.tenant_id))::date) end;\n  if tg_op = ''UPDATE'' and new.employee_id is not distinct from old.employee_id and new.shift_id is not distinct from old.shift_id\n     and not (old.check_out is not null and new.check_out is null) then\n    if old.check_out is null and new.check_out is not null and new.check_in is not distinct from old.check_in\n       and new.check_out <= now() + interval ''5 minutes'' then\n      return new;\n    end if;\n    select s.shift_date into v_old_day from public.client_shifts s where s.id = old.shift_id;\n    v_old_day := greatest(v_old_day, (coalesce(old.check_in, now()) at time zone public.tenant_tz(old.tenant_id))::date);\n    v_old_end := case when old.check_out is null then v_old_day\n                      else greatest(v_old_day, (old.check_out at time zone public.tenant_tz(old.tenant_id))::date) end;\n    -- the days it adds: those before the old own day, and those after the old last day\n    v_barred := coalesce(case when v_day < v_old_day\n                              then public._banning_order_last_barred_day(new.employee_id, v_day, least(v_end, v_old_day - 1)) end,\n                         case when v_end > v_old_end\n                              then public._banning_order_last_barred_day(new.employee_id, greatest(v_day, v_old_end + 1), v_end) end);\n    if v_barred is null then\n      return new;\n    end if;\n    raise exception ''Cannot record this attendance: % (no role may override)'', public._banning_order_gap(new.employee_id, v_barred)\n      using errcode = ''23514'';\n  end if;\n  v_barred := public._banning_order_last_barred_day(new.employee_id, v_day, v_end);\n  v_reason := case when v_barred is not null then public._banning_order_gap(new.employee_id, v_barred) end;\n  if new.check_out is null then\n    v_reason := coalesce(public._banning_order_gap(new.employee_id, (now() at time zone public.tenant_tz(new.tenant_id))::date),\n                         v_reason);\n  end if;\n  if v_reason is not null then\n    raise exception ''Cannot check in: % (no role may override)'', v_reason using errcode = ''23514'';\n  end if;\n', false, true),
      (18, 'Q35C-3', 'public.tg_shift_start_banning_order()',
             E'coalesce(public._banning_order_gap(new.employee_id, case when new.status = ''in_progress'' then greatest(new.shift_date, (now() at time zone public.tenant_tz(new.tenant_id))::date) else new.shift_date end),\n                                 case when tg_op = ''UPDATE'' and new.shift_date is distinct from old.shift_date\n                                      then public._banning_order_gap(new.employee_id, new.shift_date) end)',
             E'case when tg_op = ''UPDATE'' and new.shift_date is distinct from old.shift_date\n                     and new.status is not distinct from old.status and new.employee_id is not distinct from old.employee_id\n                then public._banning_order_gap(new.employee_id, new.shift_date)\n                else coalesce(public._banning_order_gap(new.employee_id, case when new.status = ''in_progress'' then greatest(new.shift_date, (now() at time zone public.tenant_tz(new.tenant_id))::date) else new.shift_date end),\n                                 case when tg_op = ''UPDATE'' and new.shift_date is distinct from old.shift_date\n                                      then public._banning_order_gap(new.employee_id, new.shift_date) end) end', true, false),
      (19, 'Q35D-1', 'public.tg_attendance_banning_order()',
             E'  if new.employee_id is null then return new; end if;\n  -- The days a record covers run from its own day (the later of its shift''s day and its check-in''s day where the\n  -- organisation is) to its check-out''s day, or are just its own day while it is open. A check-out of an open record\n  -- that leaves its check-in alone and is not in the future always goes through. An insert, a reopen, or a change of\n  -- worker or shift is refused if the worker is barred on any day the record covers or, while it is open, today. A\n  -- correction or extension is refused if it adds to the days the record covers any day on which the worker is barred\n  -- (Q35C).\n  select s.shift_date into v_day from public.client_shifts s where s.id = new.shift_id;\n  v_day := greatest(v_day, (coalesce(new.check_in, now()) at time zone public.tenant_tz(new.tenant_id))::date);\n  v_end := case when new.check_out is null then v_day\n                else greatest(v_day, (new.check_out at time zone public.tenant_tz(new.tenant_id))::date) end;\n  if tg_op = ''UPDATE'' and new.employee_id is not distinct from old.employee_id and new.shift_id is not distinct from old.shift_id\n     and not (old.check_out is not null and new.check_out is null) then\n    if old.check_out is null and new.check_out is not null and new.check_in is not distinct from old.check_in\n       and new.check_out <= now() + interval ''5 minutes'' then\n      return new;\n    end if;\n    select s.shift_date into v_old_day from public.client_shifts s where s.id = old.shift_id;\n    v_old_day := greatest(v_old_day, (coalesce(old.check_in, now()) at time zone public.tenant_tz(old.tenant_id))::date);\n    v_old_end := case when old.check_out is null then v_old_day\n                      else greatest(v_old_day, (old.check_out at time zone public.tenant_tz(old.tenant_id))::date) end;\n    -- the days it adds: those before the old own day, and those after the old last day\n    v_barred := coalesce(case when v_day < v_old_day\n                              then public._banning_order_last_barred_day(new.employee_id, v_day, least(v_end, v_old_day - 1)) end,\n                         case when v_end > v_old_end\n                              then public._banning_order_last_barred_day(new.employee_id, greatest(v_day, v_old_end + 1), v_end) end);\n    if v_barred is null then\n      return new;\n    end if;\n    raise exception ''Cannot record this attendance: % (no role may override)'', public._banning_order_gap(new.employee_id, v_barred)\n      using errcode = ''23514'';\n  end if;\n  v_barred := public._banning_order_last_barred_day(new.employee_id, v_day, v_end);\n  v_reason := case when v_barred is not null then public._banning_order_gap(new.employee_id, v_barred) end;\n  if new.check_out is null then\n    v_reason := coalesce(public._banning_order_gap(new.employee_id, (now() at time zone public.tenant_tz(new.tenant_id))::date),\n                         v_reason);\n  end if;\n  if v_reason is not null then\n    raise exception ''Cannot check in: % (no role may override)'', v_reason using errcode = ''23514'';\n  end if;\n',
             E'  if new.employee_id is null then return new; end if;\n  -- The days a record covers run from its own day (the later of its shift''s day and its check-in''s day where the\n  -- organisation is) to its check-out''s day, or, while it is open, from its own day through today\n  -- (_attendance_covered_days). A check-out of an open record that leaves its check-in alone and is not in the future\n  -- always goes through. An insert, a reopen, or a change of worker or shift is refused if the worker is barred on any\n  -- day the record covers or, while it is open, today. A correction or extension is refused if it adds to the days the\n  -- record covers any day on which the worker is barred (Q35C, Q35D).\n  select c.first_day, c.last_day into v_day, v_end\n    from public._attendance_covered_days((select s.shift_date from public.client_shifts s where s.id = new.shift_id),\n                                         new.check_in, new.check_out, new.tenant_id) c;\n  if tg_op = ''UPDATE'' and new.employee_id is not distinct from old.employee_id and new.shift_id is not distinct from old.shift_id\n     and not (old.check_out is not null and new.check_out is null) then\n    if old.check_out is null and new.check_out is not null and new.check_in is not distinct from old.check_in\n       and new.check_out <= now() + interval ''5 minutes'' then\n      return new;\n    end if;\n    select c.first_day, c.last_day into v_old_day, v_old_end\n      from public._attendance_covered_days((select s.shift_date from public.client_shifts s where s.id = old.shift_id),\n                                           old.check_in, old.check_out, old.tenant_id) c;\n    v_barred := public._banning_order_added_barred_day(new.employee_id, v_day, v_end, v_old_day, v_old_end);\n    if v_barred is null then\n      return new;\n    end if;\n    raise exception ''Cannot record this attendance: % (no role may override)'', public._banning_order_gap(new.employee_id, v_barred)\n      using errcode = ''23514'';\n  end if;\n  v_barred := public._banning_order_last_barred_day(new.employee_id, v_day, v_end);\n  v_reason := case when v_barred is not null then public._banning_order_gap(new.employee_id, v_barred) end;\n  if new.check_out is null then\n    v_reason := coalesce(public._banning_order_gap(new.employee_id, (now() at time zone public.tenant_tz(new.tenant_id))::date),\n                         v_reason);\n  end if;\n  if v_reason is not null then\n    raise exception ''Cannot check in: % (no role may override)'', v_reason using errcode = ''23514'';\n  end if;\n', true, true),
      (20, 'Q35D-2', 'public.tg_shift_start_banning_order()',
             E'declare v_reason text;\nbegin\n  if new.employee_id is null then return new; end if;\n',
             E'declare v_reason text; v_worker uuid; v_barred date;\nbegin\n  -- A re-dated shift is judged for every worker with attendance on it, not only its rostered worker: refused if that\n  -- worker is barred on the new day, as the rostered worker is, or if the move adds to the days their record covers a\n  -- day on which they are barred (Q35D).\n  if tg_op = ''UPDATE'' and new.shift_date is distinct from old.shift_date then\n    select x.employee_id, x.barred into v_worker, v_barred\n      from (select a.employee_id,\n                   coalesce(case when public._banning_order_gap(a.employee_id, new.shift_date) is not null then new.shift_date end,\n                            public._banning_order_added_barred_day(a.employee_id, n.first_day, n.last_day, o.first_day, o.last_day)) as barred\n              from public.client_attendance a\n             cross join lateral public._attendance_covered_days(new.shift_date, a.check_in, a.check_out, a.tenant_id) n\n             cross join lateral public._attendance_covered_days(old.shift_date, a.check_in, a.check_out, a.tenant_id) o\n             where a.shift_id = new.id and a.employee_id is not null) x\n     where x.barred is not null\n     order by x.employee_id\n     limit 1;\n    if v_barred is not null then\n      raise exception ''Cannot move this shift: % (no role may override)'', public._banning_order_gap(v_worker, v_barred)\n        using errcode = ''23514'';\n    end if;\n  end if;\n  if new.employee_id is null then return new; end if;\n', true, true);

do $$
declare f text; st record; d_now text; d text; d_again text; n int;
begin
  -- each final text once, each text replaced nowhere
  for st in select * from bg_patch order by ord loop
    d_now := replace(pg_get_functiondef(st.sig::regprocedure), E'\r\n', E'\n');
    if st.final then
      perform pg_temp.check('P ' || st.label || ' ' || st.sig || ' holds its new text once',
                            (length(d_now) - length(replace(d_now, st.new, ''))) / length(st.new) = 1);
    end if;
    if st.orig then
      perform pg_temp.check('P ' || st.label || 'b ' || st.sig || ' holds the text it replaced nowhere', strpos(d_now, st.old) = 0);
    end if;
  end loop;
  -- per function: undo its patches (last first), store that with CRLF, then both migrations' patches in order
  for f in select sig from bg_patch group by sig order by min(ord) loop
    d_now := replace(pg_get_functiondef(f::regprocedure), E'\r\n', E'\n');
    begin
      d := d_now;
      for st in select * from bg_patch where sig = f order by ord desc loop
        n := (length(d) - length(replace(d, st.new, ''))) / length(st.new);
        if n <> 1 then raise exception 'undo of % found its new text % times', st.label, n; end if;
        d := replace(d, st.new, st.old);
      end loop;
      execute replace(d, E'\n', E'\r\n');
      perform pg_temp.check('P ' || f || ' c: the CRLF copy of the old body is stored',
                            strpos(pg_get_functiondef(f::regprocedure), E'\r\n') > 0);
      for st in select * from bg_patch where sig = f order by ord loop
        perform pg_temp.patch(st.sig, st.old, st.new);
      end loop;
      d_again := pg_get_functiondef(f::regprocedure);
      perform pg_temp.check('P ' || f || ' d: the patches on a CRLF copy give the same definition', replace(d_again, E'\r\n', E'\n') = d_now);
      -- run again (the patches whose text survives: Q35-6 and Q35-8 are replaced by Q35B, and Q35's own migration run
      -- again after Q35B's stops with an error rather than change anything)
      for st in select * from bg_patch where sig = f and final order by ord loop
        perform pg_temp.patch(st.sig, st.old, st.new);
      end loop;
      perform pg_temp.check('P ' || f || ' e: run again, the patches change nothing', pg_get_functiondef(f::regprocedure) = d_again);
    exception when others then
      perform pg_temp.check('P ' || f || ' c-e: the patches re-run on a CRLF copy', false, sqlerrm);
    end;
  end loop;
end $$;

-- ---- H: _banning_order_last_barred_day ---------------------------------------------------------------------------
do $$
declare v text;
begin
  perform pg_temp.check('H1 Lou''s latest barred day over the last month is yesterday (his order lifted today)',
                        public._banning_order_last_barred_day(pg_temp.id('w_lift'), pg_temp.d() - 31, pg_temp.d() + 5) = pg_temp.d() - 1);
  perform pg_temp.check('H1b none before his order', public._banning_order_last_barred_day(pg_temp.id('w_lift'), pg_temp.d() - 60, pg_temp.d() - 31) is null);
  perform set_config('statement_timeout', '5s', true);
  v := pg_temp.try(format('select public._banning_order_last_barred_day(%L, %L, ''infinity''::date)', pg_temp.id('w_ban'), pg_temp.d() - 1));
  perform set_config('statement_timeout', '0', true);
  perform pg_temp.expect('H2 an endless span is answered at once', v, 'rows:1');
  begin
    perform set_config('statement_timeout', '5s', true);
    v := public._banning_order_last_barred_day(pg_temp.id('w_ban'), pg_temp.d() - 1, 'infinity'::date)::text;
    perform set_config('statement_timeout', '0', true);
  exception when others then
    perform set_config('statement_timeout', '0', true);
    v := 'err:' || sqlerrm;
  end;
  perform pg_temp.check('H2b and its latest barred day is the end of it', v = 'infinity', coalesce(v, 'null'));
  perform pg_temp.check('H3 Mo''s latest barred day over the last 25 days is today',
                        public._banning_order_last_barred_day(pg_temp.id('w_multi'), pg_temp.d() - 25, pg_temp.d()) = pg_temp.d());
  perform pg_temp.check('H3b and up to a week ago, the day before his clean check',
                        public._banning_order_last_barred_day(pg_temp.id('w_multi'), pg_temp.d() - 25, pg_temp.d() - 7) = pg_temp.d() - 11);
  -- _attendance_covered_days (Q35D)
  perform pg_temp.check('H4 an open record checked in three days ago covers those days through today',
                        (select c.first_day = pg_temp.d() - 3 and c.last_day = pg_temp.d()
                           from public._attendance_covered_days(null, ((pg_temp.d() - 3) + time '09:00') at time zone 'Etc/GMT-12',
                                                                null, pg_temp.id('t')) c));
  perform pg_temp.check('H4b a closed one covers its check-in''s day to its check-out''s',
                        (select c.first_day = pg_temp.d() - 3 and c.last_day = pg_temp.d() - 1
                           from public._attendance_covered_days(null, ((pg_temp.d() - 3) + time '09:00') at time zone 'Etc/GMT-12',
                                                                ((pg_temp.d() - 1) + time '10:00') at time zone 'Etc/GMT-12', pg_temp.id('t')) c));
  perform pg_temp.check('H4c a shift dated after the check-in starts it on the shift''s day',
                        (select c.first_day = pg_temp.d() - 2 and c.last_day = pg_temp.d() - 2
                           from public._attendance_covered_days(pg_temp.d() - 2, ((pg_temp.d() - 3) + time '09:00') at time zone 'Etc/GMT-12',
                                                                ((pg_temp.d() - 3) + time '10:00') at time zone 'Etc/GMT-12', pg_temp.id('t')) c));
  perform pg_temp.check('H4f a check-in after the shift''s day starts it on the check-in''s day',
                        (select c.first_day = pg_temp.d() - 1 and c.last_day = pg_temp.d() - 1
                           from public._attendance_covered_days(pg_temp.d() - 3, ((pg_temp.d() - 1) + time '09:00') at time zone 'Etc/GMT-12',
                                                                ((pg_temp.d() - 1) + time '10:00') at time zone 'Etc/GMT-12', pg_temp.id('t')) c));
  perform pg_temp.check('H4d an open record checked in two days ahead covers that day only',
                        (select c.first_day = pg_temp.d() + 2 and c.last_day = pg_temp.d() + 2
                           from public._attendance_covered_days(null, ((pg_temp.d() + 2) + time '09:00') at time zone 'Etc/GMT-12',
                                                                null, pg_temp.id('t')) c));
  perform pg_temp.check('H4e the days are the organisation''s: 23:30 there yesterday is yesterday',
                        (select c.first_day = pg_temp.d() - 1 and c.last_day = pg_temp.d() - 1
                           from public._attendance_covered_days(null, ((pg_temp.d() - 1) + time '23:30') at time zone 'Etc/GMT-12',
                                                                ((pg_temp.d() - 1) + time '23:45') at time zone 'Etc/GMT-12', pg_temp.id('t')) c));
  -- _banning_order_added_barred_day (Q35D), on Mo: orders 20 and 5 days ago, a clean check 10 days ago
  perform pg_temp.check('H5 stretched back from 8 days ago to 25, the latest barred day it adds is 11 days ago',
                        public._banning_order_added_barred_day(pg_temp.id('w_multi'), pg_temp.d() - 25, pg_temp.d() - 6,
                                                               pg_temp.d() - 8, pg_temp.d() - 6) = pg_temp.d() - 11);
  perform pg_temp.check('H5b stretched on from 6 days ago to today, it adds today',
                        public._banning_order_added_barred_day(pg_temp.id('w_multi'), pg_temp.d() - 8, pg_temp.d(),
                                                               pg_temp.d() - 8, pg_temp.d() - 6) = pg_temp.d());
  perform pg_temp.check('H5c a shrink adds none',
                        public._banning_order_added_barred_day(pg_temp.id('w_multi'), pg_temp.d() - 6, pg_temp.d() - 6,
                                                               pg_temp.d() - 8, pg_temp.d()) is null);
  perform pg_temp.check('H5e moved from 8 days ago back to 25, over his first order, it adds only that clear day',
                        public._banning_order_added_barred_day(pg_temp.id('w_multi'), pg_temp.d() - 25, pg_temp.d() - 25,
                                                               pg_temp.d() - 8, pg_temp.d() - 8) is null);
  perform pg_temp.check('H5f moved from 25 days ago on to 8, it adds only that clear day',
                        public._banning_order_added_barred_day(pg_temp.id('w_multi'), pg_temp.d() - 8, pg_temp.d() - 8,
                                                               pg_temp.d() - 25, pg_temp.d() - 25) is null);
  perform pg_temp.check('H5d clear days added next to the old ones add none',
                        public._banning_order_added_barred_day(pg_temp.id('w_multi'), pg_temp.d() - 10, pg_temp.d() - 6,
                                                               pg_temp.d() - 8, pg_temp.d() - 6) is null);
end $$;

-- ---- S: catalogue -------------------------------------------------------------------------------------------------
do $$
declare f text;
begin
  foreach f in array array['public._employee_today(uuid)', 'public._banning_order_last_barred_day(uuid,date,date)',
                           'public._attendance_covered_days(date,timestamptz,timestamptz,uuid)',
                           'public._banning_order_added_barred_day(uuid,date,date,date,date)',
                           'public._banning_order_gap(uuid,date)', 'public.worker_compliance_gap(uuid,date)'] loop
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
  perform pg_temp.check('S6b _banning_order_last_barred_day is not SECURITY DEFINER',
                        not (select p.prosecdef from pg_proc p where p.oid = 'public._banning_order_last_barred_day(uuid,date,date)'::regprocedure));
  perform pg_temp.check('S6c _attendance_covered_days is not SECURITY DEFINER',
                        not (select p.prosecdef from pg_proc p where p.oid = 'public._attendance_covered_days(date,timestamptz,timestamptz,uuid)'::regprocedure));
  perform pg_temp.check('S6d _banning_order_added_barred_day is not SECURITY DEFINER',
                        not (select p.prosecdef from pg_proc p where p.oid = 'public._banning_order_added_barred_day(uuid,date,date,date,date)'::regprocedure));
  -- BEFORE row triggers fire in name order: the gate comes after every one that sets the times, worker or shift
  perform pg_temp.check('S7 the attendance banning order trigger is named attendance_clocked_banning_order, the old name gone',
                        exists (select 1 from pg_trigger t where t.tgrelid = 'public.client_attendance'::regclass
                                   and t.tgname = 'attendance_clocked_banning_order'
                                   and t.tgfoid = 'public.tg_attendance_banning_order()'::regprocedure)
                        and not exists (select 1 from pg_trigger t where t.tgrelid = 'public.client_attendance'::regclass
                                           and t.tgname = 'attendance_banning_order'));
  perform pg_temp.check('S8 it sorts after every BEFORE row trigger that sets check_in, check_out, shift_id or employee_id',
                        not exists (select 1 from pg_trigger t join pg_proc p on p.oid = t.tgfoid
                                     where t.tgrelid = 'public.client_attendance'::regclass and not t.tgisinternal
                                       and t.tgtype & 3 = 3   -- row level, before
                                       and p.prosrc ~* 'new\.(check_in|check_out|shift_id|employee_id)\s*:='
                                       and t.tgname >= (select g.tgname from pg_trigger g
                                                         where g.tgrelid = 'public.client_attendance'::regclass
                                                           and g.tgfoid = 'public.tg_attendance_banning_order()'::regprocedure))
                        and (select count(*) from pg_trigger t join pg_proc p on p.oid = t.tgfoid
                              where t.tgrelid = 'public.client_attendance'::regclass and not t.tgisinternal and t.tgtype & 3 = 3
                                and p.prosrc ~* 'new\.(check_in|check_out|shift_id|employee_id)\s*:=') >= 2,
                        (select string_agg(t.tgname, ',' order by t.tgname) from pg_trigger t
                          where t.tgrelid = 'public.client_attendance'::regclass and not t.tgisinternal and t.tgtype & 3 = 3));
end $$;

-- ---- result -------------------------------------------------------------------------------------------------------
do $$
declare fails text := ''; r record; n int;
begin
  for r in select msg from bg_fail loop
    fails := fails || coalesce(r.msg || ' ', '[banning_gap_organisation_day_regression.sql: failure (message had a NULL part)]');
  end loop;
  select count(*) into n from bg_res;
  if n < 211 then
    fails := fails || coalesce('[only ' || n || ' probes ran]', '[banning_gap_organisation_day_regression.sql: probe count (message had a NULL part)]');
  end if;
  if fails is distinct from '' then
    raise exception 'banning gap organisation day regression FAILED: %', coalesce(fails, '[banning_gap_organisation_day_regression.sql: NULL failure list]');
  end if;
  raise notice 'banning gap organisation day regression PASS (% probes)', n;
end $$;

rollback;

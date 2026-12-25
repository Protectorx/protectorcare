-- 20261223140000_missed_checkin_alerts_and_sick_call_cover: missed and late check-in alerts, sick calls and the
-- manager-approved cover offers. Runs in CI against a database built from migrations; everything is rolled back.
--
-- Pins:
--   G  the grace period setting: default 15 minutes, clamped to 1..240, off when the organisation switches it off
--   M  the sweep raises one missed_checkin alert for a rostered shift not checked in once the grace period has
--      passed, read in the organisation's own timezone; not before, not for a checked-in, unassigned, cancelled,
--      back-entered (created after its start) or day-old shift, not where the organisation turned it off; once per
--      shift even after the alert is resolved; an alert row written beforehand does not stop it (the log does)
--   N  the alert tells that organisation's managers and the worker, and no other organisation's managers
--   L  a check-in after the alert closes it with how late it was, and tells the managers once
--   W  a worker cannot change an alert, and adds only a geofence alert; a manager still resolves one
--   S  who may report a sick call (the shift's worker signed in or in the app, or the office) and what it does: the
--      shift is released, an alert is raised, the managers are told, a missed check-in is answered; refusals for
--      someone else's shift, another organisation, a viewer, a bad kind, a long reason, an ended or started shift
--   R  who reads sick calls (staff and office readers of the organisation, not workers: a sick call names who else
--      was offered the shift) and that nobody writes them or the missed check-in log directly
--   A  approving cover: staff of the organisation only, never the worker who called in, only that organisation's
--      workers; the offers go out through broadcast_shift_offer; an accept covers the sick call and closes its
--      alert; a cancelled shift or an office assignment closes it too; a closed one cannot be approved again
--   C  after cover: a replacement put on the shift is alerted when they do not check in, but a worker who has just
--      accepted the shift from an offer has the grace period from when they accepted it
--   Z  a shift whose subcontractor comes from its worker: released, its authorisation resets; filled by a worker of
--      the same provider it waits for re-authorisation (nothing is put back); from another provider it just stays
--      reset; a rejection made while it was vacant stands
--   X  a sick call cancels open swap requests on the shift and tells the other worker
--   E  a sick call on a shift that has ended cannot be approved, and the sweep closes it
-- The organisations' clocks are pinned (Q30): each tenant's timezone is the whole-hour zone in which it is now midday
-- (A: 12:00-12:59, or 15:00-15:59 where that zone would be within two hours of UTC; B: three hours earlier or later).
-- The fixtures are built from the local date and time ("yesterday 09:00", "20 minutes ago", "the same day"), so they
-- mean the same whatever hour the suite runs. Run with a real Sydney tenant, this suite failed before 09:00 Sydney
-- time: s5 and s9, "yesterday 09:00", were then inside the sweep's 24-hour look-back and rightly alerted.
-- Also in M and L: approved and confirmed shifts are alerted too; a check-in recorded without its shift (the Attendance
-- tab) counts, before the alert and after it, but only within that shift's check-in window (a split shift's morning
-- check-in does not cover the afternoon); a check-in that was on time but recorded after the alert says so.

\set ON_ERROR_STOP on
begin;

create temp table mc_ids (k text primary key, v uuid) on commit drop;
create temp table mc_tok (k text primary key, v text) on commit drop;

create function pg_temp.mc(k text) returns uuid language sql stable as $f$ select v from mc_ids where mc_ids.k = $1 $f$;
create function pg_temp.mt(k text) returns text language sql stable as $f$ select v from mc_tok where mc_tok.k = $1 $f$;

-- runs p_sql as a signed-in user (as anon when p_uid is null): 'ok:<first column>' or 'err:<message>'
create function pg_temp.mc_as(p_uid uuid, p_sql text) returns text
language plpgsql as $f$
declare v text;
begin
  if p_uid is null then
    perform set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
    perform set_config('role', 'anon', true);
  else
    perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
    perform set_config('role', 'authenticated', true);
  end if;
  begin
    execute p_sql into v;
    v := 'ok:' || coalesce(v, '');
  exception when others then
    v := 'err:' || sqlerrm;
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('request.jwt.claims', null, true);
  return coalesce(v, 'err:<null>');
end $f$;

-- '' when equal, else the failure message
create function pg_temp.mc_eq(p_label text, p_got text, p_expected text) returns text
language sql immutable as $f$
  select case when p_got is not distinct from p_expected then ''
              else format('[%s: got %s, expected %s] ', p_label, coalesce(p_got, '<null>'), coalesce(p_expected, '<null>')) end
$f$;

-- '' when p_got matches the regular expression, else the failure message
create function pg_temp.mc_re(p_label text, p_got text, p_re text) returns text
language sql immutable as $f$
  select case when coalesce(p_got, '') ~ p_re then ''
              else format('[%s: got %s, expected to match %s] ', p_label, coalesce(p_got, '<null>'), p_re) end
$f$;

-- a scheduled shift for its own client (so shifts at the same time never meet the client overlap rule)
create function pg_temp.mc_shift(p_key text, p_tenant uuid, p_emp uuid, p_start timestamp, p_minutes int,
                                 p_created timestamptz, p_status text default 'scheduled', p_client uuid default null) returns uuid
language plpgsql as $f$
declare v_c uuid := p_client; v_s uuid;
begin
  if v_c is null then
    insert into public.clients (tenant_id, name) values (p_tenant, 'Client ' || p_key) returning id into v_c;
  end if;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, created_at)
  values (p_tenant, v_c, p_emp, p_start::date, p_start::time, (p_start + make_interval(mins => p_minutes))::time,
          p_status, p_created)
  returning id into v_s;
  insert into mc_ids values (p_key, v_s), ('c_' || p_key, v_c);
  return v_s;
end $f$;

-- fixtures, written as the owner with triggers off
do $$
declare
  tA uuid := gen_random_uuid(); tB uuid := gen_random_uuid(); k text; v_tok text; v_tok_client uuid;
  nA timestamp; nB timestamp; old timestamptz := now() - interval '3 days';
  -- the pinned clocks (see the header): offsets from UTC in hours, and the Etc zones for them (Etc/GMT-10 is UTC+10)
  h int := extract(hour from now() at time zone 'UTC')::int;
  oA int := 12 - h;
  oB int;
begin
  if abs(oA) < 2 then oA := oA + 3; end if;          -- keep A's clock well away from UTC, for the timezone checks
  oB := case when oA >= -9 then oA - 3 else oA + 3 end;
  set local session_replication_role = replica;
  insert into mc_ids values ('tA', tA), ('tB', tB);
  insert into public.tenants (id, name, slug, timezone) values
    (tA, 'MC Care', 'mc-a-' || substr(md5(random()::text), 1, 10),
     'Etc/GMT' || case when oA > 0 then '-' || oA when oA < 0 then '+' || -oA else '' end),
    (tB, 'MC West', 'mc-b-' || substr(md5(random()::text), 1, 10),
     'Etc/GMT' || case when oB > 0 then '-' || oB when oB < 0 then '+' || -oB else '' end);
  foreach k in array array['mgrA', 'admA', 'mgrB', 'w1', 'w2', 'w3', 'viewA'] loop
    insert into mc_ids values (k, gen_random_uuid());
    insert into auth.users (id, aud, role, email, created_at, updated_at)
    values (pg_temp.mc(k), 'authenticated', 'authenticated', k || '-' || pg_temp.mc(k) || '@mc.test', now(), now());
    insert into public.profiles (id, tenant_id, full_name) values (pg_temp.mc(k), case when k = 'mgrB' then tB else tA end, k)
    on conflict (id) do update set tenant_id = excluded.tenant_id;
  end loop;
  insert into public.user_roles (user_id, role) values
    (pg_temp.mc('mgrA'), 'manager'), (pg_temp.mc('admA'), 'company_admin'), (pg_temp.mc('mgrB'), 'manager'),
    (pg_temp.mc('w1'), 'employee'), (pg_temp.mc('w2'), 'employee'), (pg_temp.mc('w3'), 'employee'), (pg_temp.mc('viewA'), 'viewer');

  insert into mc_ids values ('provZ', gen_random_uuid()), ('provY', gen_random_uuid());
  foreach k in array array['e1', 'e2', 'e3', 'e4', 'e5', 'e6', 'e7', 'e8', 'e9', 'e10', 'e11', 'e12', 'e13', 'e14', 'e15',
                           'e16', 'e17', 'e18', 'e19', 'e20', 'e21', 'e22', 'e23', 'eB'] loop
    insert into mc_ids values (k, gen_random_uuid());
    -- e15 and e16 work for subcontractor Z, e17 for subcontractor Y; the rest are in-house
    insert into public.employees (id, tenant_id, full_name, is_active, user_id, provider_id)
    values (pg_temp.mc(k), case when k = 'eB' then tB else tA end, 'Worker ' || k, true,
            case k when 'e1' then pg_temp.mc('w1') when 'e2' then pg_temp.mc('w2') when 'e20' then pg_temp.mc('w3') end,
            case k when 'e15' then pg_temp.mc('provZ') when 'e16' then pg_temp.mc('provZ') when 'e17' then pg_temp.mc('provY') end);
    insert into public.document_compliance (tenant_id, employee_id, document_type, document_name, status, expiry_date, blocks_shifts)
    values (case when k = 'eB' then tB else tA end, pg_temp.mc(k), 'worker_screening', 'NDIS Worker Screening', 'valid',
            current_date + 365, true);
  end loop;
  insert into public.tenant_settings (tenant_id, settings) values (tB, '{"missed_checkin_alerts_enabled": false}');

  nA := now() at time zone public.tenant_tz(tA);
  nB := now() at time zone public.tenant_tz(tB);
  -- missed check-in candidates (today)
  perform pg_temp.mc_shift('m1', tA, pg_temp.mc('e1'), nA - interval '20 minutes', 120, old);
  perform pg_temp.mc_shift('m2', tA, pg_temp.mc('e2'), nA - interval '10 minutes', 120, old);
  perform pg_temp.mc_shift('m3', tA, pg_temp.mc('e3'), nA - interval '30 minutes', 120, old);
  perform pg_temp.mc_shift('m4', tA, null, nA - interval '30 minutes', 120, old);
  perform pg_temp.mc_shift('m5', tA, pg_temp.mc('e4'), nA - interval '30 minutes', 120, now());
  perform pg_temp.mc_shift('m6', tA, pg_temp.mc('e4'), nA - interval '30 hours', 60, old);
  perform pg_temp.mc_shift('m7', tA, pg_temp.mc('e5'), nA - interval '40 minutes', 10, old, 'cancelled');
  perform pg_temp.mc_shift('m8', tA, pg_temp.mc('e5'), nA - interval '25 minutes', 120, old);
  perform pg_temp.mc_shift('m9', tA, pg_temp.mc('e6'), nA - interval '20 minutes', 120, old);
  -- The organisation's timezone, both ways. mTZ starts at a UTC wall-clock time that the sweep alerts if it reads the
  -- shift as UTC but not if it reads it in A's time (at least two hours from UTC): with A ahead of UTC, so long ago in
  -- A's time that it is past the 24-hour look-back; with A behind UTC, still to come in A's time. m1, 20 minutes ago in
  -- A's time, is alerted only when read in A's time if A is ahead of UTC (read as UTC it would not have started).
  perform pg_temp.mc_shift('mTZ', tA, pg_temp.mc('e3'),
    (now() at time zone 'UTC') - case when oA > 0 then interval '24 hours' - oA * interval '30 minutes'
                                      else (-oA) * interval '30 minutes' end, 60, old);
  perform pg_temp.mc_shift('mB', tB, pg_temp.mc('eB'), nB - interval '60 minutes', 120, old);
  perform pg_temp.mc_shift('m10', tA, pg_temp.mc('e7'), nA - interval '20 minutes', 120, old, 'approved');
  perform pg_temp.mc_shift('m11', tA, pg_temp.mc('e8'), nA - interval '20 minutes', 120, old, 'confirmed');
  perform pg_temp.mc_shift('m12', tA, pg_temp.mc('e9'), nA - interval '30 minutes', 120, old);
  perform pg_temp.mc_shift('m13', tA, pg_temp.mc('e10'), nA - interval '20 minutes', 120, old);
  perform pg_temp.mc_shift('m14', tA, pg_temp.mc('e11'), nA - interval '30 minutes', 120, old);
  perform pg_temp.mc_shift('m15', tA, pg_temp.mc('e13'), nA - interval '30 minutes', 120, old);
  -- sick-call shifts (tomorrow, and one that ended yesterday)
  perform pg_temp.mc_shift('s1', tA, pg_temp.mc('e1'), (nA::date + 1) + time '10:00', 120, old);
  perform pg_temp.mc_shift('s2', tA, pg_temp.mc('e2'), (nA::date + 1) + time '13:00', 120, old);
  perform pg_temp.mc_shift('s3', tA, pg_temp.mc('e3'), (nA::date + 1) + time '16:00', 120, old);
  perform pg_temp.mc_shift('s5', tA, pg_temp.mc('e1'), (nA::date - 1) + time '09:00', 60, old);
  perform pg_temp.mc_shift('sB', tB, pg_temp.mc('eB'), (nB::date + 1) + time '10:00', 120, old);
  perform pg_temp.mc_shift('s6', tA, pg_temp.mc('e15'), (nA::date + 1) + time '09:00', 120, old);
  perform pg_temp.mc_shift('s7', tA, pg_temp.mc('e17'), (nA::date + 1) + time '09:00', 120, old);
  perform pg_temp.mc_shift('s8', tA, pg_temp.mc('e19'), (nA::date + 1) + time '11:00', 120, old);
  perform pg_temp.mc_shift('s9', tA, pg_temp.mc('e21'), (nA::date - 1) + time '09:00', 60, old);
  -- a 24-hour shift (end = start) that began an hour ago, entered just now (so not a missed check-in)
  perform pg_temp.mc_shift('s10', tA, pg_temp.mc('e22'), nA - interval '1 hour', 0, now());
  perform pg_temp.mc_shift('s11', tA, pg_temp.mc('e15'), (nA::date + 1) + time '13:00', 120, old);
  -- e23 has two visits with one client today: the morning one (checked in from the Attendance tab, no shift named)
  -- and one that started 20 minutes ago
  insert into public.clients (tenant_id, name) values (tA, 'Client split') returning id into v_tok_client;
  perform pg_temp.mc_shift('mAM', tA, pg_temp.mc('e23'), nA - interval '6 hours', 60, old, 'scheduled', v_tok_client);
  perform pg_temp.mc_shift('mPM', tA, pg_temp.mc('e23'), nA - interval '20 minutes', 120, old, 'scheduled', v_tok_client);
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in)
  values (tA, v_tok_client, pg_temp.mc('e23'), null, now() - interval '6 hours' + interval '3 minutes');
  -- s6, s7 and s11 are authorised (the support coordinator and PRTCAS legs)
  update public.client_shifts
     set authorization_status = 'authorized', coordinator_authorized_by = pg_temp.mc('mgrA'), coordinator_authorized_at = now() - interval '1 day',
         provider_authorized_by = pg_temp.mc('admA'), provider_authorized_at = now() - interval '1 day'
   where id in (pg_temp.mc('s6'), pg_temp.mc('s7'), pg_temp.mc('s11'));
  -- e19 has asked e20 to swap s8
  insert into public.shift_swap_requests (tenant_id, shift_id, requester_employee_id, target_employee_id, status)
  values (tA, pg_temp.mc('s8'), pg_temp.mc('e19'), pg_temp.mc('e20'), 'pending_colleague');

  -- m3 was checked in; m8 already carries a resolved missed_checkin alert written by someone else
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in)
  values (tA, pg_temp.mc('c_m3'), pg_temp.mc('e3'), pg_temp.mc('m3'), now() - interval '28 minutes');
  insert into public.shift_alerts (tenant_id, shift_id, client_id, employee_id, alert_type, severity, status, title)
  values (tA, pg_temp.mc('m8'), pg_temp.mc('c_m8'), pg_temp.mc('e5'), 'missed_checkin', 'low', 'resolved', 'Written beforehand');
  -- m12 was checked in from the Attendance tab, which records no shift: the worker, the client and the day
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in)
  values (tA, pg_temp.mc('c_m12'), pg_temp.mc('e9'), null, now() - interval '25 minutes');

  set local session_replication_role = origin;
  foreach k in array array['e3', 'e4', 'e6', 'e14', 'e16', 'e18'] loop
    select session_token into v_tok from public.worker_mobile_issue_session(pg_temp.mc(k), '{}'::jsonb);
    insert into mc_tok values (k, v_tok);
  end loop;
end $$;

do $$
declare
  tA uuid := pg_temp.mc('tA'); tB uuid := pg_temp.mc('tB');
  mgrA uuid := pg_temp.mc('mgrA'); admA uuid := pg_temp.mc('admA'); mgrB uuid := pg_temp.mc('mgrB');
  w1 uuid := pg_temp.mc('w1'); w2 uuid := pg_temp.mc('w2'); viewA uuid := pg_temp.mc('viewA');
  e1 uuid := pg_temp.mc('e1'); e2 uuid := pg_temp.mc('e2'); e3 uuid := pg_temp.mc('e3'); e4 uuid := pg_temp.mc('e4');
  e5 uuid := pg_temp.mc('e5'); eB uuid := pg_temp.mc('eB');
  e12 uuid := pg_temp.mc('e12'); e13 uuid := pg_temp.mc('e13'); e14 uuid := pg_temp.mc('e14'); e16 uuid := pg_temp.mc('e16');
  e18 uuid := pg_temp.mc('e18'); e20 uuid := pg_temp.mc('e20'); e21 uuid := pg_temp.mc('e21');
  v text; v_n int; v_id uuid; v_sc1 uuid; v_sc2 uuid; v_sc3 uuid; v_offer uuid; v_r record;
  fails text := '';
begin
  -- G: the grace period setting
  fails := fails || coalesce(pg_temp.mc_eq('G1 default', public._missed_checkin_grace_minutes(tA)::text, '15'), '[missed_checkin_sick_call_regression.sql G1 failure (message had a NULL part)]');
  insert into public.tenant_settings (tenant_id, settings) values (tA, '{"missed_checkin_grace_minutes": 0}')
  on conflict (tenant_id) do update set settings = excluded.settings;
  fails := fails || coalesce(pg_temp.mc_eq('G2 at least 1', public._missed_checkin_grace_minutes(tA)::text, '1'), '[missed_checkin_sick_call_regression.sql G2 failure (message had a NULL part)]');
  update public.tenant_settings set settings = '{"missed_checkin_grace_minutes": 999}' where tenant_id = tA;
  fails := fails || coalesce(pg_temp.mc_eq('G3 at most 240', public._missed_checkin_grace_minutes(tA)::text, '240'), '[missed_checkin_sick_call_regression.sql G3 failure (message had a NULL part)]');
  update public.tenant_settings set settings = '{"missed_checkin_grace_minutes": "30"}' where tenant_id = tA;
  fails := fails || coalesce(pg_temp.mc_eq('G4 text number', public._missed_checkin_grace_minutes(tA)::text, '30'), '[missed_checkin_sick_call_regression.sql G4 failure (message had a NULL part)]');
  update public.tenant_settings set settings = '{"missed_checkin_grace_minutes": "soon"}' where tenant_id = tA;
  fails := fails || coalesce(pg_temp.mc_eq('G5 not a number', public._missed_checkin_grace_minutes(tA)::text, '15'), '[missed_checkin_sick_call_regression.sql G5 failure (message had a NULL part)]');
  update public.tenant_settings set settings = '{"missed_checkin_alerts_enabled": "off", "missed_checkin_grace_minutes": 30}' where tenant_id = tA;
  fails := fails || coalesce(pg_temp.mc_eq('G6 off', public._missed_checkin_grace_minutes(tA)::text, null), '[missed_checkin_sick_call_regression.sql G6 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.mc_eq('G7 off (boolean)', public._missed_checkin_grace_minutes(tB)::text, null), '[missed_checkin_sick_call_regression.sql G7 failure (message had a NULL part)]');
  delete from public.tenant_settings where tenant_id = tA;

  -- M: the sweep, at the default 15 minutes
  perform public.sweep_missed_checkins();
  select count(*) into v_n from public.shift_alerts
   where shift_id = pg_temp.mc('m1') and alert_type = 'missed_checkin' and status = 'open' and employee_id = e1
     and severity = 'high' and tenant_id = tA;
  fails := fails || coalesce(pg_temp.mc_eq('M1 raised past the grace period', v_n::text, '1'), '[missed_checkin_sick_call_regression.sql M1 failure (message had a NULL part)]');
  for v_r in
    select k, (select count(*) from public.shift_alerts sa where sa.shift_id = pg_temp.mc(k) and sa.alert_type = 'missed_checkin') as n
      from unnest(array['m2', 'm3', 'm4', 'm5', 'm6', 'm7', 'm12', 'mTZ', 'mB', 's1', 's10']) k
  loop
    fails := fails || coalesce(pg_temp.mc_eq('M2 not raised for ' || v_r.k, v_r.n::text, '0'), '[missed_checkin_sick_call_regression.sql M2 failure (message had a NULL part)]');
  end loop;
  select count(*) into v_n from public.shift_alerts
   where shift_id in (pg_temp.mc('m10'), pg_temp.mc('m11')) and alert_type = 'missed_checkin' and status = 'open';
  fails := fails || coalesce(pg_temp.mc_eq('M2b approved and confirmed shifts are alerted too', v_n::text, '2'), '[missed_checkin_sick_call_regression.sql M2b failure (message had a NULL part)]');
  select count(*) into v_n from public.shift_alerts where shift_id = pg_temp.mc('mPM') and alert_type = 'missed_checkin';
  fails := fails || coalesce(pg_temp.mc_eq('M2c the morning check-in does not count for the afternoon visit', v_n::text, '1'), '[missed_checkin_sick_call_regression.sql M2c failure (message had a NULL part)]');
  select count(*) into v_n from public.shift_alerts where shift_id = pg_temp.mc('mAM') and alert_type = 'missed_checkin';
  fails := fails || coalesce(pg_temp.mc_eq('M2d it counts for the morning one', v_n::text, '0'), '[missed_checkin_sick_call_regression.sql M2d failure (message had a NULL part)]');
  select count(*) into v_n from public.shift_alerts where shift_id = pg_temp.mc('m8') and alert_type = 'missed_checkin';
  fails := fails || coalesce(pg_temp.mc_eq('M3 an earlier alert row does not stop it', v_n::text, '2'), '[missed_checkin_sick_call_regression.sql M3 failure (message had a NULL part)]');
  select count(*) into v_n from public.missed_checkin_log l join public.shift_alerts sa on sa.id = l.alert_id
   where l.shift_id = pg_temp.mc('m1') and sa.shift_id = l.shift_id and l.tenant_id = tA and l.employee_id = e1;
  fails := fails || coalesce(pg_temp.mc_eq('M4 logged with its alert', v_n::text, '1'), '[missed_checkin_sick_call_regression.sql M4 failure (message had a NULL part)]');

  -- N: who is told
  select count(*) into v_n from public.notifications
   where user_id = mgrA and title = 'Missed check-in' and link like '%' || pg_temp.mc('m1') || '%';
  fails := fails || coalesce(pg_temp.mc_eq('N1 the manager', v_n::text, '1'), '[missed_checkin_sick_call_regression.sql N1 failure (message had a NULL part)]');
  select count(*) into v_n from public.notifications
   where user_id = admA and title = 'Missed check-in' and link like '%' || pg_temp.mc('m1') || '%';
  fails := fails || coalesce(pg_temp.mc_eq('N2 the company admin', v_n::text, '1'), '[missed_checkin_sick_call_regression.sql N2 failure (message had a NULL part)]');
  select count(*) into v_n from public.notifications where user_id = mgrB and title = 'Missed check-in';
  fails := fails || coalesce(pg_temp.mc_eq('N3 not another organisation''s manager', v_n::text, '0'), '[missed_checkin_sick_call_regression.sql N3 failure (message had a NULL part)]');
  select count(*) into v_n from public.notifications where user_id = w1 and title = 'You have not checked in';
  fails := fails || coalesce(pg_temp.mc_eq('N4 the worker', v_n::text, '1'), '[missed_checkin_sick_call_regression.sql N4 failure (message had a NULL part)]');
  select count(*) into v_n from public.notifications where user_id = w2 and title = 'You have not checked in';
  fails := fails || coalesce(pg_temp.mc_eq('N5 not a worker within the grace period', v_n::text, '0'), '[missed_checkin_sick_call_regression.sql N5 failure (message had a NULL part)]');

  -- M: once per shift, even after the alert is resolved (W4: a manager still resolves an alert)
  select id into v_id from public.shift_alerts where shift_id = pg_temp.mc('m8') and alert_type = 'missed_checkin' and status = 'open';
  v := pg_temp.mc_as(mgrA, format('with u as (update public.shift_alerts set status = %L, resolution_notes = %L where id = %L returning 1) select count(*) from u',
                                  'resolved', 'Rang the worker', v_id));
  fails := fails || coalesce(pg_temp.mc_eq('W4 a manager resolves an alert', v, 'ok:1'), '[missed_checkin_sick_call_regression.sql W4 failure (message had a NULL part)]');
  perform public.sweep_missed_checkins();
  select count(*) into v_n from public.shift_alerts where shift_id = pg_temp.mc('m8') and alert_type = 'missed_checkin';
  fails := fails || coalesce(pg_temp.mc_eq('M5 not raised again after resolving', v_n::text, '2'), '[missed_checkin_sick_call_regression.sql M5 failure (message had a NULL part)]');
  select count(*) into v_n from public.shift_alerts where shift_id = pg_temp.mc('m1') and alert_type = 'missed_checkin';
  fails := fails || coalesce(pg_temp.mc_eq('M6 not raised twice', v_n::text, '1'), '[missed_checkin_sick_call_regression.sql M6 failure (message had a NULL part)]');
  select count(*) into v_n from public.notifications where user_id = mgrA and title = 'Missed check-in';
  fails := fails || coalesce(pg_temp.mc_eq('M7 managers told once per shift (m1, m8, m9, m10, m11, m13, m14, m15, mPM)', v_n::text, '9'), '[missed_checkin_sick_call_regression.sql M7 failure (message had a NULL part)]');

  -- M: a shorter grace period reaches the shift that started 10 minutes ago
  insert into public.tenant_settings (tenant_id, settings) values (tA, '{"missed_checkin_grace_minutes": 5}');
  perform public.sweep_missed_checkins();
  select count(*) into v_n from public.shift_alerts where shift_id = pg_temp.mc('m2') and alert_type = 'missed_checkin' and status = 'open';
  fails := fails || coalesce(pg_temp.mc_eq('M8 the organisation''s own grace period', v_n::text, '1'), '[missed_checkin_sick_call_regression.sql M8 failure (message had a NULL part)]');
  select count(*) into v_n from public.shift_alerts where shift_id = pg_temp.mc('mB') and alert_type = 'missed_checkin';
  fails := fails || coalesce(pg_temp.mc_eq('M9 still off where switched off', v_n::text, '0'), '[missed_checkin_sick_call_regression.sql M9 failure (message had a NULL part)]');

  -- L: the worker checks in late
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in)
  values (tA, pg_temp.mc('c_m1'), e1, pg_temp.mc('m1'), now());
  select status, resolution_notes into v_r from public.shift_alerts where shift_id = pg_temp.mc('m1') and alert_type = 'missed_checkin';
  fails := fails || coalesce(pg_temp.mc_eq('L1 closed by the check-in', v_r.status, 'resolved'), '[missed_checkin_sick_call_regression.sql L1 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.mc_re('L2 says how late', v_r.resolution_notes, '^Checked in late at [0-9]{2}:[0-9]{2}, 20 minutes after the rostered start\.$'), '[missed_checkin_sick_call_regression.sql L2 failure (message had a NULL part)]');
  select count(*) into v_n from public.missed_checkin_log where shift_id = pg_temp.mc('m1') and checked_in_at is not null;
  fails := fails || coalesce(pg_temp.mc_eq('L3 logged', v_n::text, '1'), '[missed_checkin_sick_call_regression.sql L3 failure (message had a NULL part)]');
  -- a second check-in on the shift (written closed: since 20261225014700 a worker has one open record at a time)
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out)
  values (tA, pg_temp.mc('c_m1'), e1, pg_temp.mc('m1'), now(), now());
  select count(*) into v_n from public.notifications
   where user_id = mgrA and title = 'Late check-in' and link like '%' || pg_temp.mc('m1') || '%';
  fails := fails || coalesce(pg_temp.mc_eq('L4 managers told once', v_n::text, '1'), '[missed_checkin_sick_call_regression.sql L4 failure (message had a NULL part)]');
  -- a check-in recorded without its shift (the Attendance tab) closes the alert too
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in)
  select tA, pg_temp.mc('c_m13'), pg_temp.mc('e10'), null,
         (cs.shift_date + cs.start_time) at time zone public.tenant_tz(tA) + interval '21 minutes'
    from public.client_shifts cs where cs.id = pg_temp.mc('m13');
  select status into v from public.shift_alerts where shift_id = pg_temp.mc('m13') and alert_type = 'missed_checkin';
  fails := fails || coalesce(pg_temp.mc_eq('L5 closed by a check-in that names no shift', v, 'resolved'), '[missed_checkin_sick_call_regression.sql L5 failure (message had a NULL part)]');
  -- on time (two minutes after the start, inside the grace period) but recorded after the alert
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in)
  select tA, pg_temp.mc('c_m14'), pg_temp.mc('e11'), pg_temp.mc('m14'),
         (cs.shift_date + cs.start_time) at time zone public.tenant_tz(tA) + interval '2 minutes'
    from public.client_shifts cs where cs.id = pg_temp.mc('m14');
  select resolution_notes into v from public.shift_alerts where shift_id = pg_temp.mc('m14') and alert_type = 'missed_checkin';
  fails := fails || coalesce(pg_temp.mc_re('L6 on time but recorded late, said so', v, '^Check-in recorded for [0-9]{2}:[0-9]{2}, within the grace period \(entered at [0-9]{2}:[0-9]{2}\)\.$'), '[missed_checkin_sick_call_regression.sql L6 failure (message had a NULL part)]');
  select count(*) into v_n from public.notifications
   where user_id = mgrA and title = 'Check-in recorded' and link like '%' || pg_temp.mc('m14') || '%';
  fails := fails || coalesce(pg_temp.mc_eq('L7 and not called late', v_n::text, '1'), '[missed_checkin_sick_call_regression.sql L7 failure (message had a NULL part)]');

  -- W: workers and alerts
  v := pg_temp.mc_as(w2, format('with u as (update public.shift_alerts set status = %L where shift_id = %L and alert_type = %L returning 1) select count(*) from u',
                                'resolved', pg_temp.mc('m2'), 'missed_checkin'));
  fails := fails || coalesce(pg_temp.mc_eq('W1 a worker cannot resolve their own missed check-in', v, 'ok:0'), '[missed_checkin_sick_call_regression.sql W1 failure (message had a NULL part)]');
  v := pg_temp.mc_as(w2, format('with i as (insert into public.shift_alerts (tenant_id, shift_id, employee_id, alert_type, title) values (%L, %L, %L, %L, %L) returning 1) select count(*) from i',
                                tA, pg_temp.mc('s2'), e2, 'missed_checkin', 'Forged'));
  fails := fails || coalesce(pg_temp.mc_re('W2 a worker cannot add a missed check-in alert', v, '^err:new row violates row-level security'), '[missed_checkin_sick_call_regression.sql W2 failure (message had a NULL part)]');
  v := pg_temp.mc_as(w2, format('with i as (insert into public.shift_alerts (tenant_id, shift_id, employee_id, alert_type, title) values (%L, %L, %L, %L, %L) returning 1) select count(*) from i',
                                tA, pg_temp.mc('s2'), e2, 'geofence_violation', 'Geofence Violation'));
  fails := fails || coalesce(pg_temp.mc_eq('W3 a worker still adds a geofence alert', v, 'ok:1'), '[missed_checkin_sick_call_regression.sql W3 failure (message had a NULL part)]');

  -- S: reporting sick calls
  v := pg_temp.mc_as(w2, format('select public.report_shift_absence(%L, %L, %L)', pg_temp.mc('s1'), 'sick', null));
  fails := fails || coalesce(pg_temp.mc_eq('S1 not another worker''s shift', v, 'err:Shift not found for this worker'), '[missed_checkin_sick_call_regression.sql S1 failure (message had a NULL part)]');
  v := pg_temp.mc_as(mgrB, format('select public.report_shift_absence(%L, %L, %L)', pg_temp.mc('s1'), 'sick', null));
  fails := fails || coalesce(pg_temp.mc_eq('S2 not another organisation''s manager', v, 'err:Shift not found for this worker'), '[missed_checkin_sick_call_regression.sql S2 failure (message had a NULL part)]');
  v := pg_temp.mc_as(viewA, format('select public.report_shift_absence(%L, %L, %L)', pg_temp.mc('s1'), 'sick', null));
  fails := fails || coalesce(pg_temp.mc_eq('S3 not a viewer', v, 'err:Shift not found for this worker'), '[missed_checkin_sick_call_regression.sql S3 failure (message had a NULL part)]');
  v := pg_temp.mc_as(null, format('select public.report_shift_absence(%L, %L, %L)', pg_temp.mc('s1'), 'sick', null));
  fails := fails || coalesce(pg_temp.mc_re('S3b not anonymous', v, '^err:permission denied'), '[missed_checkin_sick_call_regression.sql S3b failure (message had a NULL part)]');

  v := pg_temp.mc_as(w1, format('select public.report_shift_absence(%L, %L, %L)', pg_temp.mc('s1'), 'sick', '  Flu  '));
  fails := fails || coalesce(pg_temp.mc_re('S4 the worker reports their own shift', v, '^ok:.*awaiting_approval'), '[missed_checkin_sick_call_regression.sql S4 failure (message had a NULL part)]');
  select id into v_sc1 from public.shift_sick_calls
   where shift_id = pg_temp.mc('s1') and employee_id = e1 and kind = 'sick' and reason = 'Flu' and reported_via = 'worker_portal'
     and reported_by = w1 and status = 'awaiting_approval' and tenant_id = tA;
  fails := fails || coalesce(pg_temp.mc_eq('S4b the sick call', (v_sc1 is not null)::text, 'true'), '[missed_checkin_sick_call_regression.sql S4b failure (message had a NULL part)]');
  select coalesce(employee_id::text, 'vacant') || '/' || status into v from public.client_shifts where id = pg_temp.mc('s1');
  fails := fails || coalesce(pg_temp.mc_eq('S4c the shift is released', v, 'vacant/scheduled'), '[missed_checkin_sick_call_regression.sql S4c failure (message had a NULL part)]');
  select count(*) into v_n from public.shift_alerts
   where shift_id = pg_temp.mc('s1') and alert_type = 'sick_leave' and status = 'open' and employee_id = e1;
  fails := fails || coalesce(pg_temp.mc_eq('S4d the alert', v_n::text, '1'), '[missed_checkin_sick_call_regression.sql S4d failure (message had a NULL part)]');
  select count(*) into v_n from public.notifications
   where user_id = mgrA and title = 'Sick call: cover needed' and link like '%' || pg_temp.mc('s1') || '%';
  fails := fails || coalesce(pg_temp.mc_eq('S4e the managers are told', v_n::text, '1'), '[missed_checkin_sick_call_regression.sql S4e failure (message had a NULL part)]');
  select count(*) into v_n from public.notifications where user_id = mgrB and title like 'Sick call%';
  fails := fails || coalesce(pg_temp.mc_eq('S4f not another organisation''s manager', v_n::text, '0'), '[missed_checkin_sick_call_regression.sql S4f failure (message had a NULL part)]');
  select count(*) into v_n from public.audit_logs
   where entity_id = pg_temp.mc('s1') and action = 'shift_sick_call_reported' and tenant_id = tA and user_id = w1;
  fails := fails || coalesce(pg_temp.mc_eq('S4g audited', v_n::text, '1'), '[missed_checkin_sick_call_regression.sql S4g failure (message had a NULL part)]');

  v := pg_temp.mc_as(w1, format('select public.report_shift_absence(%L, %L, %L)', pg_temp.mc('s1'), 'sick', null));
  fails := fails || coalesce(pg_temp.mc_eq('S5 the released shift is no longer theirs', v, 'err:Shift not found for this worker'), '[missed_checkin_sick_call_regression.sql S5 failure (message had a NULL part)]');
  v := pg_temp.mc_as(w2, format('select public.report_shift_absence(%L, %L, %L)', pg_temp.mc('s2'), 'holiday', null));
  fails := fails || coalesce(pg_temp.mc_eq('S6 a known kind', v, 'err:invalid_kind'), '[missed_checkin_sick_call_regression.sql S6 failure (message had a NULL part)]');
  v := pg_temp.mc_as(w1, format('select public.report_shift_absence(%L, %L, %L)', pg_temp.mc('s5'), 'sick', null));
  fails := fails || coalesce(pg_temp.mc_eq('S7 not an ended shift', v, 'err:shift_ended'), '[missed_checkin_sick_call_regression.sql S7 failure (message had a NULL part)]');
  v := pg_temp.mc_as(null, format('select public.worker_mobile_report_absence(%L, %L, %L, %L)', pg_temp.mt('e3'), pg_temp.mc('m3'), 'sick', null));
  fails := fails || coalesce(pg_temp.mc_eq('S8 not a shift already checked in', v, 'err:already_checked_in'), '[missed_checkin_sick_call_regression.sql S8 failure (message had a NULL part)]');
  v := pg_temp.mc_as(null, format('select public.worker_mobile_report_absence(%L, %L, %L, %L)', pg_temp.mt('e3'), pg_temp.mc('s2'), 'sick', null));
  fails := fails || coalesce(pg_temp.mc_eq('S9 the app: not another worker''s shift', v, 'err:Shift not found for this worker'), '[missed_checkin_sick_call_regression.sql S9 failure (message had a NULL part)]');
  v := pg_temp.mc_as(null, format('select public.worker_mobile_report_absence(%L, %L, %L, %L)', 'not-a-session', pg_temp.mc('s3'), 'sick', null));
  fails := fails || coalesce(pg_temp.mc_eq('S10 the app: a session', v, 'err:Invalid or expired session'), '[missed_checkin_sick_call_regression.sql S10 failure (message had a NULL part)]');
  v := pg_temp.mc_as(null, format('select public.worker_mobile_report_absence(%L, %L, %L, %L)', pg_temp.mt('e3'), pg_temp.mc('s3'), 'declined', null));
  fails := fails || coalesce(pg_temp.mc_re('S11 the app: the worker declines their shift', v, '^ok:.*awaiting_approval'), '[missed_checkin_sick_call_regression.sql S11 failure (message had a NULL part)]');
  select id into v_sc3 from public.shift_sick_calls
   where shift_id = pg_temp.mc('s3') and employee_id = e3 and kind = 'declined' and reported_via = 'worker_app' and reason is null;
  select count(*) into v_n from public.shift_alerts where shift_id = pg_temp.mc('s3') and alert_type = 'shift_declined' and status = 'open';
  fails := fails || coalesce(pg_temp.mc_eq('S11b recorded with its alert', (v_sc3 is not null)::text || '/' || v_n, 'true/1'), '[missed_checkin_sick_call_regression.sql S11b failure (message had a NULL part)]');
  v := pg_temp.mc_as(mgrA, format('select public.report_shift_absence(%L, %L, %L)', pg_temp.mc('s2'), 'sick', 'Rang at 6am'));
  fails := fails || coalesce(pg_temp.mc_re('S12 the office records a call', v, '^ok:.*awaiting_approval'), '[missed_checkin_sick_call_regression.sql S12 failure (message had a NULL part)]');
  select id into v_sc2 from public.shift_sick_calls
   where shift_id = pg_temp.mc('s2') and employee_id = e2 and reported_via = 'office' and reported_by = mgrA;
  fails := fails || coalesce(pg_temp.mc_eq('S12b for the shift''s worker', (v_sc2 is not null)::text, 'true'), '[missed_checkin_sick_call_regression.sql S12b failure (message had a NULL part)]');
  v := pg_temp.mc_as(null, format('select public.worker_mobile_report_absence(%L, %L, %L, %L)', pg_temp.mt('e6'), pg_temp.mc('m9'), 'sick', null));
  fails := fails || coalesce(pg_temp.mc_re('S13 the app: sick after the missed check-in', v, '^ok:'), '[missed_checkin_sick_call_regression.sql S13 failure (message had a NULL part)]');
  select status || '/' || coalesce(resolution_notes, '') into v from public.shift_alerts where shift_id = pg_temp.mc('m9') and alert_type = 'missed_checkin';
  fails := fails || coalesce(pg_temp.mc_eq('S13b the missed check-in is answered', v, 'resolved/The worker called in sick.'), '[missed_checkin_sick_call_regression.sql S13b failure (message had a NULL part)]');
  v := pg_temp.mc_as(mgrA, format('select public.report_shift_absence(%L, %L, %L)', pg_temp.mc('m8'), 'sick', repeat('x', 1001)));
  fails := fails || coalesce(pg_temp.mc_eq('S14 a reason of at most 1000 characters', v, 'err:reason_too_long'), '[missed_checkin_sick_call_regression.sql S14 failure (message had a NULL part)]');
  v := pg_temp.mc_as(mgrA, format('select public.report_shift_absence(%L, %L, %L)', pg_temp.mc('m4'), 'sick', null));
  fails := fails || coalesce(pg_temp.mc_eq('S15 not a shift with no worker', v, 'err:no worker is assigned to this shift'), '[missed_checkin_sick_call_regression.sql S15 failure (message had a NULL part)]');

  -- S16: under its row lock the shift's worker must still be the one reporting (the entry points read it first, unlocked)
  begin
    perform public._record_shift_absence(pg_temp.mc('m8'), e2, 'sick', null, 'office', mgrA);
    v := 'ok';
  exception when others then v := 'err:' || sqlerrm;
  end;
  fails := fails || coalesce(pg_temp.mc_eq('S16 the worker on the shift, checked under the lock', v, 'err:Shift not found for this worker'), '[missed_checkin_sick_call_regression.sql S16 failure (message had a NULL part)]');

  -- R: who reads sick calls, and that nobody writes them directly
  fails := fails || coalesce(pg_temp.mc_eq('R1 a worker reads none, not even their own', pg_temp.mc_as(w1, 'select count(*) from public.shift_sick_calls'), 'ok:0'), '[missed_checkin_sick_call_regression.sql R1 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.mc_eq('R2 nor the other worker', pg_temp.mc_as(w2, format('select count(*) from public.shift_sick_calls where employee_id = %L', e2)), 'ok:0'), '[missed_checkin_sick_call_regression.sql R2 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.mc_eq('R3 the manager reads all four', pg_temp.mc_as(mgrA, 'select count(*) from public.shift_sick_calls'), 'ok:4'), '[missed_checkin_sick_call_regression.sql R3 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.mc_eq('R4 the viewer reads all four', pg_temp.mc_as(viewA, 'select count(*) from public.shift_sick_calls'), 'ok:4'), '[missed_checkin_sick_call_regression.sql R4 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.mc_eq('R5 another organisation reads none', pg_temp.mc_as(mgrB, 'select count(*) from public.shift_sick_calls'), 'ok:0'), '[missed_checkin_sick_call_regression.sql R5 failure (message had a NULL part)]');
  v := pg_temp.mc_as(mgrA, format('with i as (insert into public.shift_sick_calls (tenant_id, shift_id, kind, reported_via) values (%L, %L, %L, %L) returning 1) select count(*) from i',
                                  tA, pg_temp.mc('m8'), 'sick', 'office'));
  fails := fails || coalesce(pg_temp.mc_re('R6 no direct insert', v, '^err:permission denied'), '[missed_checkin_sick_call_regression.sql R6 failure (message had a NULL part)]');
  v := pg_temp.mc_as(mgrA, format('with u as (update public.shift_sick_calls set status = %L where id = %L returning 1) select count(*) from u', 'closed', v_sc1));
  fails := fails || coalesce(pg_temp.mc_re('R7 no direct update', v, '^err:permission denied'), '[missed_checkin_sick_call_regression.sql R7 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.mc_re('R8 anonymous reads nothing', pg_temp.mc_as(null, 'select count(*) from public.shift_sick_calls'), '^err:permission denied'), '[missed_checkin_sick_call_regression.sql R8 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.mc_re('R9 nobody reads the missed check-in log', pg_temp.mc_as(mgrA, 'select count(*) from public.missed_checkin_log'), '^err:permission denied'), '[missed_checkin_sick_call_regression.sql R9 failure (message had a NULL part)]');

  -- A: approving cover
  v := pg_temp.mc_as(w2, format('select public.approve_sick_call_cover(%L, %L::uuid[], %L, %L)', v_sc1, array[e4], null, null));
  fails := fails || coalesce(pg_temp.mc_eq('A1 not a worker', v, 'err:only tenant staff may approve cover for a sick call'), '[missed_checkin_sick_call_regression.sql A1 failure (message had a NULL part)]');
  v := pg_temp.mc_as(viewA, format('select public.approve_sick_call_cover(%L, %L::uuid[], %L, %L)', v_sc1, array[e4], null, null));
  fails := fails || coalesce(pg_temp.mc_eq('A2 not a viewer', v, 'err:only tenant staff may approve cover for a sick call'), '[missed_checkin_sick_call_regression.sql A2 failure (message had a NULL part)]');
  v := pg_temp.mc_as(mgrB, format('select public.approve_sick_call_cover(%L, %L::uuid[], %L, %L)', v_sc1, array[eB], null, null));
  fails := fails || coalesce(pg_temp.mc_eq('A3 not another organisation''s manager', v, 'err:sick call not found'), '[missed_checkin_sick_call_regression.sql A3 failure (message had a NULL part)]');
  v := pg_temp.mc_as(mgrA, format('select public.approve_sick_call_cover(%L, %L::uuid[], %L, %L)', v_sc1, array[e1, e4], null, null));
  fails := fails || coalesce(pg_temp.mc_eq('A4 never the worker who called in', v, 'err:the worker who called in cannot be offered the shift'), '[missed_checkin_sick_call_regression.sql A4 failure (message had a NULL part)]');
  v := pg_temp.mc_as(mgrA, format('select public.approve_sick_call_cover(%L, %L::uuid[], %L, %L)', v_sc1, '{}', null, null));
  fails := fails || coalesce(pg_temp.mc_eq('A5 someone to offer it to', v, 'err:choose at least one worker to offer the shift to'), '[missed_checkin_sick_call_regression.sql A5 failure (message had a NULL part)]');
  v := pg_temp.mc_as(mgrA, format('select public.approve_sick_call_cover(%L, %L::uuid[], %L, %L)', v_sc1, array[eB], null, null));
  fails := fails || coalesce(pg_temp.mc_eq('A6 only this organisation''s workers', v, 'err:choose at least one worker to offer the shift to'), '[missed_checkin_sick_call_regression.sql A6 failure (message had a NULL part)]');
  select count(*) into v_n from public.shift_offers where shift_id = pg_temp.mc('s1');
  fails := fails || coalesce(pg_temp.mc_eq('A6b nothing offered by a refused approval', v_n::text, '0'), '[missed_checkin_sick_call_regression.sql A6b failure (message had a NULL part)]');

  v := pg_temp.mc_as(mgrA, format('select public.approve_sick_call_cover(%L, %L::uuid[], %L, %L)', v_sc1, array[e2, e4, eB], 'Urgent cover', null));
  fails := fails || coalesce(pg_temp.mc_re('A7 the manager approves two workers', v, '^ok:.*"offered": 2'), '[missed_checkin_sick_call_regression.sql A7 failure (message had a NULL part)]');
  select count(*) into v_n from public.shift_offers
   where shift_id = pg_temp.mc('s1') and status = 'pending' and offered_by = mgrA and note = 'Urgent cover'
     and offered_to_employee_id in (e2, e4);
  fails := fails || coalesce(pg_temp.mc_eq('A7b offered through the broadcast', v_n::text, '2'), '[missed_checkin_sick_call_regression.sql A7b failure (message had a NULL part)]');
  select status || '/' || (approved_by = mgrA)::text || '/' || cardinality(offered_employee_ids) into v from public.shift_sick_calls where id = v_sc1;
  fails := fails || coalesce(pg_temp.mc_eq('A7c the sick call records it', v, 'offered/true/2'), '[missed_checkin_sick_call_regression.sql A7c failure (message had a NULL part)]');
  select count(*) into v_n from public.audit_logs where entity_id = pg_temp.mc('s1') and action = 'sick_call_cover_approved' and user_id = mgrA;
  fails := fails || coalesce(pg_temp.mc_eq('A7d audited', v_n::text, '1'), '[missed_checkin_sick_call_regression.sql A7d failure (message had a NULL part)]');
  v := pg_temp.mc_as(mgrA, format('select public.approve_sick_call_cover(%L, %L::uuid[], %L, %L)', v_sc1, array[e5], null, null));
  fails := fails || coalesce(pg_temp.mc_re('A8 more workers can be added', v, '^ok:.*"offered": 1'), '[missed_checkin_sick_call_regression.sql A8 failure (message had a NULL part)]');

  select id into v_offer from public.shift_offers where shift_id = pg_temp.mc('s1') and offered_to_employee_id = e4 and status = 'pending';
  v := pg_temp.mc_as(null, format('select public.worker_mobile_respond_offer(%L, %L, true)', pg_temp.mt('e4'), v_offer));
  fails := fails || coalesce(pg_temp.mc_re('A9 a replacement accepts in the app', v, '^ok:.*accepted'), '[missed_checkin_sick_call_regression.sql A9 failure (message had a NULL part)]');
  select coalesce(employee_id::text, 'vacant') into v from public.client_shifts where id = pg_temp.mc('s1');
  fails := fails || coalesce(pg_temp.mc_eq('A9b the shift is theirs', v, e4::text), '[missed_checkin_sick_call_regression.sql A9b failure (message had a NULL part)]');
  select status || '/' || coalesce(covered_by_employee_id::text, '-') || '/' || coalesce(close_note, '-') into v from public.shift_sick_calls where id = v_sc1;
  fails := fails || coalesce(pg_temp.mc_eq('A9c the sick call is covered', v, 'covered/' || e4 || '/Covered by Worker e4.'), '[missed_checkin_sick_call_regression.sql A9c failure (message had a NULL part)]');
  select status into v from public.shift_alerts where shift_id = pg_temp.mc('s1') and alert_type = 'sick_leave';
  fails := fails || coalesce(pg_temp.mc_eq('A9d its alert is closed', v, 'resolved'), '[missed_checkin_sick_call_regression.sql A9d failure (message had a NULL part)]');
  select count(*) into v_n from public.shift_offers where shift_id = pg_temp.mc('s1') and status = 'pending';
  fails := fails || coalesce(pg_temp.mc_eq('A9e the other offers lapse', v_n::text, '0'), '[missed_checkin_sick_call_regression.sql A9e failure (message had a NULL part)]');
  v := pg_temp.mc_as(mgrA, format('select public.approve_sick_call_cover(%L, %L::uuid[], %L, %L)', v_sc1, array[e2], null, null));
  fails := fails || coalesce(pg_temp.mc_eq('A10 a covered sick call is done', v, 'err:this sick call is already covered'), '[missed_checkin_sick_call_regression.sql A10 failure (message had a NULL part)]');

  update public.client_shifts set status = 'cancelled' where id = pg_temp.mc('s3');
  select status || '/' || coalesce(close_note, '-') into v from public.shift_sick_calls where id = v_sc3;
  fails := fails || coalesce(pg_temp.mc_eq('A11 a cancelled shift closes it', v, 'closed/The shift was cancelled.'), '[missed_checkin_sick_call_regression.sql A11 failure (message had a NULL part)]');
  select status into v from public.shift_alerts where shift_id = pg_temp.mc('s3') and alert_type = 'shift_declined';
  fails := fails || coalesce(pg_temp.mc_eq('A11b and its alert', v, 'resolved'), '[missed_checkin_sick_call_regression.sql A11b failure (message had a NULL part)]');
  update public.client_shifts set employee_id = e5 where id = pg_temp.mc('s2');
  select status || '/' || coalesce(covered_by_employee_id::text, '-') into v from public.shift_sick_calls where id = v_sc2;
  fails := fails || coalesce(pg_temp.mc_eq('A12 the office assigning a worker covers it', v, 'covered/' || e5), '[missed_checkin_sick_call_regression.sql A12 failure (message had a NULL part)]');

  -- C: after cover
  update public.client_shifts set employee_id = e12 where id = pg_temp.mc('m9');
  perform public.sweep_missed_checkins();
  select count(*) into v_n from public.shift_alerts
   where shift_id = pg_temp.mc('m9') and alert_type = 'missed_checkin' and employee_id = e12 and status = 'open';
  fails := fails || coalesce(pg_temp.mc_eq('C1 the replacement is alerted too', v_n::text, '1'), '[missed_checkin_sick_call_regression.sql C1 failure (message had a NULL part)]');
  v := pg_temp.mc_as(mgrA, format('select public.report_shift_absence(%L, %L, %L)', pg_temp.mc('m15'), 'sick', null));
  select status into v from public.shift_alerts where shift_id = pg_temp.mc('m15') and alert_type = 'missed_checkin' and employee_id = e13;
  fails := fails || coalesce(pg_temp.mc_eq('C2 the office''s call answers the missed check-in', v, 'resolved'), '[missed_checkin_sick_call_regression.sql C2 failure (message had a NULL part)]');
  select id into v_id from public.shift_sick_calls where shift_id = pg_temp.mc('m15') and status = 'awaiting_approval';
  v := pg_temp.mc_as(mgrA, format('select public.approve_sick_call_cover(%L, %L::uuid[], %L, %L)', v_id, array[e14], null, null));
  select id into v_offer from public.shift_offers where shift_id = pg_temp.mc('m15') and offered_to_employee_id = e14 and status = 'pending';
  v := pg_temp.mc_as(null, format('select public.worker_mobile_respond_offer(%L, %L, true)', pg_temp.mt('e14'), v_offer));
  fails := fails || coalesce(pg_temp.mc_re('C3 a worker takes over a shift already under way', v, '^ok:.*accepted'), '[missed_checkin_sick_call_regression.sql C3 failure (message had a NULL part)]');
  perform public.sweep_missed_checkins();
  select count(*) into v_n from public.shift_alerts where shift_id = pg_temp.mc('m15') and alert_type = 'missed_checkin' and employee_id = e14;
  fails := fails || coalesce(pg_temp.mc_eq('C4 who has just accepted has the grace period from then', v_n::text, '0'), '[missed_checkin_sick_call_regression.sql C4 failure (message had a NULL part)]');

  -- Z: authorisation across a sick call
  v := pg_temp.mc_as(mgrA, format('select public.report_shift_absence(%L, %L, %L)', pg_temp.mc('s6'), 'sick', null));
  select coalesce(authorization_status, '-') || '/' || coalesce(coordinator_authorized_by::text, '-') into v from public.client_shifts where id = pg_temp.mc('s6');
  fails := fails || coalesce(pg_temp.mc_eq('Z1 released, the authorisation resets', v, 'pending/-'), '[missed_checkin_sick_call_regression.sql Z1 failure (message had a NULL part)]');
  select id into v_id from public.shift_sick_calls where shift_id = pg_temp.mc('s6') and status = 'awaiting_approval';
  v := pg_temp.mc_as(mgrA, format('select public.approve_sick_call_cover(%L, %L::uuid[], %L, %L)', v_id, array[e16], null, null));
  select id into v_offer from public.shift_offers where shift_id = pg_temp.mc('s6') and offered_to_employee_id = e16 and status = 'pending';
  v := pg_temp.mc_as(null, format('select public.worker_mobile_respond_offer(%L, %L, true)', pg_temp.mt('e16'), v_offer));
  select coalesce(employee_id::text, '-') || '/' || coalesce(authorization_status, '-') || '/' || coalesce(coordinator_authorized_by::text, '-')
         || '/' || coalesce(provider_authorized_by::text, '-') into v from public.client_shifts where id = pg_temp.mc('s6');
  fails := fails || coalesce(pg_temp.mc_eq('Z2 filled by the same provider, it stays pending', v, e16 || '/pending/-/-'), '[missed_checkin_sick_call_regression.sql Z2 failure (message had a NULL part)]');
  select coalesce(max(changed), '-') into v from public.shift_awaiting_reauthorisation where shift_id = pg_temp.mc('s6');
  fails := fails || coalesce(pg_temp.mc_eq('Z2b and waits for re-authorisation', v, 'worker (sick call cover)'), '[missed_checkin_sick_call_regression.sql Z2b failure (message had a NULL part)]');
  v := pg_temp.mc_as(mgrA, format('select public.report_shift_absence(%L, %L, %L)', pg_temp.mc('s7'), 'sick', null));
  select id into v_id from public.shift_sick_calls where shift_id = pg_temp.mc('s7') and status = 'awaiting_approval';
  v := pg_temp.mc_as(mgrA, format('select public.approve_sick_call_cover(%L, %L::uuid[], %L, %L)', v_id, array[e18], null, null));
  select id into v_offer from public.shift_offers where shift_id = pg_temp.mc('s7') and offered_to_employee_id = e18 and status = 'pending';
  v := pg_temp.mc_as(null, format('select public.worker_mobile_respond_offer(%L, %L, true)', pg_temp.mt('e18'), v_offer));
  select coalesce(employee_id::text, '-') || '/' || coalesce(authorization_status, '-') || '/' || coalesce(coordinator_authorized_by::text, '-')
    into v from public.client_shifts where id = pg_temp.mc('s7');
  fails := fails || coalesce(pg_temp.mc_eq('Z3 filled from another provider, it stays reset', v, e18 || '/pending/-'), '[missed_checkin_sick_call_regression.sql Z3 failure (message had a NULL part)]');
  select count(*) into v_n from public.shift_awaiting_reauthorisation where shift_id = pg_temp.mc('s7');
  fails := fails || coalesce(pg_temp.mc_eq('Z3b with nothing to re-authorise (that provider never was)', v_n::text, '0'), '[missed_checkin_sick_call_regression.sql Z3b failure (message had a NULL part)]');
  -- rejected while vacant, then filled by the same provider: the rejection stands
  v := pg_temp.mc_as(mgrA, format('select public.report_shift_absence(%L, %L, %L)', pg_temp.mc('s11'), 'sick', null));
  update public.client_shifts set authorization_status = 'rejected' where id = pg_temp.mc('s11');
  update public.client_shifts set employee_id = e16 where id = pg_temp.mc('s11');
  select coalesce(employee_id::text, '-') || '/' || coalesce(authorization_status, '-') || '/' || coalesce(coordinator_authorized_by::text, '-')
    into v from public.client_shifts where id = pg_temp.mc('s11');
  fails := fails || coalesce(pg_temp.mc_eq('Z4 a rejection made while it was vacant stands', v, e16 || '/rejected/-'), '[missed_checkin_sick_call_regression.sql Z4 failure (message had a NULL part)]');
  select count(*) into v_n from public.shift_awaiting_reauthorisation where shift_id = pg_temp.mc('s11');
  fails := fails || coalesce(pg_temp.mc_eq('Z4b and is not queued again', v_n::text, '0'), '[missed_checkin_sick_call_regression.sql Z4b failure (message had a NULL part)]');

  -- X: the swap that can no longer happen
  v := pg_temp.mc_as(mgrA, format('select public.report_shift_absence(%L, %L, %L)', pg_temp.mc('s8'), 'declined', null));
  select string_agg(status, ',') into v from public.shift_swap_requests where shift_id = pg_temp.mc('s8');
  fails := fails || coalesce(pg_temp.mc_eq('X1 the open swap request is cancelled', v, 'cancelled'), '[missed_checkin_sick_call_regression.sql X1 failure (message had a NULL part)]');
  select count(*) into v_n from public.notifications where user_id = pg_temp.mc('w3') and title = 'Shift swap cancelled';
  fails := fails || coalesce(pg_temp.mc_eq('X2 the colleague is told', v_n::text, '1'), '[missed_checkin_sick_call_regression.sql X2 failure (message had a NULL part)]');

  -- E: a sick call left on a shift that has ended
  insert into public.shift_sick_calls (tenant_id, shift_id, employee_id, kind, reported_via)
  values (tA, pg_temp.mc('s9'), e21, 'sick', 'office') returning id into v_id;
  v := pg_temp.mc_as(mgrA, format('select public.approve_sick_call_cover(%L, %L::uuid[], %L, %L)', v_id, array[e20], null, null));
  fails := fails || coalesce(pg_temp.mc_eq('E1 an ended shift is not offered', v, 'err:shift_ended'), '[missed_checkin_sick_call_regression.sql E1 failure (message had a NULL part)]');
  perform public.sweep_missed_checkins();
  select status || '/' || coalesce(close_note, '-') into v from public.shift_sick_calls where id = v_id;
  fails := fails || coalesce(pg_temp.mc_eq('E2 the sweep closes it', v, 'closed/The shift ended without cover.'), '[missed_checkin_sick_call_regression.sql E2 failure (message had a NULL part)]');

  -- S18: an approved shift is still before delivery, so it can be called off too
  v := pg_temp.mc_as(mgrA, format('select public.report_shift_absence(%L, %L, %L)', pg_temp.mc('m10'), 'sick', null));
  fails := fails || coalesce(pg_temp.mc_re('S18 an approved shift', v, '^ok:.*awaiting_approval'), '[missed_checkin_sick_call_regression.sql S18 failure (message had a NULL part)]');

  -- S17: a 24-hour shift (end = start) an hour in has not ended
  v := pg_temp.mc_as(mgrA, format('select public.report_shift_absence(%L, %L, %L)', pg_temp.mc('s10'), 'sick', null));
  fails := fails || coalesce(pg_temp.mc_re('S17 a 24-hour shift an hour in', v, '^ok:.*awaiting_approval'), '[missed_checkin_sick_call_regression.sql S17 failure (message had a NULL part)]');

  if fails is distinct from '' then
    raise exception 'missed check-in and sick call regression failed: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'missed check-in and sick call regression: all checks passed';
end $$;

rollback;

-- 20261224000400_client_observations: clinical observations (vitals, blood glucose, bowel, fluid, weight) are read by
-- staff, office readers, the client's assigned coordinator and a worker rostered or assigned to the client; they are
-- written only through the phone's worker_mobile_* functions (the session's worker, on a shift they are checked in to
-- today, an active chart of the client, one reading per kind per shift) and the web's observation_* functions (staff
-- and the client's coordinator; marking one entered in error is staff only); a reading outside the client's
-- thresholds alerts the managers and the client's coordinators once. Runs in CI against a database built from
-- migrations; everything is rolled back.
--
-- Pins:
--   R  reads: the manager, the company admin, the client's coordinator, the viewer, the auditor, the rostered worker
--      and the assigned worker read client one's observations and settings; a worker rostered only to another client,
--      another client's coordinator, tenant B's manager and worker, and a family login read none; anon reads nothing
--   D  no client role inserts, updates or deletes either table directly
--   M  the phone: the chart lists the client's active charts and the last reading of each; recording writes one row per
--      kind, a retry updates it (no second row), and the response carries each kind's breaches; refused: a bad or
--      revoked session, another worker's shift, a shift not checked in to, a cancelled one, one three days old, a
--      kind that is not an active chart, an unknown field, a value out of range or not a number, a diastolic not
--      below the systolic, two readings of one kind, more than five, an empty list, a time before the shift; a
--      retry keeps the reading's time; once the shift is completed the same values pass again and a change is refused
--   A  alerts: a reading outside a threshold records the breach and notifies the managers (Client Management link)
--      and the client's coordinator (coordination link) once; a retry with the same values notifies nobody; a new
--      breach on the retry notifies again for that breach only; a reading of a client with no thresholds breaches
--      nothing and notifies nobody; tenant B's people are never notified
--   W  the web: the manager and the client's coordinator record; a worker, the viewer, the auditor, a manager-auditor
--      and another client's coordinator may not; tenant B's manager, a family login and a soft-deleted client get
--      'client not found'; a future time or one over a year ago is refused
--   V  entered in error: only staff, with a reason; once only; tenant B's manager gets 'observation not found'; the
--      reading leaves the phone's last readings
--   S  settings: the manager and the coordinator save charts and thresholds; a worker and the viewer may not; an
--      unknown chart or threshold, a repeated chart, a minimum not below its maximum, a threshold out of range or not
--      a number are refused; a threshold set to null is cleared
--   T  as the owner (past RLS): a reading starts recorded with nothing alerted, for a client of its organisation; its
--      client, kind, shift and recorder do not change; one entered in error does not change; marking it in error
--      changes nothing else; an alert sent stays recorded; a row holds only its kind's values; a reading is not
--      deleted or truncated, but goes with its client
--   G  catalogue: both tables RLS, row-audited, auditor-blocked, select-only for clients, not truncatable by the service role; the
--      two phone functions are the only new anon-executable ones; the helpers are not client-callable; every new
--      definer function pins its search_path

begin;

create temp table ob_fail (msg text) on commit drop;
create temp table ob_res (probe text) on commit drop;
create temp table ob_ids (k text primary key, v uuid) on commit drop;
create temp table ob_tok (k text primary key, v text) on commit drop;
grant insert, select, update on ob_fail, ob_res, ob_ids, ob_tok to authenticated, anon;

create function pg_temp.ob(k text) returns uuid language sql stable as $f$ select v from ob_ids where ob_ids.k = $1 $f$;
create function pg_temp.ob_t(k text) returns text language sql stable as $f$ select v from ob_tok where ob_tok.k = $1 $f$;

-- run `p_sql` (one value) as `p_uid` (null: anon) and keep its effect: the value as text, or 'err:<sqlstate>'
create function pg_temp.ob_do(p_uid uuid, p_sql text) returns text
language plpgsql as $f$
declare v text; v_state text;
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
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate;
    v := 'err:' || v_state;
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('request.jwt.claims', null, true);
  return coalesce(v, '<null>');
end $f$;

-- run a write as `p_uid` (null: anon) and undo it: 'rows:<n>' or 'err:<sqlstate>'
create function pg_temp.ob_try(p_uid uuid, p_sql text) returns text
language plpgsql as $f$
declare n bigint; v text; v_state text; v_msg text; v_detail text;
begin
  if p_uid is null then
    perform set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
    perform set_config('role', 'anon', true);
  else
    perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
    perform set_config('role', 'authenticated', true);
  end if;
  begin
    execute p_sql;
    get diagnostics n = row_count;
    raise exception using errcode = 'P0001', message = 'ob_undo', detail = n::text;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_detail = pg_exception_detail;
    if v_state = 'P0001' and v_msg = 'ob_undo' then v := 'rows:' || v_detail; else v := 'err:' || v_state; end if;
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('request.jwt.claims', null, true);
  return coalesce(v, 'err:<null>');
end $f$;

-- run `p_sql` as `p_uid` (null: anon) and undo it: the refusal's message, or 'no error'
create function pg_temp.ob_msg(p_uid uuid, p_sql text) returns text
language plpgsql as $f$
declare v text; v_msg text;
begin
  if p_uid is null then
    perform set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
    perform set_config('role', 'anon', true);
  else
    perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
    perform set_config('role', 'authenticated', true);
  end if;
  begin
    execute p_sql;
    raise exception using errcode = 'P0001', message = 'ob_undo';
  exception when others then
    get stacked diagnostics v_msg = message_text;
    v := case when v_msg = 'ob_undo' then 'no error' else v_msg end;
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('request.jwt.claims', null, true);
  return coalesce(v, '<null>');
end $f$;

-- run `p_sql` as the owner (triggers on, past RLS) and undo it: 'rows:<n>' or 'err:<sqlstate>'
create function pg_temp.ob_owner(p_sql text) returns text
language plpgsql as $f$
declare n bigint; v text; v_state text; v_msg text; v_detail text;
begin
  begin
    execute p_sql;
    get diagnostics n = row_count;
    raise exception using errcode = 'P0001', message = 'ob_undo', detail = n::text;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_detail = pg_exception_detail;
    if v_state = 'P0001' and v_msg = 'ob_undo' then v := 'rows:' || v_detail; else v := 'err:' || v_state; end if;
  end;
  return coalesce(v, 'err:<null>');
end $f$;

create function pg_temp.ob_expect(p_label text, p_got text, p_expected text) returns void
language plpgsql as $f$
begin
  insert into ob_res values (p_label);
  if p_got is distinct from p_expected then
    insert into ob_fail values (coalesce(format('[%s: got %s, expected %s]', p_label, p_got, p_expected),
                                         '[client_observations_regression.sql: a probe message had a NULL part]'));
  end if;
end $f$;

-- the phone's call, as anon with a session token
create function pg_temp.ob_rec(p_tok text, p_shift uuid, p_obs jsonb) returns text language sql stable as $f$
  select format('select public.worker_mobile_record_observations(%L, %L, %L)::text', p_tok, p_shift, p_obs)
$f$;

-- fixtures, written as the owner with triggers off
do $$
declare
  t uuid := gen_random_uuid(); tb uuid := gen_random_uuid(); k text; v_today date;
begin
  set local session_replication_role = replica;
  insert into ob_ids values ('t', t), ('tb', tb), ('tc', gen_random_uuid()), ('c6', gen_random_uuid()), ('cc', gen_random_uuid());
  foreach k in array array['c1', 'c2', 'c5', 'cb', 'e1', 'e2', 'e3', 'eb', 's1', 's1b', 's1c', 's1old', 's2', 'sb', 's1y', 's1sick', 's1appr', 's1lock', 's_c5'] loop
    insert into ob_ids values (k, gen_random_uuid());
  end loop;
  insert into public.tenants (id, name, slug) values
    (t, 'OB Care', 'ob-' || substr(md5(random()::text), 1, 10)),
    (tb, 'OB Other', 'oc-' || substr(md5(random()::text), 1, 10)),
    (pg_temp.ob('tc'), 'OB Closing', 'od-' || substr(md5(random()::text), 1, 10));
  v_today := (now() at time zone coalesce(public.tenant_tz(t), 'Australia/Sydney'))::date;
  foreach k in array array['mgr', 'adm', 'coord', 'coord2', 'w1', 'w2', 'w3', 'viewer', 'aud', 'mgraud', 'fam', 'mgrb', 'wb', 'coordx', 'coordb'] loop
    insert into ob_ids values (k, gen_random_uuid());
    insert into auth.users (id, aud, role, email, created_at, updated_at)
    values (pg_temp.ob(k), 'authenticated', 'authenticated', k || '-' || pg_temp.ob(k) || '@ob.test', now(), now());
    insert into public.profiles (id, tenant_id, full_name)
    values (pg_temp.ob(k), case when k in ('mgrb', 'wb', 'coordb') then tb when k = 'fam' then null else t end, k)
    on conflict (id) do update set tenant_id = excluded.tenant_id;
  end loop;
  insert into public.user_roles (user_id, role) values
    (pg_temp.ob('mgr'), 'manager'), (pg_temp.ob('adm'), 'company_admin'), (pg_temp.ob('coord'), 'employee'),
    (pg_temp.ob('coord2'), 'employee'), (pg_temp.ob('w1'), 'employee'), (pg_temp.ob('w2'), 'employee'),
    (pg_temp.ob('w3'), 'employee'), (pg_temp.ob('viewer'), 'viewer'), (pg_temp.ob('aud'), 'auditor'),
    (pg_temp.ob('mgraud'), 'manager'), (pg_temp.ob('mgraud'), 'auditor'), (pg_temp.ob('fam'), 'family'),
    (pg_temp.ob('mgrb'), 'manager'), (pg_temp.ob('wb'), 'employee'), (pg_temp.ob('coordx'), 'employee'), (pg_temp.ob('coordb'), 'employee');
  insert into public.clients (id, tenant_id, name) values
    (pg_temp.ob('c1'), t, 'Olive Client'), (pg_temp.ob('c2'), t, 'Pat Client'), (pg_temp.ob('c5'), t, 'Gone Client'),
    (pg_temp.ob('cb'), tb, 'Other Client'), (pg_temp.ob('c6'), t, 'Leaving Client'), (pg_temp.ob('cc'), pg_temp.ob('tc'), 'Closing Client');
  -- one reading each for the client and the organisation the T probes delete
  insert into public.client_observations (tenant_id, client_id, kind, observed_at, source, recorded_by, weight_kg) values
    (t, pg_temp.ob('c6'), 'weight', now(), 'web', pg_temp.ob('mgr'), 60),
    (pg_temp.ob('tc'), pg_temp.ob('cc'), 'weight', now(), 'web', pg_temp.ob('mgr'), 61);
  update public.clients set deleted_at = now() where id = pg_temp.ob('c5');
  insert into public.employees (id, tenant_id, full_name, user_id, is_active) values
    (pg_temp.ob('e1'), t, 'Worker One', pg_temp.ob('w1'), true), (pg_temp.ob('e2'), t, 'Worker Two', pg_temp.ob('w2'), true),
    (pg_temp.ob('e3'), t, 'Worker Three', pg_temp.ob('w3'), true), (pg_temp.ob('eb'), tb, 'Worker B', pg_temp.ob('wb'), true);
  insert into public.client_assignments (tenant_id, client_id, employee_id, is_active)
  values (t, pg_temp.ob('c1'), pg_temp.ob('e3'), true);
  insert into public.client_shifts (id, tenant_id, client_id, employee_id, shift_date, start_time, end_time, status) values
    (pg_temp.ob('s1'), t, pg_temp.ob('c1'), pg_temp.ob('e1'), v_today, '09:00', '11:00', 'scheduled'),
    (pg_temp.ob('s1b'), t, pg_temp.ob('c1'), pg_temp.ob('e1'), v_today, '13:00', '14:00', 'scheduled'),
    (pg_temp.ob('s1c'), t, pg_temp.ob('c1'), pg_temp.ob('e1'), v_today, '15:00', '16:00', 'cancelled'),
    (pg_temp.ob('s1old'), t, pg_temp.ob('c1'), pg_temp.ob('e1'), v_today - 2, '09:00', '11:00', 'scheduled'),
    (pg_temp.ob('s1y'), t, pg_temp.ob('c1'), pg_temp.ob('e1'), v_today - 1, '09:00', '11:00', 'scheduled'),
    (pg_temp.ob('s1sick'), t, pg_temp.ob('c1'), pg_temp.ob('e1'), v_today, '17:00', '18:00', 'sick'),
    (pg_temp.ob('s1appr'), t, pg_temp.ob('c1'), pg_temp.ob('e1'), v_today, '19:00', '20:00', 'approved'),
    (pg_temp.ob('s1lock'), t, pg_temp.ob('c1'), pg_temp.ob('e1'), v_today, '21:00', '22:00', 'scheduled'),
    (pg_temp.ob('s_c5'), t, pg_temp.ob('c5'), pg_temp.ob('e1'), v_today, '06:00', '07:00', 'scheduled'),
    (pg_temp.ob('s2'), t, pg_temp.ob('c2'), pg_temp.ob('e2'), v_today, '09:00', '11:00', 'scheduled'),
    (pg_temp.ob('sb'), tb, pg_temp.ob('cb'), pg_temp.ob('eb'), v_today, '09:00', '11:00', 'scheduled');
  -- checked in to every shift but s1b (each record closed: since 20261225014700 a worker has one open record at a
  -- time, and recording an observation needs only a check-in on the shift)
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out)
  select s.tenant_id, s.client_id, s.employee_id, s.id, now() - interval '1 hour', now() - interval '1 minute'
    from public.client_shifts s where s.id in (pg_temp.ob('s1'), pg_temp.ob('s1c'), pg_temp.ob('s1old'), pg_temp.ob('s2'), pg_temp.ob('sb'),
                                               pg_temp.ob('s1y'), pg_temp.ob('s1sick'), pg_temp.ob('s1appr'), pg_temp.ob('s1lock'), pg_temp.ob('s_c5'));
  update public.client_shifts set is_locked = true where id = pg_temp.ob('s1lock');
  insert into public.coordinator_assignments (tenant_id, user_id, client_id, is_active, start_date) values
    (t, pg_temp.ob('coord'), pg_temp.ob('c1'), true, current_date - 30), (t, pg_temp.ob('coord2'), pg_temp.ob('c2'), true, current_date - 30),
    -- an ended assignment, and one whose login belongs to tenant B: neither is alerted
    (t, pg_temp.ob('coordx'), pg_temp.ob('c1'), false, current_date - 30), (t, pg_temp.ob('coordb'), pg_temp.ob('c1'), true, current_date - 30);
  -- phone sessions
  foreach k in array array['w1', 'w2', 'wb', 'w1revoked'] loop
    insert into ob_tok values (k, 'ob-' || k || '-' || md5(random()::text));
  end loop;
  insert into public.worker_mobile_sessions (tenant_id, employee_id, session_token_hash, expires_at, revoked_at) values
    (t, pg_temp.ob('e1'), encode(sha256(convert_to(pg_temp.ob_t('w1'), 'UTF8')), 'hex'), now() + interval '1 day', null),
    (t, pg_temp.ob('e2'), encode(sha256(convert_to(pg_temp.ob_t('w2'), 'UTF8')), 'hex'), now() + interval '1 day', null),
    (tb, pg_temp.ob('eb'), encode(sha256(convert_to(pg_temp.ob_t('wb'), 'UTF8')), 'hex'), now() + interval '1 day', null),
    (t, pg_temp.ob('e1'), encode(sha256(convert_to(pg_temp.ob_t('w1revoked'), 'UTF8')), 'hex'), now() + interval '1 day', now());
  -- the two clients' charts: client one keeps vitals and glucose, with thresholds; client two keeps weight, none set
  insert into public.client_observation_settings (client_id, tenant_id, charts, systolic_min, systolic_max, spo2_min, bgl_min, bgl_max)
  values (pg_temp.ob('c1'), t, array['vitals', 'glucose'], 90, 160, 92, 4.0, 15.0),
         (pg_temp.ob('c2'), t, array['weight'], null, null, null, null, null),
         (pg_temp.ob('cb'), tb, array['vitals'], 90, 120, null, null, null);
  set local session_replication_role = origin;
end $$;

do $$
declare
  t uuid := pg_temp.ob('t'); c1 uuid := pg_temp.ob('c1'); c2 uuid := pg_temp.ob('c2'); c5 uuid := pg_temp.ob('c5');
  cb uuid := pg_temp.ob('cb'); s1 uuid := pg_temp.ob('s1'); s2 uuid := pg_temp.ob('s2'); sb uuid := pg_temp.ob('sb');
  tok1 text := pg_temp.ob_t('w1'); tok2 text := pg_temp.ob_t('w2'); tokb text := pg_temp.ob_t('wb');
  v text; v_id uuid; v_web uuid; who text; v_notes0 int; v_n int;
  q_obs text := 'select count(*)::text from public.client_observations where client_id = %L';
  q_set text := 'select count(*)::text from public.client_observation_settings where client_id = %L';
  vit jsonb := '{"kind": "vitals", "systolic": 170, "diastolic": 85, "pulse": 72, "spo2": 96}';
  glu jsonb := '{"kind": "glucose", "bgl": 6.2, "bgl_timing": "before_meal"}';
begin
  -- ---- M: the phone records ------------------------------------------------------------------------------------
  v := pg_temp.ob_do(null, format('select public.worker_mobile_observation_chart(%L, %L)::text', tok1, s1));
  perform pg_temp.ob_expect('M the chart lists client one''s active charts, nothing recorded yet', v, '{"last": {}, "charts": ["vitals", "glucose"]}');
  select count(*) into v_notes0 from public.notifications where tenant_id = t;
  v := pg_temp.ob_do(null, pg_temp.ob_rec(tok1, s1, jsonb_build_array(vit, glu)));
  perform pg_temp.ob_expect('M recording vitals and glucose: two rows, the high systolic is a breach',
    (v::jsonb - 'notified')::text, '{"breaches": {"vitals": ["systolic_high"], "glucose": []}, "recorded": 2}');
  perform pg_temp.ob_expect('M two rows for the shift',
    (select string_agg(kind || '/' || source || '/' || (employee_id = pg_temp.ob('e1'))::text, ',' order by kind)
       from public.client_observations where shift_id = s1), 'glucose/worker_mobile/true,vitals/worker_mobile/true');
  -- ---- A: alerts -------------------------------------------------------------------------------------------------
  perform pg_temp.ob_expect('A the breach notified the managers and the coordinator, once each',
    (select string_agg(p.full_name, ',' order by p.full_name) from public.notifications n join public.profiles p on p.id = n.user_id
      where n.tenant_id = t and n.title like 'Observation outside Olive Client%'), 'adm,coord,mgr,mgraud');
  perform pg_temp.ob_expect('A the manager''s link opens Client Management, the coordinator''s the coordination workspace',
    (select string_agg(p.full_name || '=' || n.link, ' ' order by p.full_name) from public.notifications n join public.profiles p on p.id = n.user_id
      where n.tenant_id = t and n.title like 'Observation outside%' and p.full_name in ('mgr', 'coord')),
    format('coord=/coordination?client=%s&tab=observations mgr=/client-management?tab=observations&client=%s', c1, c1));
  perform pg_temp.ob_expect('A the message names the reading and the breach',
    (select n.message like 'Vital signs BP 170/85, pulse 72, SpO2 96% at % systolic high.' from public.notifications n
      join public.profiles p on p.id = n.user_id where n.tenant_id = t and p.full_name = 'mgr' and n.title like 'Observation outside%')::text, 'true');
  perform pg_temp.ob_expect('A the breach is recorded as alerted',
    (select format('%s/%s', breaches, alerted_breaches) from public.client_observations where shift_id = s1 and kind = 'vitals'),
    '{systolic_high}/{systolic_high}');
  select count(*) into v_n from public.notifications where tenant_id = t;
  v := pg_temp.ob_do(null, pg_temp.ob_rec(tok1, s1, jsonb_build_array(vit)));
  perform pg_temp.ob_expect('A the phone is not told who was notified', coalesce(v::jsonb->>'notified', 'absent'), 'absent');
  perform pg_temp.ob_expect('M the same values again change nothing (one vitals row)',
    (select count(*)::text from public.client_observations where shift_id = s1 and kind = 'vitals'), '1');
  perform pg_temp.ob_expect('A ... and adds no notification', (select (count(*) - v_n)::text from public.notifications where tenant_id = t), '0');
  v := pg_temp.ob_do(null, pg_temp.ob_rec(tok1, s1, jsonb_build_array(vit || '{"spo2": 90}')));
  perform pg_temp.ob_expect('M a changed reading is recorded as a new one: SpO2 90',
    (select format('%s/%s', count(*), max(spo2)) from public.client_observations where shift_id = s1 and kind = 'vitals' and status = 'recorded'), '1/90');
  perform pg_temp.ob_expect('M ... and the earlier one stays, marked replaced, with its values',
    (select format('%s/%s/%s', count(*), max(spo2), max(void_reason)) from public.client_observations where shift_id = s1 and kind = 'vitals' and status = 'entered_in_error'),
    '1/96/Replaced by a corrected reading from the same shift');
  perform pg_temp.ob_expect('A a new breach on the retry notifies the four again',
    (select (count(*) - v_n)::text from public.notifications where tenant_id = t), '4');
  perform pg_temp.ob_expect('A ... naming both breaches of the new reading',
    (select format('%s/%s', count(*), bool_and(n.message like '%: spo2 low, systolic high.')) from public.notifications n
      where n.tenant_id = t and n.title like 'Observation outside%' and n.message like '%SpO2 90%'), '4/t');
  perform pg_temp.ob_expect('A both breaches are recorded and alerted',
    (select format('%s/%s', breaches, alerted_breaches) from public.client_observations where shift_id = s1 and kind = 'vitals' and status = 'recorded'),
    '{spo2_low,systolic_high}/{spo2_low,systolic_high}');
  perform pg_temp.ob_expect('A an ended coordinator assignment and a coordinator of another organisation are not alerted',
    (select count(*)::text from public.notifications n where n.user_id in (pg_temp.ob('coordx'), pg_temp.ob('coordb'))), '0');
  perform pg_temp.ob_expect('A tenant B''s people are never notified',
    (select count(*)::text from public.notifications n where n.user_id in (pg_temp.ob('mgrb'), pg_temp.ob('wb'))), '0');
  -- client two keeps weight, with no thresholds
  v := pg_temp.ob_do(null, pg_temp.ob_rec(tok2, s2, jsonb_build_array(jsonb_build_object('kind', 'weight', 'weight_kg', 182.4, 'observed_at', now() - interval '30 minutes'))));
  perform pg_temp.ob_expect('A a client with no thresholds: no breach, nobody notified', v, '{"breaches": {"weight": []}, "recorded": 1}');
  v := pg_temp.ob_do(null, format('select public.worker_mobile_observation_chart(%L, %L)::text', tok1, s1));
  perform pg_temp.ob_expect('M the chart now shows the last reading of each kind, from this shift',
    (select format('%s/%s/%s', v::jsonb->'last'->'vitals'->>'systolic', v::jsonb->'last'->'glucose'->>'bgl', v::jsonb->'last'->'vitals'->>'this_shift')), '170/6.2/true');

  -- ---- M: the phone's refusals ---------------------------------------------------------------------------------
  perform pg_temp.ob_expect('M a bad session', pg_temp.ob_msg(null, pg_temp.ob_rec('not-a-token', s1, jsonb_build_array(glu))), 'Invalid or expired session');
  perform pg_temp.ob_expect('M a revoked session', pg_temp.ob_msg(null, pg_temp.ob_rec(pg_temp.ob_t('w1revoked'), s1, jsonb_build_array(glu))), 'Invalid or expired session');
  perform pg_temp.ob_expect('M a bad session reads no chart',
    pg_temp.ob_msg(null, format('select public.worker_mobile_observation_chart(%L, %L)', 'not-a-token', s1)), 'Invalid or expired session');
  perform pg_temp.ob_expect('M another worker''s shift', pg_temp.ob_msg(null, pg_temp.ob_rec(tok2, s1, jsonb_build_array(glu))), 'Shift not found for this worker');
  perform pg_temp.ob_expect('M another worker''s shift has no chart either',
    pg_temp.ob_msg(null, format('select public.worker_mobile_observation_chart(%L, %L)', tok2, s1)), 'Shift not found for this worker');
  perform pg_temp.ob_expect('M tenant B''s worker on tenant A''s shift', pg_temp.ob_msg(null, pg_temp.ob_rec(tokb, s2, '[{"kind": "weight", "weight_kg": 80}]')), 'Shift not found for this worker');
  perform pg_temp.ob_expect('M a shift not checked in to', pg_temp.ob_msg(null, pg_temp.ob_rec(tok1, pg_temp.ob('s1b'), jsonb_build_array(glu))),
    'check in to the shift before recording observations');
  perform pg_temp.ob_expect('M a cancelled shift', pg_temp.ob_msg(null, pg_temp.ob_rec(tok1, pg_temp.ob('s1c'), jsonb_build_array(glu))),
    'observations are recorded on a shift you are working today');
  perform pg_temp.ob_expect('M a shift two days old', pg_temp.ob_msg(null, pg_temp.ob_rec(tok1, pg_temp.ob('s1old'), jsonb_build_array(glu))),
    'observations are recorded on a shift you are working today');
  foreach v in array array['s1sick', 's1appr', 's1lock'] loop
    perform pg_temp.ob_expect('M a shift that is ' || v, pg_temp.ob_msg(null, pg_temp.ob_rec(tok1, pg_temp.ob(v), jsonb_build_array(glu))),
      'observations are recorded on a shift you are working today');
  end loop;
  perform pg_temp.ob_expect('M a shift of a soft-deleted client', pg_temp.ob_msg(null, pg_temp.ob_rec(tok1, pg_temp.ob('s_c5'), jsonb_build_array(glu))),
    'Shift not found for this worker');
  -- yesterday's shift (completed this morning) is still open for observations, until it is completed
  perform pg_temp.ob_expect('M yesterday''s shift takes observations',
    pg_temp.ob_do(null, pg_temp.ob_rec(tok1, pg_temp.ob('s1y'), '[{"kind": "vitals", "pulse": 70}]')), '{"breaches": {"vitals": []}, "recorded": 1}');
  perform set_config('session_replication_role', 'replica', true);
  update public.client_shifts set status = 'completed' where id = pg_temp.ob('s1y');
  perform set_config('session_replication_role', 'origin', true);
  perform pg_temp.ob_expect('M a completed shift takes no new kind',
    pg_temp.ob_msg(null, pg_temp.ob_rec(tok1, pg_temp.ob('s1y'), jsonb_build_array(glu))), 'the shift is completed: observations are recorded before it is completed');
  perform pg_temp.ob_expect('M ... but the same values again',
    pg_temp.ob_try(null, pg_temp.ob_rec(tok1, pg_temp.ob('s1y'), '[{"kind": "vitals", "pulse": 70}]')), 'rows:1');
  perform pg_temp.ob_expect('M a kind that is not an active chart', pg_temp.ob_msg(null, pg_temp.ob_rec(tok1, s1, '[{"kind": "weight", "weight_kg": 80}]')),
    'the weight chart is not kept for this client');
  perform pg_temp.ob_expect('M an unknown kind', pg_temp.ob_msg(null, pg_temp.ob_rec(tok1, s1, '[{"kind": "mood"}]')), 'unknown observation kind: mood');
  perform pg_temp.ob_expect('M a field of another kind', pg_temp.ob_msg(null, pg_temp.ob_rec(tok1, s1, '[{"kind": "glucose", "bgl": 6, "weight_kg": 80}]')),
    'weight_kg is not a glucose field');
  perform pg_temp.ob_expect('M a value out of range', pg_temp.ob_msg(null, pg_temp.ob_rec(tok1, s1, '[{"kind": "vitals", "pulse": 400}]')),
    'pulse must be between 20 and 250');
  perform pg_temp.ob_expect('M a temperature out of range', pg_temp.ob_msg(null, pg_temp.ob_rec(tok1, s1, '[{"kind": "vitals", "temperature": 52}]')),
    'temperature must be between 30.0 and 45.0');
  perform pg_temp.ob_expect('M a value that is not a number', pg_temp.ob_msg(null, pg_temp.ob_rec(tok1, s1, '[{"kind": "vitals", "pulse": "fast"}]')),
    'an observation value is not a valid number, yes/no or time');
  perform pg_temp.ob_expect('M a diastolic not below the systolic', pg_temp.ob_msg(null, pg_temp.ob_rec(tok1, s1, '[{"kind": "vitals", "systolic": 120, "diastolic": 120}]')),
    'diastolic blood pressure must be lower than systolic');
  perform pg_temp.ob_expect('M a reading with no value', pg_temp.ob_msg(null, pg_temp.ob_rec(tok1, s1, '[{"kind": "glucose", "bgl_timing": "fasting"}]')),
    'a glucose observation needs a value');
  perform pg_temp.ob_expect('M a bad glucose timing', pg_temp.ob_msg(null, pg_temp.ob_rec(tok1, s1, '[{"kind": "glucose", "bgl": 5, "bgl_timing": "lunch"}]')),
    'blood glucose timing is fasting, before_meal, after_meal, bedtime or other');
  perform pg_temp.ob_expect('M two readings of one kind', pg_temp.ob_msg(null, pg_temp.ob_rec(tok1, s1, jsonb_build_array(glu, glu))),
    'at most one observation of each kind per shift');
  perform pg_temp.ob_expect('M more than five', pg_temp.ob_msg(null, pg_temp.ob_rec(tok1, s1, jsonb_build_array(glu, glu, glu, glu, glu, glu))),
    'at most one observation of each kind per shift');
  perform pg_temp.ob_expect('M an empty list', pg_temp.ob_msg(null, pg_temp.ob_rec(tok1, s1, '[]')), 'send the observations as a list');
  perform pg_temp.ob_expect('M not a list', pg_temp.ob_msg(null, pg_temp.ob_rec(tok1, s1, glu)), 'send the observations as a list');
  -- the worker checked in an hour ago
  perform pg_temp.ob_expect('M a time before the check-in',
    pg_temp.ob_msg(null, pg_temp.ob_rec(tok1, s1, jsonb_build_array(glu || jsonb_build_object('observed_at', now() - interval '2 hours')))),
    'an observation''s time is after you checked in and not in the future');
  perform pg_temp.ob_expect('M a time in the future',
    pg_temp.ob_msg(null, pg_temp.ob_rec(tok1, s1, jsonb_build_array(glu || jsonb_build_object('observed_at', now() + interval '1 hour')))),
    'an observation''s time is after you checked in and not in the future');
  perform pg_temp.ob_expect('M a time since the check-in',
    pg_temp.ob_try(null, pg_temp.ob_rec(tok1, s1, jsonb_build_array(glu || jsonb_build_object('observed_at', now() - interval '30 minutes')))), 'rows:1');
  -- once the shift is completed: the same values again pass (a lost answer), a change does not; a retry keeps the time
  v := pg_temp.ob_do(null, pg_temp.ob_rec(tok2, s2, '[{"kind": "weight", "weight_kg": 182.4}]'));
  perform pg_temp.ob_expect('M a retry without a time keeps the reading and its time (half an hour ago)',
    (select format('%s/%s', count(*), bool_and(observed_at = now() - interval '30 minutes')) from public.client_observations where shift_id = s2 and kind = 'weight'), '1/t');
  -- (the shift's status set directly, past its triggers: only the status matters here)
  perform set_config('session_replication_role', 'replica', true);
  update public.client_shifts set status = 'completed' where id = s2;
  perform set_config('session_replication_role', 'origin', true);
  perform pg_temp.ob_expect('M a completed shift takes the same values again',
    pg_temp.ob_try(null, pg_temp.ob_rec(tok2, s2, '[{"kind": "weight", "weight_kg": 182.4}]')), 'rows:1');
  perform pg_temp.ob_expect('M a completed shift refuses a changed value',
    pg_temp.ob_msg(null, pg_temp.ob_rec(tok2, s2, '[{"kind": "weight", "weight_kg": 92.4}]')),
    'the shift is completed: ask a manager to mark the weight reading entered in error');
  perform pg_temp.ob_expect('M a completed shift refuses a changed note too',
    pg_temp.ob_try(null, pg_temp.ob_rec(tok2, s2, '[{"kind": "weight", "weight_kg": 182.4, "note": "re-weighed"}]')), 'err:55000');
  perform set_config('session_replication_role', 'replica', true);
  update public.client_shifts set status = 'scheduled' where id = s2;
  perform set_config('session_replication_role', 'origin', true);
  -- the shift moved to worker one after worker two recorded on it: worker one cannot overwrite worker two's reading
  perform set_config('session_replication_role', 'replica', true);
  update public.client_shifts set employee_id = pg_temp.ob('e1') where id = s2;
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in) values (t, c2, pg_temp.ob('e1'), s2, now());
  perform set_config('session_replication_role', 'origin', true);
  perform pg_temp.ob_expect('M a reading another worker recorded on the shift is not overwritten',
    pg_temp.ob_msg(null, pg_temp.ob_rec(tok1, s2, '[{"kind": "weight", "weight_kg": 70}]')), 'this shift''s weight observation was recorded by another worker');
  perform set_config('session_replication_role', 'replica', true);
  update public.client_shifts set employee_id = pg_temp.ob('e2') where id = s2;
  delete from public.client_attendance where shift_id = s2 and employee_id = pg_temp.ob('e1');
  perform set_config('session_replication_role', 'origin', true);
  perform pg_temp.ob_expect('M a refused list writes nothing (the good reading before the bad one is undone)',
    pg_temp.ob_try(null, pg_temp.ob_rec(tok2, s2, '[{"kind": "weight", "weight_kg": 81}, {"kind": "vitals", "pulse": 70}]')), 'err:22023');
  perform pg_temp.ob_expect('M ... and the first reading is as it was',
    (select weight_kg::text from public.client_observations where shift_id = s2 and kind = 'weight'), '182.4');

  -- ---- R -------------------------------------------------------------------------------------------------------
  foreach who in array array['mgr', 'adm', 'coord', 'viewer', 'aud', 'w1', 'w3'] loop
    perform pg_temp.ob_expect('R ' || who || ' reads client one''s observations', pg_temp.ob_do(pg_temp.ob(who), format(q_obs, c1)), '4');
    perform pg_temp.ob_expect('R ' || who || ' reads client one''s settings', pg_temp.ob_do(pg_temp.ob(who), format(q_set, c1)), '1');
  end loop;
  foreach who in array array['w2', 'coord2', 'mgrb', 'wb', 'fam'] loop
    perform pg_temp.ob_expect('R ' || who || ' reads client one''s observations', pg_temp.ob_do(pg_temp.ob(who), format(q_obs, c1)), '0');
    perform pg_temp.ob_expect('R ' || who || ' reads client one''s settings', pg_temp.ob_do(pg_temp.ob(who), format(q_set, c1)), '0');
  end loop;
  perform pg_temp.ob_expect('R worker two reads their own client''s', pg_temp.ob_do(pg_temp.ob('w2'), format(q_obs, c2)), '1');
  perform pg_temp.ob_expect('R anon reads nothing', pg_temp.ob_do(null, format(q_obs, c1)), 'err:42501');
  perform pg_temp.ob_expect('R anon reads no settings', pg_temp.ob_do(null, format(q_set, c1)), 'err:42501');

  -- ---- D -------------------------------------------------------------------------------------------------------
  foreach who in array array['mgr', 'coord', 'w1'] loop
    perform pg_temp.ob_expect('D ' || who || ' inserts an observation directly',
      pg_temp.ob_try(pg_temp.ob(who), format('insert into public.client_observations (tenant_id, client_id, kind, observed_at, source, recorded_by, weight_kg) values (%L, %L, ''weight'', now(), ''web'', %L, 70)', t, c1, pg_temp.ob(who))), 'err:42501');
    perform pg_temp.ob_expect('D ' || who || ' updates an observation directly',
      pg_temp.ob_try(pg_temp.ob(who), format('update public.client_observations set note = ''x'' where client_id = %L', c1)), 'err:42501');
    perform pg_temp.ob_expect('D ' || who || ' deletes an observation directly',
      pg_temp.ob_try(pg_temp.ob(who), format('delete from public.client_observations where client_id = %L', c1)), 'err:42501');
    perform pg_temp.ob_expect('D ' || who || ' writes settings directly',
      pg_temp.ob_try(pg_temp.ob(who), format('update public.client_observation_settings set spo2_min = 50 where client_id = %L', c1)), 'err:42501');
  end loop;
  perform pg_temp.ob_expect('D anon inserts settings directly',
    pg_temp.ob_try(null, format('insert into public.client_observation_settings (client_id, tenant_id) values (%L, %L)', c2, t)), 'err:42501');

  -- ---- W: the web ----------------------------------------------------------------------------------------------
  v := pg_temp.ob_do(pg_temp.ob('mgr'), format('select public.observation_record(%L, %L)::text', c1, '{"kind": "glucose", "bgl": 3.1, "note": "Before breakfast"}'));
  perform pg_temp.ob_expect('W the manager records a reading', (v ~ '^[0-9a-f-]{36}$')::text, 'true');
  if v ~ '^[0-9a-f-]{36}$' then v_web := v::uuid; end if;
  perform pg_temp.ob_expect('W it is a web reading by the manager, with the low glucose breach alerted',
    (select format('%s/%s/%s/%s', source, recorded_by = pg_temp.ob('mgr'), breaches, alerted_breaches) from public.client_observations where id = v_web),
    'web/t/{bgl_low}/{bgl_low}');
  -- thresholds are strict: client one's systolic maximum is 160 and its SpO2 minimum 92
  v := pg_temp.ob_do(pg_temp.ob('mgr'), format('select public.observation_record(%L, %L)::text', c1, '{"kind": "vitals", "systolic": 160, "spo2": 92}'));
  perform pg_temp.ob_expect('W a reading at a threshold is recorded', (v ~ '^[0-9a-f-]{36}$')::text, 'true');
  perform pg_temp.ob_expect('W ... within range (no breach at 160/92)',
    (select breaches::text from public.client_observations where client_id = c1 and systolic = 160 and spo2 = 92), '{}');
  perform pg_temp.ob_expect('W one over is a breach',
    pg_temp.ob_try(pg_temp.ob('mgr'), format('do $x$ declare v uuid; begin v := public.observation_record(%L, %L); if (select breaches from public.client_observations where id = v) <> ''{spo2_low,systolic_high}'' then raise exception ''no breach''; end if; end $x$', c1, '{"kind": "vitals", "systolic": 161, "spo2": 91}')), 'rows:0');
  perform pg_temp.ob_expect('W the recorder is not alerted about their own reading; the others are',
    (select string_agg(p.full_name, ',' order by p.full_name) from public.notifications n join public.profiles p on p.id = n.user_id
      where n.tenant_id = t and n.message like 'Blood glucose 3.1 mmol/L%'), 'adm,coord,mgraud');
  v := pg_temp.ob_do(pg_temp.ob('coord'), format('select public.observation_record(%L, %L)::text', c1, '{"kind": "glucose", "bgl": 20}'));
  perform pg_temp.ob_expect('W a coordinator recording a breach is not alerted about it; the managers are',
    (select string_agg(p.full_name, ',' order by p.full_name) from public.notifications n join public.profiles p on p.id = n.user_id
      where n.tenant_id = t and n.message like 'Blood glucose 20.0 mmol/L%'), 'adm,mgr,mgraud');
  perform pg_temp.ob_expect('W the coordinator records for their client',
    pg_temp.ob_try(pg_temp.ob('coord'), format('select public.observation_record(%L, %L)', c1, '{"kind": "weight", "weight_kg": 70}')), 'rows:1');
  foreach who in array array['w1', 'w3', 'viewer', 'aud', 'mgraud', 'coord2'] loop
    perform pg_temp.ob_expect('W ' || who || ' records for client one',
      pg_temp.ob_try(pg_temp.ob(who), format('select public.observation_record(%L, %L)', c1, '{"kind": "weight", "weight_kg": 70}')), 'err:42501');
  end loop;
  foreach who in array array['mgrb', 'fam'] loop
    perform pg_temp.ob_expect('W ' || who || ' records for client one',
      pg_temp.ob_msg(pg_temp.ob(who), format('select public.observation_record(%L, %L)', c1, '{"kind": "weight", "weight_kg": 70}')), 'client not found');
  end loop;
  perform pg_temp.ob_expect('W a soft-deleted client',
    pg_temp.ob_msg(pg_temp.ob('mgr'), format('select public.observation_record(%L, %L)', c5, '{"kind": "weight", "weight_kg": 70}')), 'client not found');
  perform pg_temp.ob_expect('W a time in the future',
    pg_temp.ob_try(pg_temp.ob('mgr'), format('select public.observation_record(%L, %L)', c1, jsonb_build_object('kind', 'weight', 'weight_kg', 70, 'observed_at', now() + interval '1 day'))), 'err:22023');
  perform pg_temp.ob_expect('W a time over a year ago',
    pg_temp.ob_try(pg_temp.ob('mgr'), format('select public.observation_record(%L, %L)', c1, jsonb_build_object('kind', 'weight', 'weight_kg', 70, 'observed_at', now() - interval '400 days'))), 'err:22023');
  perform pg_temp.ob_expect('W anon may not call it',
    pg_temp.ob_try(null, format('select public.observation_record(%L, %L)', c1, '{"kind": "weight", "weight_kg": 70}')), 'err:42501');

  -- ---- V: entered in error -------------------------------------------------------------------------------------
  v_id := (select id from public.client_observations where shift_id = s1 and kind = 'glucose');
  foreach who in array array['coord', 'w1', 'viewer', 'aud', 'mgraud'] loop
    perform pg_temp.ob_expect('V ' || who || ' marks a reading in error',
      pg_temp.ob_try(pg_temp.ob(who), format('select public.observation_void(%L, %L)', v_id, 'Wrong client')), 'err:42501');
  end loop;
  perform pg_temp.ob_expect('V tenant B''s manager',
    pg_temp.ob_msg(pg_temp.ob('mgrb'), format('select public.observation_void(%L, %L)', v_id, 'Wrong client')), 'observation not found');
  perform pg_temp.ob_expect('V without a reason',
    pg_temp.ob_try(pg_temp.ob('mgr'), format('select public.observation_void(%L, %L)', v_id, 'no')), 'err:22023');
  perform pg_temp.ob_expect('V the manager marks it in error',
    pg_temp.ob_do(pg_temp.ob('mgr'), format('select public.observation_void(%L, %L)::text', v_id, 'Meter not calibrated')), '');
  perform pg_temp.ob_expect('V it is kept, marked, with who and why',
    (select format('%s/%s/%s', status, voided_by = pg_temp.ob('mgr'), void_reason) from public.client_observations where id = v_id),
    'entered_in_error/t/Meter not calibrated');
  perform pg_temp.ob_expect('V once only',
    pg_temp.ob_msg(pg_temp.ob('mgr'), format('select public.observation_void(%L, %L)', v_id, 'Meter not calibrated')), 'the observation is already marked entered in error');
  v := pg_temp.ob_do(null, format('select public.worker_mobile_observation_chart(%L, %L)::text', tok1, s1));
  perform pg_temp.ob_expect('V the phone''s last glucose is now the manager''s web reading, not the voided one',
    (v::jsonb->'last'->'glucose'->>'bgl'), '3.1');
  v := pg_temp.ob_do(null, pg_temp.ob_rec(tok1, s1, jsonb_build_array(glu)));
  perform pg_temp.ob_expect('V the shift can record glucose again after its reading was marked in error',
    (select count(*)::text from public.client_observations where shift_id = s1 and kind = 'glucose'), '2');

  -- ---- S: settings ---------------------------------------------------------------------------------------------
  perform pg_temp.ob_expect('S the manager saves client two''s charts and thresholds',
    pg_temp.ob_do(pg_temp.ob('mgr'), format('select public.observation_settings_save(%L, %L, %L)::text', c2, array['weight', 'bowel'], '{"weight_min": 45, "weight_max": 180}')), '');
  perform pg_temp.ob_expect('S they are stored, with who saved them',
    (select format('%s/%s/%s/%s', charts, weight_min, weight_max, updated_by = pg_temp.ob('mgr')) from public.client_observation_settings where client_id = c2),
    '{weight,bowel}/45.0/180.0/t');
  perform pg_temp.ob_expect('S the coordinator saves their client''s',
    pg_temp.ob_try(pg_temp.ob('coord'), format('select public.observation_settings_save(%L, %L, %L)', c1, array['vitals'], '{"systolic_max": 150}')), 'rows:1');
  v := pg_temp.ob_do(pg_temp.ob('mgr'), format('select public.observation_settings_save(%L, %L, %L)::text', c2, array['weight'], '{"weight_min": 45, "weight_max": null}'));
  perform pg_temp.ob_expect('S a threshold set to null is cleared',
    (select format('%s/%s/%s', charts, weight_min, coalesce(weight_max::text, 'cleared')) from public.client_observation_settings where client_id = c2),
    '{weight}/45.0/cleared');
  foreach who in array array['w1', 'w2', 'viewer', 'aud', 'coord2'] loop
    perform pg_temp.ob_expect('S ' || who || ' saves client one''s settings',
      pg_temp.ob_try(pg_temp.ob(who), format('select public.observation_settings_save(%L, %L, %L)', c1, array['vitals'], '{}')), 'err:42501');
  end loop;
  perform pg_temp.ob_expect('S tenant B''s manager',
    pg_temp.ob_msg(pg_temp.ob('mgrb'), format('select public.observation_settings_save(%L, %L, %L)', c1, array['vitals'], '{}')), 'client not found');
  perform pg_temp.ob_expect('S an unknown chart',
    pg_temp.ob_try(pg_temp.ob('mgr'), format('select public.observation_settings_save(%L, %L, %L)', c1, array['mood'], '{}')), 'err:22023');
  perform pg_temp.ob_expect('S a repeated chart',
    pg_temp.ob_try(pg_temp.ob('mgr'), format('select public.observation_settings_save(%L, %L, %L)', c1, array['vitals', 'vitals'], '{}')), 'err:22023');
  perform pg_temp.ob_expect('S an unknown threshold',
    pg_temp.ob_msg(pg_temp.ob('mgr'), format('select public.observation_settings_save(%L, %L, %L)', c1, array['vitals'], '{"spo2_max": 99}')), 'spo2_max is not a threshold');
  perform pg_temp.ob_expect('S a minimum not below its maximum',
    pg_temp.ob_msg(pg_temp.ob('mgr'), format('select public.observation_settings_save(%L, %L, %L)', c1, array['vitals'], '{"pulse_min": 100, "pulse_max": 100}')),
    'the pulse minimum must be below its maximum');
  perform pg_temp.ob_expect('S a threshold out of range',
    pg_temp.ob_msg(pg_temp.ob('mgr'), format('select public.observation_settings_save(%L, %L, %L)', c1, array['vitals'], '{"temperature_max": 50}')),
    'the temperature thresholds must be between 30.0 and 45.0');
  perform pg_temp.ob_expect('S a threshold that is not a number',
    pg_temp.ob_msg(pg_temp.ob('mgr'), format('select public.observation_settings_save(%L, %L, %L)', c1, array['vitals'], '{"pulse_max": "120"}')),
    'the pulse_max threshold is a number');
  perform pg_temp.ob_expect('S a whole-number threshold with decimals',
    pg_temp.ob_msg(pg_temp.ob('mgr'), format('select public.observation_settings_save(%L, %L, %L)', c1, array['vitals'], '{"pulse_min": 99.6, "pulse_max": 100.4}')),
    'the pulse thresholds are whole numbers');
  perform pg_temp.ob_expect('S decimals are checked as they are stored',
    pg_temp.ob_msg(pg_temp.ob('mgr'), format('select public.observation_settings_save(%L, %L, %L)', c1, array['vitals'], '{"temperature_min": 44.96, "temperature_max": 45.0}')),
    'the temperature minimum must be below its maximum');
  perform pg_temp.ob_expect('S null charts',
    pg_temp.ob_try(pg_temp.ob('mgr'), format('select public.observation_settings_save(%L, null, %L)', c1, '{}')), 'err:22023');
end $$;

-- ---- T: guards past RLS ------------------------------------------------------------------------------------------------
do $$
declare
  t uuid := pg_temp.ob('t'); tb uuid := pg_temp.ob('tb'); c1 uuid := pg_temp.ob('c1'); c2 uuid := pg_temp.ob('c2');
  cb uuid := pg_temp.ob('cb'); s1 uuid := pg_temp.ob('s1'); v_rec uuid; v_err uuid;
  q_ins text := 'insert into public.client_observations (tenant_id, client_id, kind, observed_at, source, recorded_by, weight_kg%s) values (%L, %L, ''weight'', now(), ''web'', %L, 70%s)';
begin
  v_rec := (select id from public.client_observations where shift_id = s1 and kind = 'vitals' and status = 'recorded');
  v_err := (select id from public.client_observations where shift_id = s1 and kind = 'glucose' and status = 'entered_in_error');
  perform pg_temp.ob_expect('T a reading cannot start entered in error',
    pg_temp.ob_owner(format(q_ins, ', status, voided_at, void_reason', t, c1, pg_temp.ob('mgr'), ', ''entered_in_error'', now(), ''wrong client''')), 'err:55000');
  perform pg_temp.ob_expect('T a reading cannot start alerted',
    pg_temp.ob_owner(format(q_ins, ', alerted_breaches', t, c1, pg_temp.ob('mgr'), ', ''{weight_high}''')), 'err:55000');
  perform pg_temp.ob_expect('T a reading for another organisation''s client',
    pg_temp.ob_owner(format(q_ins, '', t, cb, pg_temp.ob('mgr'), '')), 'err:42501');
  perform pg_temp.ob_expect('T a vitals row holding a weight',
    pg_temp.ob_owner(format('insert into public.client_observations (tenant_id, client_id, kind, observed_at, source, recorded_by, pulse, weight_kg) values (%L, %L, ''vitals'', now(), ''web'', %L, 70, 70)', t, c1, pg_temp.ob('mgr'))), 'err:23514');
  perform pg_temp.ob_expect('T a phone reading without its shift',
    pg_temp.ob_owner(format('insert into public.client_observations (tenant_id, client_id, kind, observed_at, source, employee_id, weight_kg) values (%L, %L, ''weight'', now(), ''worker_mobile'', %L, 70)', t, c1, pg_temp.ob('e1'))), 'err:23514');
  perform pg_temp.ob_expect('T the client does not change',
    pg_temp.ob_owner(format('update public.client_observations set client_id = %L where id = %L', c2, v_rec)), 'err:55000');
  perform pg_temp.ob_expect('T the kind does not change',
    pg_temp.ob_owner(format('update public.client_observations set kind = ''glucose'' where id = %L', v_rec)), 'err:55000');
  perform pg_temp.ob_expect('T the shift does not change',
    pg_temp.ob_owner(format('update public.client_observations set shift_id = %L where id = %L', pg_temp.ob('s1b'), v_rec)), 'err:55000');
  perform pg_temp.ob_expect('T the recorder does not change',
    pg_temp.ob_owner(format('update public.client_observations set employee_id = %L where id = %L', pg_temp.ob('e2'), v_rec)), 'err:55000');
  perform pg_temp.ob_expect('T a reading entered in error does not change',
    pg_temp.ob_owner(format('update public.client_observations set note = ''x'' where id = %L', v_err)), 'err:55000');
  perform pg_temp.ob_expect('T ... nor comes back',
    pg_temp.ob_owner(format('update public.client_observations set status = ''recorded'', voided_at = null, voided_by = null, void_reason = null where id = %L', v_err)), 'err:55000');
  perform pg_temp.ob_expect('T marking in error changes nothing else',
    pg_temp.ob_owner(format('update public.client_observations set status = ''entered_in_error'', voided_at = now(), void_reason = ''wrong person'', systolic = 120 where id = %L', v_rec)), 'err:55000');
  perform pg_temp.ob_expect('T an alert sent stays recorded',
    pg_temp.ob_owner(format('update public.client_observations set alerted_breaches = ''{}'' where id = %L', v_rec)), 'err:55000');
  perform pg_temp.ob_expect('T a recorded reading''s values do not change',
    pg_temp.ob_owner(format('update public.client_observations set systolic = 120 where id = %L', v_rec)), 'err:55000');
  perform pg_temp.ob_expect('T ... nor its time',
    pg_temp.ob_owner(format('update public.client_observations set observed_at = observed_at - interval ''1 hour'' where id = %L', v_rec)), 'err:55000');
  perform pg_temp.ob_expect('T ... nor its breaches',
    pg_temp.ob_owner(format('update public.client_observations set breaches = ''{}'' where id = %L', v_rec)), 'err:55000');
  perform pg_temp.ob_expect('T the alert record may only grow (the alert function''s own write)',
    pg_temp.ob_owner(format('update public.client_observations set alerted_breaches = alerted_breaches || ''{pulse_high}'' where id = %L', v_rec)), 'rows:1');
  perform pg_temp.ob_expect('T a reading is not deleted',
    pg_temp.ob_owner(format('delete from public.client_observations where id = %L', v_rec)), 'err:55000');
  perform pg_temp.ob_expect('T the table is not truncated', pg_temp.ob_owner('truncate public.client_observations'), 'err:55000');
  perform pg_temp.ob_expect('T settings stay with their client',
    pg_temp.ob_owner(format('update public.client_observation_settings set client_id = %L where client_id = %L', c2, c1)), 'err:55000');
  perform pg_temp.ob_expect('T settings for another organisation''s client',
    pg_temp.ob_owner(format('insert into public.client_observation_settings (client_id, tenant_id) values (%L, %L)', cb, t)), 'err:42501');
  perform pg_temp.ob_expect('T a threshold minimum above its maximum',
    pg_temp.ob_owner(format('update public.client_observation_settings set pulse_min = 120, pulse_max = 60 where client_id = %L', c1)), 'err:23514');
  perform pg_temp.ob_expect('T deleting the client as the server takes its readings with it',
    pg_temp.ob_owner(format('do $x$ begin delete from public.clients where id = %L; if exists (select 1 from public.client_observations where client_id = %L) then raise exception ''left behind''; end if; end $x$', pg_temp.ob('c6'), pg_temp.ob('c6'))), 'rows:0');
  perform pg_temp.ob_expect('T deleting the organisation takes its readings with it',
    pg_temp.ob_owner(format('do $x$ begin delete from public.tenants where id = %L; if exists (select 1 from public.client_observations where tenant_id = %L) then raise exception ''left behind''; end if; end $x$', pg_temp.ob('tc'), pg_temp.ob('tc'))), 'rows:0');
  -- the cascade as a signed-in login deleting the client (past the clients table's own policy): staff take the
  -- readings with it, anyone else is refused
  perform pg_temp.ob_expect('T a non-staff login deleting a client with readings is refused',
    pg_temp.ob_owner(format('do $x$ begin perform set_config(''request.jwt.claims'', json_build_object(''sub'', %L, ''role'', ''authenticated'')::text, true); delete from public.clients where id = %L; end $x$', pg_temp.ob('w1'), pg_temp.ob('c6'))), 'err:42501');
  perform pg_temp.ob_expect('T ... with the guard''s own sentence',
    pg_temp.ob_owner(format('do $x$ begin perform set_config(''request.jwt.claims'', json_build_object(''sub'', %L, ''role'', ''authenticated'')::text, true); begin delete from public.clients where id = %L; raise exception ''deleted''; exception when insufficient_privilege then if sqlerrm <> ''only a manager or administrator deletes a client with observations'' then raise exception ''wrong refusal: %%'', sqlerrm; end if; end; end $x$', pg_temp.ob('w1'), pg_temp.ob('c6'))), 'rows:0');
  perform pg_temp.ob_expect('T staff deleting a client with readings takes them with it',
    pg_temp.ob_owner(format('do $x$ begin perform set_config(''request.jwt.claims'', json_build_object(''sub'', %L, ''role'', ''authenticated'')::text, true); delete from public.clients where id = %L; if exists (select 1 from public.client_observations where client_id = %L) then raise exception ''left behind''; end if; end $x$', pg_temp.ob('mgr'), pg_temp.ob('c6'), pg_temp.ob('c6'))), 'rows:0');
end $$;

-- ---- G: catalogue ----------------------------------------------------------------------------------------------------
do $$
declare t text; v_cmd text; f text; v_bad text;
begin
  foreach t in array array['client_observations', 'client_observation_settings'] loop
    perform pg_temp.ob_expect('G RLS on ' || t, (select relrowsecurity::text from pg_class where oid = ('public.' || t)::regclass), 'true');
    perform pg_temp.ob_expect('G row audit on ' || t,
      (select count(*)::text from pg_trigger where tgrelid = ('public.' || t)::regclass and tgfoid = 'public.tg_audit_row()'::regprocedure and tgenabled <> 'D'), '1');
    perform pg_temp.ob_expect('G auditor block on ' || t,
      (select count(*)::text from pg_trigger where tgrelid = ('public.' || t)::regclass and tgname = 'trg_auditor_read_only'), '1');
    foreach v_cmd in array array['insert', 'update', 'delete', 'truncate'] loop
      perform pg_temp.ob_expect(format('G no client role may %s %s', v_cmd, t),
        (has_table_privilege('anon', 'public.' || t, v_cmd) or has_table_privilege('authenticated', 'public.' || t, v_cmd))::text, 'false');
    end loop;
    perform pg_temp.ob_expect('G the service role may not truncate ' || t, has_table_privilege('service_role', 'public.' || t, 'truncate')::text, 'false');
    perform pg_temp.ob_expect('G the signed-in may read ' || t, has_table_privilege('authenticated', 'public.' || t, 'select')::text, 'true');
    perform pg_temp.ob_expect('G anon may not read ' || t, has_table_privilege('anon', 'public.' || t, 'select')::text, 'false');
  end loop;
  select string_agg(p.proname, ',' order by p.proname) into v_bad
    from pg_proc p where p.pronamespace = 'public'::regnamespace
     and (p.proname like '%observation%') and has_function_privilege('anon', p.oid, 'execute');
  perform pg_temp.ob_expect('G the anon-executable observation functions', v_bad, 'worker_mobile_observation_chart,worker_mobile_record_observations');
  foreach f in array array['public._observation_breaches(public.client_observations, public.client_observation_settings)',
                           'public._observation_from_json(jsonb)', 'public._observation_alert(uuid)',
                           'public._observation_worker_shift(text, uuid)', 'public._observation_client_gate(uuid)',
                           'public.tg_client_observation_guard()', 'public.tg_client_observation_settings_guard()',
                           'public.tg_client_observation_no_truncate()'] loop
    perform pg_temp.ob_expect('G a client role executes ' || f,
      (has_function_privilege('anon', f, 'execute') or has_function_privilege('authenticated', f, 'execute'))::text, 'false');
  end loop;
  foreach f in array array['public.observation_record(uuid, jsonb)', 'public.observation_void(uuid, text)',
                           'public.observation_settings_save(uuid, text[], jsonb)'] loop
    perform pg_temp.ob_expect('G anon may not execute ' || f, has_function_privilege('anon', f, 'execute')::text, 'false');
    perform pg_temp.ob_expect('G the signed-in may execute ' || f, has_function_privilege('authenticated', f, 'execute')::text, 'true');
  end loop;
  select string_agg(p.oid::regprocedure::text, ', ') into v_bad
    from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prosecdef
     and (p.proname like '%observation%')
     and not exists (select 1 from unnest(p.proconfig) c where c like 'search_path=%');
  perform pg_temp.ob_expect('G every definer function pins its search_path', coalesce(v_bad, '-'), '-');
end $$;

do $$
declare r record; fails text := ''; v_n int;
begin
  select count(*) into v_n from ob_res;
  for r in select msg from ob_fail order by msg loop
    fails := fails || coalesce(r.msg || ' ', '[a failure message had a NULL part] ');
  end loop;
  if v_n is null or v_n < 200 then
    fails := fails || coalesce(format('[only %s probes ran] ', coalesce(v_n, 0)), '[client_observations_regression.sql: the probe count message had a NULL part]');
  end if;
  if fails is distinct from '' then
    raise exception 'client observations regression FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'client observations regression PASS (% probes: R, D, M, A, W, V, S, T, G)', v_n;
end $$;

rollback;

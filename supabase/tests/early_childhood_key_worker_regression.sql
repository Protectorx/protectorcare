-- 20261223231900_early_childhood_key_worker: early childhood teams with a key worker, goals split across disciplines,
-- and the collated team report. Runs in CI against a database built from migrations; everything is rolled back.
--
-- Pins:
--   T  the team: only staff of the child's organisation add a member, set the discipline and qualification, or name
--      the key worker, whether through set_ec_team_member or a direct write to client_assignments; one key worker per
--      child (naming another moves it); only for an NDIS client younger than 9 with a date of birth, counted in the
--      organisation's own dates (two organisations either side of UTC, so a UTC count is caught at any hour) and with
--      a qualification; a worker's login cannot write a team row at all (no joining, re-pointing, back-dating,
--      clearing, ending or deleting), even before SEC1; the role, discipline and qualification end with the assignment;
--      the server keeps key_worker_since; an inactive employee can only be taken off or stop being key worker; taking
--      someone off never re-opens an ended assignment; each change is audited
--   G  goal parts: the child's key worker or staff only; the goal must be the child's, reviewed, on a live plan and in
--      the caller's organisation; the person responsible must be an active member of the child's team; text and value
--      checks; a part never moves to another goal
--   R  team reports: the key worker or staff open, finalise and delete a draft; the team is told a report is open;
--      each team member writes their own input with the discipline the office recorded for them, per goal or
--      general; a support worker without a discipline, a worker not on the team, a manager with no place on the team,
--      a member whose employee record is inactive and another organisation are refused; reports are for NDIS
--      participants; finalising needs a summary and at least one contribution, records when services started (not
--      after the period), stores the collated team (active employees), goals and contributions, and freezes the report
--   F  a final report and its contributions take no direct change, insert or delete, even by the owner; deleting a goal
--      still cascades, and the snapshot keeps what was signed off; deleting the child is refused while it has one
--   V  reads: the workspace and the RLS policies admit staff, office readers (a viewer and an auditor) and the child's
--      team members of the organisation only, not a family portal login; the workspace marks a member whose employee
--      record is inactive; nobody writes the tables directly; the helpers and every RPC are closed to anon
--   B  (R06B) no answer depends on what the caller may not see: another organisation's client gives the same error to a
--      key worker write whatever its segment or birth date (the trigger runs as the writer); a worker off the team gets
--      the same refusal for an existing child, report or goal as for a made-up one; the workspace lists the whole
--      assignment list to staff only, and only the early childhood team to everyone else
--   A  the audit actions are server-only

\set ON_ERROR_STOP on
begin;

create temp table ek_ids (k text primary key, v uuid) on commit drop;
create function pg_temp.ek(k text) returns uuid language sql stable as $f$ select v from ek_ids where ek_ids.k = $1 $f$;

-- runs p_sql as a signed-in user (as anon when p_uid is null): 'ok:<first column>' or 'err:<message>'
create function pg_temp.ek_as(p_uid uuid, p_sql text) returns text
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

create function pg_temp.ek_eq(p_label text, p_got text, p_expected text) returns text
language sql immutable as $f$
  select case when p_got is not distinct from p_expected then ''
              else format('[%s: got %s, expected %s] ', p_label, coalesce(p_got, '<null>'), coalesce(p_expected, '<null>')) end
$f$;

create function pg_temp.ek_re(p_label text, p_got text, p_re text) returns text
language sql immutable as $f$
  select case when coalesce(p_got, '') ~ p_re then ''
              else format('[%s: got %s, expected to match %s] ', p_label, coalesce(p_got, '<null>'), p_re) end
$f$;

-- set_ec_team_member as a call string
create function pg_temp.ek_set(p_client text, p_emp text, p_disc text, p_qual text, p_kw boolean) returns text
language sql stable as $f$
  select format('select public.set_ec_team_member(%L, %L, %L, %L, %L)', pg_temp.ek(p_client), pg_temp.ek(p_emp), p_disc, p_qual, p_kw)
$f$;

-- fixtures, written as the owner with triggers off
do $$
declare
  tA uuid := gen_random_uuid(); tB uuid := gen_random_uuid(); tC uuid := gen_random_uuid(); k text;
  dA date; dC date; v_plan uuid; v_plan2 uuid; v_planB uuid;
begin
  set local session_replication_role = replica;
  insert into ek_ids values ('tA', tA), ('tB', tB), ('tC', tC);
  -- tA is ahead of UTC (UTC+14) and tC behind it (UTC-11): at every hour of the day one of them is on a different
  -- calendar date from UTC, so an age counted in UTC dates is wrong for one of them.
  insert into public.tenants (id, name, slug, timezone) values
    (tA, 'EK Kids', 'ek-a-' || substr(md5(random()::text), 1, 10), 'Pacific/Kiritimati'),
    (tB, 'EK West', 'ek-b-' || substr(md5(random()::text), 1, 10), 'Australia/Perth'),
    (tC, 'EK East', 'ek-c-' || substr(md5(random()::text), 1, 10), 'Pacific/Pago_Pago');
  foreach k in array array['mgrA', 'admA', 'viewA', 'mgrB', 'mgrC', 'wKW', 'wOT', 'wPT', 'wSW', 'wX', 'wB', 'wGone', 'audA', 'famA'] loop
    insert into ek_ids values (k, gen_random_uuid());
    insert into auth.users (id, aud, role, email, created_at, updated_at)
    values (pg_temp.ek(k), 'authenticated', 'authenticated', k || '-' || pg_temp.ek(k) || '@ek.test', now(), now());
    insert into public.profiles (id, tenant_id, full_name)
    values (pg_temp.ek(k), case k when 'mgrB' then tB when 'wB' then tB when 'mgrC' then tC else tA end, 'Login ' || k)
    on conflict (id) do update set tenant_id = excluded.tenant_id;
  end loop;
  insert into public.user_roles (user_id, role) values
    (pg_temp.ek('mgrA'), 'manager'), (pg_temp.ek('admA'), 'company_admin'), (pg_temp.ek('viewA'), 'viewer'),
    (pg_temp.ek('mgrB'), 'manager'), (pg_temp.ek('mgrC'), 'manager'),
    (pg_temp.ek('wKW'), 'employee'), (pg_temp.ek('wOT'), 'employee'), (pg_temp.ek('wPT'), 'employee'),
    (pg_temp.ek('wSW'), 'employee'), (pg_temp.ek('wX'), 'employee'), (pg_temp.ek('wB'), 'employee'),
    (pg_temp.ek('wGone'), 'employee'), (pg_temp.ek('audA'), 'auditor'), (pg_temp.ek('famA'), 'family');
  -- eKW speech pathologist, eOT occupational therapist, ePT physiotherapist, eSW support worker (assigned, no
  -- discipline), eX not on the team, eGone inactive, eB and eC in the other organisations
  foreach k in array array['eKW', 'eOT', 'ePT', 'eSW', 'eX', 'eGone', 'eB', 'eC'] loop
    insert into ek_ids values (k, gen_random_uuid());
    insert into public.employees (id, tenant_id, full_name, is_active, user_id)
    values (pg_temp.ek(k), case k when 'eB' then tB when 'eC' then tC else tA end, 'Therapist ' || k, k <> 'eGone',
            case k when 'eKW' then pg_temp.ek('wKW') when 'eOT' then pg_temp.ek('wOT') when 'ePT' then pg_temp.ek('wPT')
                   when 'eSW' then pg_temp.ek('wSW') when 'eX' then pg_temp.ek('wX') when 'eB' then pg_temp.ek('wB')
                   when 'eGone' then pg_temp.ek('wGone') end);
  end loop;

  dA := (now() at time zone 'Pacific/Kiritimati')::date;
  dC := (now() at time zone 'Pacific/Pago_Pago')::date;
  insert into ek_ids select x.k, gen_random_uuid() from unnest(array['kid', 'kid2', 'kid8', 'kid9', 'kidNoDob', 'kidAged',
    'kidB', 'kidC9', 'kidC8', 'kidT']) as x(k);
  insert into public.clients (id, tenant_id, name, segment, date_of_birth) values
    (pg_temp.ek('kid'), tA, 'Kid One', 'ndis', (dA - interval '4 years')::date),
    (pg_temp.ek('kid2'), tA, 'Kid Two', 'ndis', (dA - interval '3 years')::date),
    -- turns 9 tomorrow, in the organisation's dates
    (pg_temp.ek('kid8'), tA, 'Kid Eight', 'ndis', (dA + 1 - interval '9 years')::date),
    -- turned 9 today, in the organisation's dates
    (pg_temp.ek('kid9'), tA, 'Kid Nine', 'ndis', (dA - interval '9 years')::date),
    (pg_temp.ek('kidNoDob'), tA, 'Kid NoDob', 'ndis', null),
    (pg_temp.ek('kidAged'), tA, 'Kid Aged', 'aged_care', (dA - interval '5 years')::date),
    (pg_temp.ek('kidB'), tB, 'Kid West', 'ndis', current_date - 900),
    (pg_temp.ek('kidC9'), tC, 'Kid East Nine', 'ndis', (dC - interval '9 years')::date),
    (pg_temp.ek('kidC8'), tC, 'Kid East Eight', 'ndis', (dC + 1 - interval '9 years')::date),
    (pg_temp.ek('kidT'), tA, 'Kid Teams', 'ndis', (dA - interval '6 years')::date);

  insert into public.care_plans (tenant_id, client_id, status, review_status) values (tA, pg_temp.ek('kid'), 'active', 'active')
  returning id into v_plan;
  insert into public.care_plans (tenant_id, client_id, status, review_status) values (tA, pg_temp.ek('kid2'), 'active', 'active')
  returning id into v_plan2;
  insert into public.care_plans (tenant_id, client_id, status, review_status) values (tB, pg_temp.ek('kidB'), 'active', 'active')
  returning id into v_planB;
  insert into ek_ids select x.k, gen_random_uuid() from unnest(array['g1', 'g2', 'gPend', 'gOther', 'gB']) as x(k);
  insert into public.care_plan_goals (id, tenant_id, care_plan_id, goal_text, status, review_status, created_at) values
    (pg_temp.ek('g1'), tA, v_plan, 'Eat a meal with the family at the table', 'active', 'active', now() - interval '2 days'),
    (pg_temp.ek('g2'), tA, v_plan, 'Ask for help with words or signs at kindy', 'active', 'active', now() - interval '1 day'),
    (pg_temp.ek('gPend'), tA, v_plan, 'An extracted goal still awaiting review', 'active', 'pending_review', now()),
    (pg_temp.ek('gOther'), tA, v_plan2, 'Kid Two goal', 'active', 'active', now()),
    (pg_temp.ek('gB'), tB, v_planB, 'Kid West goal', 'active', 'active', now());

  -- a support worker on the child's care team without a discipline (not on the early childhood team)
  insert into public.client_assignments (tenant_id, client_id, employee_id, is_active)
  values (tA, pg_temp.ek('kid'), pg_temp.ek('eSW'), true);
  -- a dietitian who has since left: still assigned, with a discipline, but their employee record is inactive
  insert into public.client_assignments (tenant_id, client_id, employee_id, is_active, discipline)
  values (tA, pg_temp.ek('kid'), pg_temp.ek('eGone'), true, 'dietetics');
  set local session_replication_role = origin;
end $$;

do $$
declare
  fails text := '';
  v text; v_n int; v_id uuid; v_rep uuid; v_rep2 uuid; v_part uuid; v_j jsonb;
  tA uuid := pg_temp.ek('tA');
  mgrA uuid := pg_temp.ek('mgrA'); admA uuid := pg_temp.ek('admA'); viewA uuid := pg_temp.ek('viewA');
  mgrB uuid := pg_temp.ek('mgrB'); mgrC uuid := pg_temp.ek('mgrC');
  wKW uuid := pg_temp.ek('wKW'); wOT uuid := pg_temp.ek('wOT'); wPT uuid := pg_temp.ek('wPT');
  wSW uuid := pg_temp.ek('wSW'); wX uuid := pg_temp.ek('wX'); wB uuid := pg_temp.ek('wB'); wGone uuid := pg_temp.ek('wGone');
  audA uuid := pg_temp.ek('audA'); famA uuid := pg_temp.ek('famA');
  kid uuid := pg_temp.ek('kid'); g1 uuid := pg_temp.ek('g1'); g2 uuid := pg_temp.ek('g2');
begin
  -- ===================================================================== T: the team
  v := pg_temp.ek_as(mgrA, pg_temp.ek_set('kid', 'eKW', 'speech_pathology', 'Speech Pathologist, CPSP', true));
  fails := fails || coalesce(pg_temp.ek_re('T1 a manager names the key worker', v, '^ok:[0-9a-f-]{36}$'), '[early_childhood_key_worker_regression.sql T1 failure (message had a NULL part)]');
  select ca.discipline || '/' || ca.qualification || '/' || ca.is_key_worker || '/' || (ca.key_worker_since is not null)
    into v from public.client_assignments ca where ca.client_id = kid and ca.employee_id = pg_temp.ek('eKW');
  fails := fails || coalesce(pg_temp.ek_eq('T1b the assignment carries it', v, 'speech_pathology/Speech Pathologist, CPSP/true/true'), '[early_childhood_key_worker_regression.sql T1b failure (message had a NULL part)]');
  v := pg_temp.ek_as(admA, pg_temp.ek_set('kid', 'eOT', 'occupational_therapy', 'Occupational Therapist', false));
  fails := fails || coalesce(pg_temp.ek_re('T2 a company admin adds a member', v, '^ok:[0-9a-f-]{36}$'), '[early_childhood_key_worker_regression.sql T2 failure (message had a NULL part)]');
  v := pg_temp.ek_as(mgrA, pg_temp.ek_set('kid', 'ePT', 'physiotherapy', null, false));
  fails := fails || coalesce(pg_temp.ek_re('T2b a member without a qualification', v, '^ok:'), '[early_childhood_key_worker_regression.sql T2b failure (message had a NULL part)]');

  v := pg_temp.ek_as(wKW, pg_temp.ek_set('kid', 'eX', 'psychology', null, false));
  fails := fails || coalesce(pg_temp.ek_re('T3 a worker cannot change the team', v, '^err:ec_not_staff'), '[early_childhood_key_worker_regression.sql T3 failure (message had a NULL part)]');
  v := pg_temp.ek_as(wX, pg_temp.ek_set('kidT', 'eX', null, null, false));
  select v || '/' || count(*)::text into v from public.client_assignments where client_id = pg_temp.ek('kidT');
  fails := fails || coalesce(pg_temp.ek_re('T3b nor add themself to a child with no discipline', v, '^err:ec_not_staff.*/0$'), '[early_childhood_key_worker_regression.sql T3b failure (message had a NULL part)]');
  v := pg_temp.ek_as(viewA, pg_temp.ek_set('kid', 'eX', 'psychology', null, false));
  fails := fails || coalesce(pg_temp.ek_re('T4 a viewer cannot', v, '^err:ec_not_staff'), '[early_childhood_key_worker_regression.sql T4 failure (message had a NULL part)]');
  v := pg_temp.ek_as(mgrB, pg_temp.ek_set('kid', 'eB', 'psychology', null, false));
  fails := fails || coalesce(pg_temp.ek_re('T5 another organisation''s manager cannot reach the child', v, '^err:ec_not_found: client'), '[early_childhood_key_worker_regression.sql T5 failure (message had a NULL part)]');
  v := pg_temp.ek_as(mgrA, pg_temp.ek_set('kid', 'eB', 'psychology', null, false));
  fails := fails || coalesce(pg_temp.ek_re('T6 another organisation''s worker cannot join', v, '^err:ec_not_found: worker'), '[early_childhood_key_worker_regression.sql T6 failure (message had a NULL part)]');
  v := pg_temp.ek_as(mgrA, pg_temp.ek_set('kid', 'eGone', 'psychology', null, false));
  fails := fails || coalesce(pg_temp.ek_re('T6b an inactive worker cannot join', v, '^err:ec_worker_inactive'), '[early_childhood_key_worker_regression.sql T6b failure (message had a NULL part)]');
  v := pg_temp.ek_as(mgrA, pg_temp.ek_set('kid', 'eX', 'astrology', null, false));
  fails := fails || coalesce(pg_temp.ek_re('T7 an unknown discipline', v, '^err:ec_bad_discipline'), '[early_childhood_key_worker_regression.sql T7 failure (message had a NULL part)]');
  v := pg_temp.ek_as(mgrA, pg_temp.ek_set('kid', 'eX', null, null, true));
  fails := fails || coalesce(pg_temp.ek_re('T8 a key worker needs a discipline', v, '^err:ec_key_worker_needs_discipline'), '[early_childhood_key_worker_regression.sql T8 failure (message had a NULL part)]');
  v := pg_temp.ek_as(mgrA, format('insert into public.client_assignments (tenant_id, client_id, employee_id, is_key_worker) values (%L, %L, %L, true) returning id',
                                  tA, pg_temp.ek('kid2'), pg_temp.ek('eX')));
  fails := fails || coalesce(pg_temp.ek_re('T8c a direct write of a key worker without a discipline', v, '^err:ec_key_worker_needs_discipline'), '[early_childhood_key_worker_regression.sql T8c failure (message had a NULL part)]');
  v := pg_temp.ek_as(mgrA, pg_temp.ek_set('kid', 'eX', 'psychology', repeat('q', 201), false));
  fails := fails || coalesce(pg_temp.ek_re('T8b a long qualification', v, '^err:ec_text_too_long'), '[early_childhood_key_worker_regression.sql T8b failure (message had a NULL part)]');

  -- age and programme
  v := pg_temp.ek_as(mgrA, pg_temp.ek_set('kid9', 'eKW', 'speech_pathology', null, true));
  fails := fails || coalesce(pg_temp.ek_re('T9 not for a child who turned 9 today', v, '^err:ec_child_too_old'), '[early_childhood_key_worker_regression.sql T9 failure (message had a NULL part)]');
  v := pg_temp.ek_as(mgrA, pg_temp.ek_set('kid8', 'eKW', 'speech_pathology', 'Speech Pathologist', true));
  fails := fails || coalesce(pg_temp.ek_re('T9b a child who turns 9 tomorrow can have one', v, '^ok:'), '[early_childhood_key_worker_regression.sql T9b failure (message had a NULL part)]');
  v := pg_temp.ek_as(mgrC, pg_temp.ek_set('kidC9', 'eC', 'speech_pathology', null, true));
  fails := fails || coalesce(pg_temp.ek_re('T9c behind UTC: 9 today is too old', v, '^err:ec_child_too_old'), '[early_childhood_key_worker_regression.sql T9c failure (message had a NULL part)]');
  v := pg_temp.ek_as(mgrC, pg_temp.ek_set('kidC8', 'eC', 'speech_pathology', 'Speech Pathologist', true));
  fails := fails || coalesce(pg_temp.ek_re('T9d behind UTC: 9 tomorrow is not', v, '^ok:'), '[early_childhood_key_worker_regression.sql T9d failure (message had a NULL part)]');
  v := pg_temp.ek_as(mgrA, pg_temp.ek_set('kidNoDob', 'eKW', 'speech_pathology', null, true));
  fails := fails || coalesce(pg_temp.ek_re('T10 no date of birth', v, '^err:ec_no_birth_date'), '[early_childhood_key_worker_regression.sql T10 failure (message had a NULL part)]');
  v := pg_temp.ek_as(mgrA, pg_temp.ek_set('kidAged', 'eKW', 'speech_pathology', null, true));
  fails := fails || coalesce(pg_temp.ek_re('T10b not for an aged care client', v, '^err:ec_not_ndis'), '[early_childhood_key_worker_regression.sql T10b failure (message had a NULL part)]');
  v := pg_temp.ek_as(mgrA, pg_temp.ek_set('kid9', 'eKW', 'speech_pathology', null, false));
  fails := fails || coalesce(pg_temp.ek_re('T10c an older child can still have team members', v, '^ok:'), '[early_childhood_key_worker_regression.sql T10c failure (message had a NULL part)]');

  -- one key worker: naming another moves the role
  v := pg_temp.ek_as(mgrA, pg_temp.ek_set('kid', 'eOT', 'occupational_therapy', 'Occupational Therapist', true));
  select string_agg(e.full_name, ',' order by e.full_name) into v
    from public.client_assignments ca join public.employees e on e.id = ca.employee_id where ca.client_id = kid and ca.is_key_worker;
  fails := fails || coalesce(pg_temp.ek_eq('T11 naming another key worker moves the role', v, 'Therapist eOT'), '[early_childhood_key_worker_regression.sql T11 failure (message had a NULL part)]');
  v := pg_temp.ek_as(mgrA, pg_temp.ek_set('kid', 'eKW', 'speech_pathology', 'Speech Pathologist, CPSP', true));
  select string_agg(e.full_name, ',' order by e.full_name) into v
    from public.client_assignments ca join public.employees e on e.id = ca.employee_id where ca.client_id = kid and ca.is_key_worker;
  fails := fails || coalesce(pg_temp.ek_eq('T11b and back', v, 'Therapist eKW'), '[early_childhood_key_worker_regression.sql T11b failure (message had a NULL part)]');
  v := pg_temp.ek_as(mgrA, format('update public.client_assignments set is_key_worker = true where client_id = %L and employee_id = %L returning id',
                                  kid, pg_temp.ek('eOT')));
  fails := fails || coalesce(pg_temp.ek_re('T12 a second key worker written directly is refused', v, '^err:.*client_assignments_one_key_worker'), '[early_childhood_key_worker_regression.sql T12 failure (message had a NULL part)]');
  v := pg_temp.ek_as(mgrA, format('update public.client_assignments set is_key_worker = true where client_id = %L and employee_id = %L returning id',
                                  pg_temp.ek('kid9'), pg_temp.ek('eKW')));
  fails := fails || coalesce(pg_temp.ek_re('T13 a direct write still checks the age', v, '^err:ec_child_too_old'), '[early_childhood_key_worker_regression.sql T13 failure (message had a NULL part)]');

  -- a worker writing client_assignments directly cannot set the early childhood fields (holds without SEC1)
  v := pg_temp.ek_as(wX, format('update public.client_assignments set is_key_worker = true, discipline = %L where client_id = %L and employee_id = %L returning id',
                                'psychology', pg_temp.ek('kid8'), pg_temp.ek('eKW')));
  fails := fails || coalesce(pg_temp.ek_re('T14 a worker cannot take the key worker role directly', v, '^(err:ec_not_staff|ok:$)'), '[early_childhood_key_worker_regression.sql T14 failure (message had a NULL part)]');
  v := pg_temp.ek_as(wX, format('insert into public.client_assignments (tenant_id, client_id, employee_id, discipline, is_key_worker) values (%L, %L, %L, %L, true) returning id',
                                tA, pg_temp.ek('kidT'), pg_temp.ek('eX'), 'psychology'));
  fails := fails || coalesce(pg_temp.ek_re('T14b nor join a team as key worker', v, '^err:'), '[early_childhood_key_worker_regression.sql T14b failure (message had a NULL part)]');
  v := pg_temp.ek_as(wSW, format('update public.client_assignments set discipline = %L where client_id = %L and employee_id = %L returning id',
                                 'psychology', kid, pg_temp.ek('eSW')));
  fails := fails || coalesce(pg_temp.ek_re('T14c nor give themself a discipline', v, '^(err:ec_not_staff|ok:$)'), '[early_childhood_key_worker_regression.sql T14c failure (message had a NULL part)]');
  v := pg_temp.ek_as(wX, format('update public.client_assignments set employee_id = %L where client_id = %L and employee_id = %L returning id',
                                pg_temp.ek('eX'), kid, pg_temp.ek('eKW')));
  fails := fails || coalesce(pg_temp.ek_re('T14e a worker cannot take over the key worker''s row', v, '^(err:ec_not_staff|ok:$)'), '[early_childhood_key_worker_regression.sql T14e failure (message had a NULL part)]');
  v := pg_temp.ek_as(wPT, format('update public.client_assignments set client_id = %L where client_id = %L and employee_id = %L returning id',
                                 pg_temp.ek('kidT'), kid, pg_temp.ek('ePT')));
  fails := fails || coalesce(pg_temp.ek_re('T14f nor move their own team row to another child', v, '^(err:ec_not_staff|ok:$)'), '[early_childhood_key_worker_regression.sql T14f failure (message had a NULL part)]');
  v := pg_temp.ek_as(wKW, format('update public.client_assignments set key_worker_since = %L where client_id = %L and employee_id = %L returning id',
                                 '2001-01-01', kid, pg_temp.ek('eKW')));
  fails := fails || coalesce(pg_temp.ek_re('T14g nor back-date the role', v, '^(err:ec_not_staff|ok:$)'), '[early_childhood_key_worker_regression.sql T14g failure (message had a NULL part)]');
  v := pg_temp.ek_as(wX, format('update public.client_assignments set discipline = null, qualification = null where client_id = %L and employee_id = %L returning id',
                                kid, pg_temp.ek('eOT')));
  fails := fails || coalesce(pg_temp.ek_re('T14i nor take a colleague off the team', v, '^(err:ec_not_staff|ok:$)'), '[early_childhood_key_worker_regression.sql T14i failure (message had a NULL part)]');
  v := pg_temp.ek_as(wX, format('update public.client_assignments set is_active = false where client_id = %L and employee_id = %L returning id',
                                kid, pg_temp.ek('eOT')));
  fails := fails || coalesce(pg_temp.ek_re('T14j nor end a colleague''s team row', v, '^(err:ec_not_staff|ok:$)'), '[early_childhood_key_worker_regression.sql T14j failure (message had a NULL part)]');
  v := pg_temp.ek_as(wX, format('delete from public.client_assignments where client_id = %L and employee_id = %L returning id',
                                kid, pg_temp.ek('eOT')));
  fails := fails || coalesce(pg_temp.ek_re('T14k nor delete it', v, '^(err:ec_not_staff|ok:$)'), '[early_childhood_key_worker_regression.sql T14k failure (message had a NULL part)]');
  select count(*) into v_n from public.client_assignments where client_id = kid and employee_id = pg_temp.ek('eOT')
     and is_active and discipline = 'occupational_therapy' and qualification = 'Occupational Therapist';
  fails := fails || coalesce(pg_temp.ek_eq('T14l the colleague''s row is untouched', v_n::text, '1'), '[early_childhood_key_worker_regression.sql T14l failure (message had a NULL part)]');
  v := pg_temp.ek_as(mgrA, format('update public.client_assignments set key_worker_since = %L where client_id = %L and employee_id = %L returning id',
                                  '2001-01-01', kid, pg_temp.ek('eKW')));
  select count(*) into v_n from public.client_assignments where client_id = kid and employee_id = pg_temp.ek('eKW')
     and is_key_worker and key_worker_since > now() - interval '1 hour';
  fails := fails || coalesce(pg_temp.ek_eq('T14h staff cannot back-date it either: the server keeps it', v_n::text, '1'), '[early_childhood_key_worker_regression.sql T14h failure (message had a NULL part)]');
  select count(*) into v_n from public.client_assignments
   where (client_id = kid and employee_id = pg_temp.ek('eX'))
      or (client_id = pg_temp.ek('kidT') and employee_id = pg_temp.ek('ePT'))
      or (client_id = pg_temp.ek('kid8') and employee_id = pg_temp.ek('eKW') and discipline = 'psychology')
      or (client_id = kid and employee_id = pg_temp.ek('eSW') and discipline is not null)
      or (client_id = pg_temp.ek('kidT') and employee_id = pg_temp.ek('eX'));
  fails := fails || coalesce(pg_temp.ek_eq('T14d nothing changed', v_n::text, '0'), '[early_childhood_key_worker_regression.sql T14d failure (message had a NULL part)]');

  -- the role ends with the assignment; a null discipline takes a member off the team
  insert into public.client_assignments (tenant_id, client_id, employee_id, discipline, qualification, is_key_worker)
  values (tA, pg_temp.ek('kidT'), pg_temp.ek('eX'), 'psychology', 'Psychologist', true);
  update public.client_assignments set is_active = false where client_id = pg_temp.ek('kidT') and employee_id = pg_temp.ek('eX');
  select is_key_worker::text || '/' || (key_worker_since is null)::text || '/' || coalesce(discipline, '-') || '/' || coalesce(qualification, '-')
    into v from public.client_assignments where client_id = pg_temp.ek('kidT') and employee_id = pg_temp.ek('eX');
  fails := fails || coalesce(pg_temp.ek_eq('T15 an ended assignment leaves the team', v, 'false/true/-/-'), '[early_childhood_key_worker_regression.sql T15 failure (message had a NULL part)]');
  insert into public.client_assignments (tenant_id, client_id, employee_id, discipline, qualification, is_key_worker)
  values (tA, pg_temp.ek('kid2'), pg_temp.ek('eGone'), 'dietetics', 'Dietitian', true);
  v := pg_temp.ek_as(mgrA, pg_temp.ek_set('kid2', 'eGone', 'dietetics', 'Dietitian', false));
  select v || '/' || is_key_worker::text into v from public.client_assignments where client_id = pg_temp.ek('kid2') and employee_id = pg_temp.ek('eGone');
  fails := fails || coalesce(pg_temp.ek_re('T20 the office can clear a key worker who has left', v, '^ok:.*/false$'), '[early_childhood_key_worker_regression.sql T20 failure (message had a NULL part)]');
  v := pg_temp.ek_as(mgrA, pg_temp.ek_set('kid2', 'eGone', 'dietetics', 'Dietitian', true));
  fails := fails || coalesce(pg_temp.ek_re('T20b but not name them again', v, '^err:ec_worker_inactive'), '[early_childhood_key_worker_regression.sql T20b failure (message had a NULL part)]');
  v := pg_temp.ek_as(mgrA, pg_temp.ek_set('kid2', 'eGone', 'psychology', 'Dietitian', false));
  fails := fails || coalesce(pg_temp.ek_re('T20c nor change their discipline', v, '^err:ec_worker_inactive'), '[early_childhood_key_worker_regression.sql T20c failure (message had a NULL part)]');
  v := pg_temp.ek_as(mgrA, pg_temp.ek_set('kid2', 'eGone', null, null, false));
  select v || '/' || coalesce(discipline, '-') into v from public.client_assignments where client_id = pg_temp.ek('kid2') and employee_id = pg_temp.ek('eGone');
  fails := fails || coalesce(pg_temp.ek_re('T20d and can take them off the team', v, '^ok:.*/-$'), '[early_childhood_key_worker_regression.sql T20d failure (message had a NULL part)]');
  v := pg_temp.ek_as(mgrA, pg_temp.ek_set('kidT', 'eX', null, null, false));
  select v || '/' || is_active::text into v from public.client_assignments where client_id = pg_temp.ek('kidT') and employee_id = pg_temp.ek('eX');
  fails := fails || coalesce(pg_temp.ek_re('T21 taking someone off does not re-open an ended assignment', v, '^ok:.*/false$'), '[early_childhood_key_worker_regression.sql T21 failure (message had a NULL part)]');
  v := pg_temp.ek_as(mgrA, pg_temp.ek_set('kid2', 'ePT', 'physiotherapy', '  ', true));
  fails := fails || coalesce(pg_temp.ek_re('T19 a key worker needs a qualification', v, '^err:ec_key_worker_needs_qualification'), '[early_childhood_key_worker_regression.sql T19 failure (message had a NULL part)]');
  v := pg_temp.ek_as(mgrA, pg_temp.ek_set('kid2', 'eX', null, null, false));
  select v || '/' || count(*)::text into v from public.client_assignments where client_id = pg_temp.ek('kid2') and employee_id = pg_temp.ek('eX');
  fails := fails || coalesce(pg_temp.ek_re('T3c taking someone off a team they are not on creates nothing', v, '^err:ec_not_found.*/0$'), '[early_childhood_key_worker_regression.sql T3c failure (message had a NULL part)]');
  v := pg_temp.ek_as(mgrA, pg_temp.ek_set('kid9', 'eKW', null, 'ignored', false));
  select coalesce(discipline, '-') || '/' || coalesce(qualification, '-') || '/' || is_active into v from public.client_assignments
   where client_id = pg_temp.ek('kid9') and employee_id = pg_temp.ek('eKW');
  fails := fails || coalesce(pg_temp.ek_eq('T16 off the team, still assigned', v, '-/-/true'), '[early_childhood_key_worker_regression.sql T16 failure (message had a NULL part)]');
  update public.clients set date_of_birth = (now() at time zone 'Pacific/Kiritimati')::date - interval '9 years' where id = pg_temp.ek('kid8');
  v := pg_temp.ek_as(mgrA, pg_temp.ek_set('kid8', 'eKW', 'speech_pathology', 'Speech Pathologist, CPSP, Hanen certified', true));
  select v || '/' || is_key_worker::text into v from public.client_assignments where client_id = pg_temp.ek('kid8') and employee_id = pg_temp.ek('eKW');
  fails := fails || coalesce(pg_temp.ek_re('T18 a key worker named before the child turned 9 can still be edited', v, '^ok:.*/true$'), '[early_childhood_key_worker_regression.sql T18 failure (message had a NULL part)]');
  select count(*) into v_n from public.audit_logs
   where tenant_id = tA and user_id = mgrA and action = 'ec_team_member_set' and entity_id = kid;
  fails := fails || coalesce(pg_temp.ek_eq('T17 each change is audited as the manager (T1, T2b, T11, T11b)', v_n::text, '4'), '[early_childhood_key_worker_regression.sql T17 failure (message had a NULL part)]');

  -- ===================================================================== G: goal parts
  v := pg_temp.ek_as(wKW, format('select public.save_ec_goal_part(null, %L, %L, %L, %L, %L, %L)', g1, 'occupational_therapy',
                                 pg_temp.ek('eOT'), 'Seating and cutlery set-up so the child can sit for the meal', 'Family dinner', 'active'));
  fails := fails || coalesce(pg_temp.ek_re('G1 the key worker splits a goal', v, '^ok:[0-9a-f-]{36}$'), '[early_childhood_key_worker_regression.sql G1 failure (message had a NULL part)]');
  v_part := substr(v, 4)::uuid;
  v := pg_temp.ek_as(mgrA, format('select public.save_ec_goal_part(null, %L, %L, %L, %L, %L, %L)', g1, 'speech_pathology',
                                  pg_temp.ek('eKW'), 'Choice-making with two foods held up', null, 'active'));
  fails := fails || coalesce(pg_temp.ek_re('G2 staff can too', v, '^ok:'), '[early_childhood_key_worker_regression.sql G2 failure (message had a NULL part)]');
  v := pg_temp.ek_as(wOT, format('select public.save_ec_goal_part(null, %L, %L, null, %L, null, %L)', g1, 'occupational_therapy', 'x', 'active'));
  fails := fails || coalesce(pg_temp.ek_re('G3 a team member who is not key worker cannot', v, '^err:ec_not_lead'), '[early_childhood_key_worker_regression.sql G3 failure (message had a NULL part)]');
  v := pg_temp.ek_as(wSW, format('select public.save_ec_goal_part(null, %L, %L, null, %L, null, %L)', g1, 'other', 'x', 'active'));
  fails := fails || coalesce(pg_temp.ek_re('G4 a support worker cannot', v, '^err:ec_not_lead'), '[early_childhood_key_worker_regression.sql G4 failure (message had a NULL part)]');
  v := pg_temp.ek_as(viewA, format('select public.save_ec_goal_part(null, %L, %L, null, %L, null, %L)', g1, 'other', 'x', 'active'));
  fails := fails || coalesce(pg_temp.ek_re('G4b a viewer cannot', v, '^err:ec_not_lead'), '[early_childhood_key_worker_regression.sql G4b failure (message had a NULL part)]');
  v := pg_temp.ek_as(mgrB, format('select public.save_ec_goal_part(null, %L, %L, null, %L, null, %L)', g1, 'other', 'x', 'active'));
  fails := fails || coalesce(pg_temp.ek_re('G5 another organisation cannot reach the goal', v, '^err:ec_goal_not_found'), '[early_childhood_key_worker_regression.sql G5 failure (message had a NULL part)]');
  v := pg_temp.ek_as(wKW, format('select public.save_ec_goal_part(null, %L, %L, null, %L, null, %L)', pg_temp.ek('gOther'), 'other', 'x', 'active'));
  fails := fails || coalesce(pg_temp.ek_re('G6 the key worker of one child cannot split another child''s goal', v, '^err:ec_not_lead'), '[early_childhood_key_worker_regression.sql G6 failure (message had a NULL part)]');
  v := pg_temp.ek_as(mgrA, format('select public.save_ec_goal_part(null, %L, %L, null, %L, null, %L)', pg_temp.ek('gB'), 'other', 'x', 'active'));
  fails := fails || coalesce(pg_temp.ek_re('G6b a manager cannot reach another organisation''s goal', v, '^err:ec_goal_not_found'), '[early_childhood_key_worker_regression.sql G6b failure (message had a NULL part)]');
  v := pg_temp.ek_as(wKW, format('select public.save_ec_goal_part(null, %L, %L, %L, %L, null, %L)', g1, 'psychology', pg_temp.ek('eX'), 'x', 'active'));
  fails := fails || coalesce(pg_temp.ek_re('G7 the person responsible must be on the team', v, '^err:ec_owner_not_on_team'), '[early_childhood_key_worker_regression.sql G7 failure (message had a NULL part)]');
  v := pg_temp.ek_as(wKW, format('select public.save_ec_goal_part(null, %L, %L, %L, %L, null, %L)', g1, 'other', pg_temp.ek('eSW'), 'x', 'active'));
  fails := fails || coalesce(pg_temp.ek_re('G7b a support worker without a discipline is not on it', v, '^err:ec_owner_not_on_team'), '[early_childhood_key_worker_regression.sql G7b failure (message had a NULL part)]');
  v := pg_temp.ek_as(wKW, format('select public.save_ec_goal_part(null, %L, %L, %L, %L, null, %L)', g1, 'dietetics', pg_temp.ek('eGone'), 'x', 'active'));
  fails := fails || coalesce(pg_temp.ek_re('G7c a member whose employee record is inactive cannot lead a part', v, '^err:ec_owner_not_on_team'), '[early_childhood_key_worker_regression.sql G7c failure (message had a NULL part)]');
  v := pg_temp.ek_as(wKW, format('select public.save_ec_goal_part(null, %L, %L, null, %L, null, %L)', pg_temp.ek('gPend'), 'other', 'x', 'active'));
  fails := fails || coalesce(pg_temp.ek_re('G11 nor a part on a goal still awaiting review', v, '^err:ec_goal_not_found'), '[early_childhood_key_worker_regression.sql G11 failure (message had a NULL part)]');
  v := pg_temp.ek_as(wKW, format('select public.save_ec_goal_part(null, %L, %L, null, %L, null, %L)', g1, 'other', '   ', 'active'));
  fails := fails || coalesce(pg_temp.ek_re('G8 a strategy is required', v, '^err:ec_text_required'), '[early_childhood_key_worker_regression.sql G8 failure (message had a NULL part)]');
  v := pg_temp.ek_as(wKW, format('select public.save_ec_goal_part(null, %L, %L, null, %L, null, %L)', g1, 'other', repeat('s', 2001), 'active'));
  fails := fails || coalesce(pg_temp.ek_re('G8b at most 2000 characters', v, '^err:ec_text_too_long'), '[early_childhood_key_worker_regression.sql G8b failure (message had a NULL part)]');
  v := pg_temp.ek_as(wKW, format('select public.save_ec_goal_part(null, %L, %L, null, %L, %L, %L)', g1, 'other', 's', repeat('r', 501), 'active'));
  fails := fails || coalesce(pg_temp.ek_re('G8c a routine at most 500', v, '^err:ec_text_too_long'), '[early_childhood_key_worker_regression.sql G8c failure (message had a NULL part)]');
  v := pg_temp.ek_as(wKW, format('select public.save_ec_goal_part(null, %L, %L, null, %L, null, %L)', g1, 'other', 's', 'paused'));
  fails := fails || coalesce(pg_temp.ek_re('G8d a known status', v, '^err:ec_bad_status'), '[early_childhood_key_worker_regression.sql G8d failure (message had a NULL part)]');
  v := pg_temp.ek_as(wKW, format('select public.save_ec_goal_part(null, %L, %L, null, %L, null, %L)', g1, 'astrology', 's', 'active'));
  fails := fails || coalesce(pg_temp.ek_re('G8e a known discipline', v, '^err:ec_bad_discipline'), '[early_childhood_key_worker_regression.sql G8e failure (message had a NULL part)]');
  v := pg_temp.ek_as(wKW, format('select public.save_ec_goal_part(%L, %L, %L, %L, %L, %L, %L)', v_part, g2, 'occupational_therapy',
                                 pg_temp.ek('eOT'), 'moved', null, 'active'));
  fails := fails || coalesce(pg_temp.ek_re('G9 a part never moves to another goal', v, '^err:ec_not_found'), '[early_childhood_key_worker_regression.sql G9 failure (message had a NULL part)]');
  v := pg_temp.ek_as(wKW, format('select public.save_ec_goal_part(%L, %L, %L, %L, %L, %L, %L)', v_part, g1, 'occupational_therapy',
                                 pg_temp.ek('eOT'), 'Seating set-up for the whole meal', 'Family dinner', 'active'));
  select strategy || '/' || updated_by::text into v from public.ec_goal_parts where id = v_part;
  fails := fails || coalesce(pg_temp.ek_eq('G9b the key worker edits it', v, 'Seating set-up for the whole meal/' || wKW::text), '[early_childhood_key_worker_regression.sql G9b failure (message had a NULL part)]');
  select count(*) into v_n from public.audit_logs where tenant_id = tA and action = 'ec_goal_part_saved' and entity_id = g1;
  fails := fails || coalesce(pg_temp.ek_eq('G10 audited', v_n::text, '3'), '[early_childhood_key_worker_regression.sql G10 failure (message had a NULL part)]');

  -- ===================================================================== R: team reports
  v := pg_temp.ek_as(wKW, format('select public.open_ec_team_report(%L, %L, %L, %L)', kid, current_date - 90, current_date, 'Six-month team report'));
  fails := fails || coalesce(pg_temp.ek_re('R1 the key worker opens a report', v, '^ok:[0-9a-f-]{36}$'), '[early_childhood_key_worker_regression.sql R1 failure (message had a NULL part)]');
  v_rep := substr(v, 4)::uuid;
  select string_agg(user_id::text, ',' order by user_id::text) into v from public.notifications
   where tenant_id = tA and title = 'Team report: add your update';
  fails := fails || coalesce(pg_temp.ek_eq('R1b the other team members are told', v,
    (select string_agg(x::text, ',' order by x::text) from unnest(array[wOT, wPT]) x)), '[early_childhood_key_worker_regression.sql R1b failure (message had a NULL part)]');
  v := pg_temp.ek_as(wOT, format('select public.open_ec_team_report(%L, %L, %L, %L)', kid, current_date - 90, current_date, 'x'));
  fails := fails || coalesce(pg_temp.ek_re('R2 a team member cannot open one', v, '^err:ec_not_lead'), '[early_childhood_key_worker_regression.sql R2 failure (message had a NULL part)]');
  v := pg_temp.ek_as(viewA, format('select public.open_ec_team_report(%L, %L, %L, %L)', kid, current_date - 90, current_date, 'x'));
  fails := fails || coalesce(pg_temp.ek_re('R2b nor a viewer', v, '^err:ec_not_lead'), '[early_childhood_key_worker_regression.sql R2b failure (message had a NULL part)]');
  v := pg_temp.ek_as(mgrB, format('select public.open_ec_team_report(%L, %L, %L, %L)', kid, current_date - 90, current_date, 'x'));
  fails := fails || coalesce(pg_temp.ek_re('R2c nor another organisation', v, '^err:ec_not_found'), '[early_childhood_key_worker_regression.sql R2c failure (message had a NULL part)]');
  v := pg_temp.ek_as(mgrA, format('select public.open_ec_team_report(%L, %L, %L, %L)', kid, current_date, current_date - 1, 'x'));
  fails := fails || coalesce(pg_temp.ek_re('R3 the period must not end before it starts', v, '^err:ec_bad_period'), '[early_childhood_key_worker_regression.sql R3 failure (message had a NULL part)]');
  v := pg_temp.ek_as(mgrA, format('select public.open_ec_team_report(%L, %L, %L, %L)', kid, current_date - 367, current_date, 'x'));
  fails := fails || coalesce(pg_temp.ek_re('R3b at most a year', v, '^err:ec_bad_period'), '[early_childhood_key_worker_regression.sql R3b failure (message had a NULL part)]');
  v := pg_temp.ek_as(mgrA, format('select public.open_ec_team_report(%L, %L, %L, %L)', kid, current_date - 30, current_date, ' '));
  fails := fails || coalesce(pg_temp.ek_re('R3c a title is required', v, '^err:ec_text_required'), '[early_childhood_key_worker_regression.sql R3c failure (message had a NULL part)]');
  v := pg_temp.ek_as(mgrA, format('select public.open_ec_team_report(%L, %L, %L, %L)', pg_temp.ek('kidAged'), current_date - 30, current_date, 'x'));
  fails := fails || coalesce(pg_temp.ek_re('R15 team reports are for NDIS participants', v, '^err:ec_not_ndis'), '[early_childhood_key_worker_regression.sql R15 failure (message had a NULL part)]');
  v := pg_temp.ek_as(audA, format('select public.open_ec_team_report(%L, %L, %L, %L)', kid, current_date - 30, current_date, 'x'));
  fails := fails || coalesce(pg_temp.ek_re('R2d nor an auditor', v, '^err:ec_not_lead'), '[early_childhood_key_worker_regression.sql R2d failure (message had a NULL part)]');
  v := pg_temp.ek_as(mgrA, format('select public.open_ec_team_report(%L, %L, %L, %L)', kid, current_date - 30, current_date, 'Second draft'));
  v_rep2 := substr(v, 4)::uuid;

  v := pg_temp.ek_as(wOT, format('select public.save_ec_report_contribution(%L, %L, %L, %L, %L, %L)', v_rep, g1,
                                 'Sits for 10 minutes with the new seat', 'Sat 2 minutes (March)', 'Sits 10 minutes', 'Keep the seat at kindy too'));
  fails := fails || coalesce(pg_temp.ek_re('R4 a team member adds their part', v, '^ok:[0-9a-f-]{36}$'), '[early_childhood_key_worker_regression.sql R4 failure (message had a NULL part)]');
  select discipline || '/' || employee_id::text into v from public.ec_report_contributions where report_id = v_rep and goal_id = g1;
  fails := fails || coalesce(pg_temp.ek_eq('R4b with the discipline the office recorded', v, 'occupational_therapy/' || pg_temp.ek('eOT')::text), '[early_childhood_key_worker_regression.sql R4b failure (message had a NULL part)]');
  v := pg_temp.ek_as(wOT, format('select public.save_ec_report_contribution(%L, %L, %L, null, null, null)', v_rep, g1, 'Sits for 12 minutes'));
  select count(*)::text || '/' || max(progress) || '/' || coalesce(max(baseline), '-') into v from public.ec_report_contributions where report_id = v_rep and goal_id = g1;
  fails := fails || coalesce(pg_temp.ek_eq('R5 saving again edits the same entry', v, '1/Sits for 12 minutes/-'), '[early_childhood_key_worker_regression.sql R5 failure (message had a NULL part)]');
  v := pg_temp.ek_as(wOT, format('select public.save_ec_report_contribution(%L, null, %L, null, null, null)', v_rep, 'Family is confident with the routine'));
  v := pg_temp.ek_as(wKW, format('select public.save_ec_report_contribution(%L, %L, %L, null, null, %L)', v_rep, g2, 'Uses three signs at kindy', 'Visit kindy monthly'));
  select count(*) into v_n from public.ec_report_contributions where report_id = v_rep;
  fails := fails || coalesce(pg_temp.ek_eq('R5b a general entry and the key worker''s own', v_n::text, '3'), '[early_childhood_key_worker_regression.sql R5b failure (message had a NULL part)]');
  v := pg_temp.ek_as(wSW, format('select public.save_ec_report_contribution(%L, %L, %L, null, null, null)', v_rep, g1, 'x'));
  fails := fails || coalesce(pg_temp.ek_re('R6 a support worker without a discipline cannot', v, '^err:ec_not_team_member'), '[early_childhood_key_worker_regression.sql R6 failure (message had a NULL part)]');
  v := pg_temp.ek_as(wX, format('select public.save_ec_report_contribution(%L, %L, %L, null, null, null)', v_rep, g1, 'x'));
  fails := fails || coalesce(pg_temp.ek_re('R6b a worker not on the team cannot', v, '^err:ec_not_team_member'), '[early_childhood_key_worker_regression.sql R6b failure (message had a NULL part)]');
  v := pg_temp.ek_as(mgrA, format('select public.save_ec_report_contribution(%L, %L, %L, null, null, null)', v_rep, g1, 'x'));
  fails := fails || coalesce(pg_temp.ek_re('R6c a manager with no place on the team cannot', v, '^err:ec_not_team_member'), '[early_childhood_key_worker_regression.sql R6c failure (message had a NULL part)]');
  v := pg_temp.ek_as(wB, format('select public.save_ec_report_contribution(%L, %L, %L, null, null, null)', v_rep, g1, 'x'));
  -- (R06B: refused as not on the team, the answer a worker off the team gets for any report, real or not)
  fails := fails || coalesce(pg_temp.ek_re('R6d another organisation cannot', v, '^err:ec_not_team_member'), '[early_childhood_key_worker_regression.sql R6d failure (message had a NULL part)]');
  v := pg_temp.ek_as(wGone, format('select public.save_ec_report_contribution(%L, %L, %L, null, null, null)', v_rep, g1, 'x'));
  fails := fails || coalesce(pg_temp.ek_re('R6e a team member whose employee record is inactive cannot', v, '^err:ec_not_team_member'), '[early_childhood_key_worker_regression.sql R6e failure (message had a NULL part)]');
  v := pg_temp.ek_as(wOT, format('select public.save_ec_report_contribution(%L, %L, %L, null, null, null)', v_rep, pg_temp.ek('gOther'), 'x'));
  fails := fails || coalesce(pg_temp.ek_re('R7 the goal must be the child''s', v, '^err:ec_goal_not_found'), '[early_childhood_key_worker_regression.sql R7 failure (message had a NULL part)]');
  v := pg_temp.ek_as(wOT, format('select public.save_ec_report_contribution(%L, %L, %L, null, null, null)', v_rep, pg_temp.ek('gPend'), 'x'));
  fails := fails || coalesce(pg_temp.ek_re('R7b and reviewed', v, '^err:ec_goal_not_found'), '[early_childhood_key_worker_regression.sql R7b failure (message had a NULL part)]');
  v := pg_temp.ek_as(wOT, format('select public.save_ec_report_contribution(%L, %L, %L, null, null, null)', v_rep, g1, ''));
  fails := fails || coalesce(pg_temp.ek_re('R8 progress is required', v, '^err:ec_text_required'), '[early_childhood_key_worker_regression.sql R8 failure (message had a NULL part)]');
  v := pg_temp.ek_as(wOT, format('select public.save_ec_report_contribution(%L, %L, %L, null, null, %L)', v_rep, g1, 'p', repeat('r', 2001)));
  fails := fails || coalesce(pg_temp.ek_re('R8b recommendations at most 2000', v, '^err:ec_text_too_long'), '[early_childhood_key_worker_regression.sql R8b failure (message had a NULL part)]');

  v := pg_temp.ek_as(wOT, format('select public.finalise_ec_team_report(%L, %L, null, null, null)', v_rep, 'Summary'));
  fails := fails || coalesce(pg_temp.ek_re('R9 a team member cannot finalise', v, '^err:ec_not_lead'), '[early_childhood_key_worker_regression.sql R9 failure (message had a NULL part)]');
  v := pg_temp.ek_as(wKW, format('select public.finalise_ec_team_report(%L, %L, null, null, null)', v_rep, '  '));
  fails := fails || coalesce(pg_temp.ek_re('R9b a summary is required', v, '^err:ec_report_empty'), '[early_childhood_key_worker_regression.sql R9b failure (message had a NULL part)]');
  v := pg_temp.ek_as(wKW, format('select public.finalise_ec_team_report(%L, %L, null, null, null)', v_rep2, 'Summary'));
  fails := fails || coalesce(pg_temp.ek_re('R9c and at least one contribution', v, '^err:ec_report_empty'), '[early_childhood_key_worker_regression.sql R9c failure (message had a NULL part)]');
  v := pg_temp.ek_as(mgrB, format('select public.finalise_ec_team_report(%L, %L, null, null, null)', v_rep, 'Summary'));
  fails := fails || coalesce(pg_temp.ek_re('R9d another organisation cannot', v, '^err:ec_not_found'), '[early_childhood_key_worker_regression.sql R9d failure (message had a NULL part)]');

  v := pg_temp.ek_as(wKW, format('select public.finalise_ec_team_report(%L, %L, null, null, %L)', v_rep, 'Summary', current_date + 1));
  fails := fails || coalesce(pg_temp.ek_re('R9e services cannot start after the period', v, '^err:ec_bad_period'), '[early_childhood_key_worker_regression.sql R9e failure (message had a NULL part)]');
  v := pg_temp.ek_as(wKW, format('select public.finalise_ec_team_report(%L, %L, null, null, %L)', v_rep, 'Summary', '1900-01-01'));
  fails := fails || coalesce(pg_temp.ek_re('R9f nor before the child was born', v, '^err:ec_bad_period'), '[early_childhood_key_worker_regression.sql R9f failure (message had a NULL part)]');
  v := pg_temp.ek_as(wKW, format('select public.finalise_ec_team_report(%L, %L, %L, %L, %L)', v_rep,
                                 'Good progress at meals and at kindy', 'Keep the seat; add a kindy visit', 'Mum, Dad, kindy educator', '2026-02-02'));
  fails := fails || coalesce(pg_temp.ek_eq('R10 the key worker finalises', v, 'ok:'), '[early_childhood_key_worker_regression.sql R10 failure (message had a NULL part)]');
  select collated into v_j from public.ec_team_reports where id = v_rep;
  select status || '/' || (finalised_by = wKW)::text || '/' || people_involved || '/' || services_started::text into v from public.ec_team_reports where id = v_rep;
  fails := fails || coalesce(pg_temp.ek_eq('R10b final, by the key worker, with when services started', v, 'final/true/Mum, Dad, kindy educator/2026-02-02'), '[early_childhood_key_worker_regression.sql R10b failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.ek_eq('R10c the snapshot names the key worker and qualification',
    (v_j->'key_worker'->>'name') || '/' || (v_j->'key_worker'->>'qualification'), 'Therapist eKW/Speech Pathologist, CPSP'), '[early_childhood_key_worker_regression.sql R10c failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.ek_eq('R10d the team is the members with a discipline',
    (select string_agg(x->>'discipline', ',' order by x->>'discipline') from jsonb_array_elements(v_j->'team') x),
    'occupational_therapy,physiotherapy,speech_pathology'), '[early_childhood_key_worker_regression.sql R10d failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.ek_eq('R10e the child''s reviewed goals, in order',
    (select string_agg(x->>'goal_text', '|' order by o) from jsonb_array_elements(v_j->'goals') with ordinality t(x, o)),
    'Eat a meal with the family at the table|Ask for help with words or signs at kindy'), '[early_childhood_key_worker_regression.sql R10e failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.ek_eq('R10f each goal carries its parts and contributions',
    (select string_agg(jsonb_array_length(x->'parts')::text || ':' || jsonb_array_length(x->'contributions')::text, ',' order by o)
       from jsonb_array_elements(v_j->'goals') with ordinality t(x, o)), '2:1,0:1'), '[early_childhood_key_worker_regression.sql R10f failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.ek_eq('R10g the general entry',
    (select string_agg(x->>'progress', '|') from jsonb_array_elements(v_j->'general') x), 'Family is confident with the routine'), '[early_childhood_key_worker_regression.sql R10g failure (message had a NULL part)]');

  v := pg_temp.ek_as(wOT, format('select public.save_ec_report_contribution(%L, %L, %L, null, null, null)', v_rep, g1, 'late'));
  fails := fails || coalesce(pg_temp.ek_re('R11 a final report takes no more input', v, '^err:ec_report_final'), '[early_childhood_key_worker_regression.sql R11 failure (message had a NULL part)]');
  v := pg_temp.ek_as(wKW, format('select public.finalise_ec_team_report(%L, %L, null, null, null)', v_rep, 'again'));
  fails := fails || coalesce(pg_temp.ek_re('R11b nor finalises twice', v, '^err:ec_report_final'), '[early_childhood_key_worker_regression.sql R11b failure (message had a NULL part)]');
  v := pg_temp.ek_as(mgrA, format('select public.delete_ec_team_report(%L)', v_rep));
  fails := fails || coalesce(pg_temp.ek_re('R11c nor is deleted', v, '^err:ec_report_final'), '[early_childhood_key_worker_regression.sql R11c failure (message had a NULL part)]');
  v := pg_temp.ek_as(wOT, format('select public.delete_ec_team_report(%L)', v_rep2));
  fails := fails || coalesce(pg_temp.ek_re('R12 a team member cannot delete a draft', v, '^err:ec_not_lead'), '[early_childhood_key_worker_regression.sql R12 failure (message had a NULL part)]');
  v := pg_temp.ek_as(wKW, format('select public.delete_ec_team_report(%L)', v_rep2));
  select count(*) into v_n from public.ec_team_reports where id = v_rep2;
  fails := fails || coalesce(pg_temp.ek_eq('R12b the key worker can', v || '/' || v_n::text, 'ok:/0'), '[early_childhood_key_worker_regression.sql R12b failure (message had a NULL part)]');
  v := pg_temp.ek_as(wKW, format('select public.save_ec_goal_part(%L, %L, %L, %L, %L, %L, %L)', v_part, g1, 'occupational_therapy',
                                 pg_temp.ek('eOT'), 'Changed after the report', null, 'achieved'));
  select collated into v_j from public.ec_team_reports where id = v_rep;
  fails := fails || coalesce(pg_temp.ek_eq('R13 the final report keeps what was signed off',
    (select string_agg(p->>'strategy', '|' order by p->>'strategy') from jsonb_array_elements(v_j->'goals'->0->'parts') p),
    'Choice-making with two foods held up|Seating set-up for the whole meal'), '[early_childhood_key_worker_regression.sql R13 failure (message had a NULL part)]');
  select count(*) into v_n from public.audit_logs where tenant_id = tA and action in
    ('ec_team_report_opened', 'ec_report_contribution_saved', 'ec_team_report_finalised', 'ec_team_report_deleted');
  fails := fails || coalesce(pg_temp.ek_eq('R14 audited (2 opened, 4 contributions, 1 finalised, 1 deleted)', v_n::text, '8'), '[early_childhood_key_worker_regression.sql R14 failure (message had a NULL part)]');

  -- ===================================================================== V: reads and closed doors
  v := pg_temp.ek_as(wKW, format('select public.ec_child_workspace(%L)::text', kid));
  v_j := case when v like 'ok:%' then substr(v, 4)::jsonb end;
  fails := fails || coalesce(pg_temp.ek_eq('V1 the key worker''s workspace',
    concat_ws('/', v_j->>'can_lead', v_j->>'can_manage_team', v_j->>'my_discipline', v_j->>'eligible', v_j->>'age',
              jsonb_array_length(v_j->'goals')::text, jsonb_array_length(v_j->'reports')::text, jsonb_array_length(v_j->'team')::text),
    'true/false/speech_pathology/true/4/2/1/4'), '[early_childhood_key_worker_regression.sql V1 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.ek_eq('V1b an inactive member is marked',
    (select string_agg((x->>'name') || ':' || (x->>'employee_active'), ',' order by x->>'name') from jsonb_array_elements(v_j->'team') x
      where (x->>'employee_active')::boolean is false), 'Therapist eGone:false'), '[early_childhood_key_worker_regression.sql V1b failure (message had a NULL part)]');
  v := pg_temp.ek_as(wOT, format('select (public.ec_child_workspace(%L)->>%L)', kid, 'can_lead'));
  fails := fails || coalesce(pg_temp.ek_eq('V2 a team member reads it but does not lead', v, 'ok:false'), '[early_childhood_key_worker_regression.sql V2 failure (message had a NULL part)]');
  v := pg_temp.ek_as(wSW, format('select public.ec_child_workspace(%L)::text', kid));
  fails := fails || coalesce(pg_temp.ek_re('V3 a support worker without a discipline does not', v, '^err:ec_not_team_member'), '[early_childhood_key_worker_regression.sql V3 failure (message had a NULL part)]');
  v := pg_temp.ek_as(wX, format('select public.ec_child_workspace(%L)::text', kid));
  fails := fails || coalesce(pg_temp.ek_re('V3b nor a worker off the team', v, '^err:ec_not_team_member'), '[early_childhood_key_worker_regression.sql V3b failure (message had a NULL part)]');
  v := pg_temp.ek_as(wGone, format('select public.ec_child_workspace(%L)::text', kid));
  fails := fails || coalesce(pg_temp.ek_re('V3g nor a member whose employee record is inactive', v, '^err:ec_not_team_member'), '[early_childhood_key_worker_regression.sql V3g failure (message had a NULL part)]');
  v := pg_temp.ek_as(mgrB, format('select public.ec_child_workspace(%L)::text', kid));
  fails := fails || coalesce(pg_temp.ek_re('V3c nor another organisation', v, '^err:ec_not_found'), '[early_childhood_key_worker_regression.sql V3c failure (message had a NULL part)]');
  v := pg_temp.ek_as(viewA, format('select (public.ec_child_workspace(%L)->>%L)', kid, 'can_lead'));
  fails := fails || coalesce(pg_temp.ek_eq('V3d a viewer reads it', v, 'ok:false'), '[early_childhood_key_worker_regression.sql V3d failure (message had a NULL part)]');
  v := pg_temp.ek_as(audA, format('select (public.ec_child_workspace(%L)->>%L)', kid, 'can_lead'));
  fails := fails || coalesce(pg_temp.ek_eq('V3h an auditor reads it', v, 'ok:false'), '[early_childhood_key_worker_regression.sql V3h failure (message had a NULL part)]');
  v := pg_temp.ek_as(famA, format('select public.ec_child_workspace(%L)::text', kid));
  fails := fails || coalesce(pg_temp.ek_re('V3i a family portal login does not', v, '^err:ec_not_team_member'), '[early_childhood_key_worker_regression.sql V3i failure (message had a NULL part)]');
  v := pg_temp.ek_as(mgrA, format('select (public.ec_child_workspace(%L)->>%L)', kid, 'can_manage_team'));
  fails := fails || coalesce(pg_temp.ek_eq('V3e a manager manages the team', v, 'ok:true'), '[early_childhood_key_worker_regression.sql V3e failure (message had a NULL part)]');
  v := pg_temp.ek_as(null, format('select public.ec_child_workspace(%L)::text', kid));
  fails := fails || coalesce(pg_temp.ek_re('V3f anon cannot call it', v, '^err:permission denied'), '[early_childhood_key_worker_regression.sql V3f failure (message had a NULL part)]');

  v := concat_ws(',',
    pg_temp.ek_as(wOT, 'select count(*)::text from public.ec_team_reports'),
    pg_temp.ek_as(wSW, 'select count(*)::text from public.ec_team_reports'),
    pg_temp.ek_as(wX, 'select count(*)::text from public.ec_report_contributions'),
    pg_temp.ek_as(viewA, 'select count(*)::text from public.ec_goal_parts'),
    pg_temp.ek_as(mgrB, 'select count(*)::text from public.ec_goal_parts'),
    pg_temp.ek_as(wPT, 'select count(*)::text from public.ec_report_contributions'),
    pg_temp.ek_as(audA, 'select count(*)::text from public.ec_team_reports'),
    pg_temp.ek_as(famA, 'select count(*)::text from public.ec_team_reports'),
    pg_temp.ek_as(wGone, 'select count(*)::text from public.ec_team_reports'));
  fails := fails || coalesce(pg_temp.ek_eq('V4 rows by RLS: team member, support worker, off the team, viewer, other organisation, team member, auditor, family, inactive member',
    v, 'ok:1,ok:0,ok:0,ok:2,ok:0,ok:3,ok:1,ok:0,ok:0'), '[early_childhood_key_worker_regression.sql V4 failure (message had a NULL part)]');

  v := pg_temp.ek_as(wKW, 'select public.ec_my_children()::text');
  v_j := case when v like 'ok:%' then substr(v, 4)::jsonb end;
  fails := fails || coalesce(pg_temp.ek_eq('V5 the key worker''s children',
    (select string_agg((x->>'child_name') || ':' || (x->>'is_key_worker') || ':' || (x->>'open_reports'), ',' order by x->>'child_name')
       from jsonb_array_elements(v_j) x), 'Kid Eight:true:0,Kid One:true:0'), '[early_childhood_key_worker_regression.sql V5 failure (message had a NULL part)]');
  v := pg_temp.ek_as(wSW, 'select public.ec_my_children()::text');
  fails := fails || coalesce(pg_temp.ek_eq('V5b a support worker has none', v, 'ok:[]'), '[early_childhood_key_worker_regression.sql V5b failure (message had a NULL part)]');

  v := concat_ws(',',
    pg_temp.ek_as(mgrA, format('insert into public.ec_team_reports (tenant_id, client_id, title, period_start, period_end) values (%L, %L, %L, current_date, current_date) returning id', tA, kid, 'x')),
    pg_temp.ek_as(wOT, format('update public.ec_report_contributions set progress = %L where report_id = %L returning id', 'forged', v_rep)),
    pg_temp.ek_as(mgrA, 'delete from public.ec_goal_parts returning id'),
    pg_temp.ek_as(wKW, format('insert into public.ec_goal_parts (tenant_id, client_id, goal_id, discipline, strategy) values (%L, %L, %L, %L, %L) returning id', tA, kid, g1, 'other', 'x')));
  fails := fails || coalesce(pg_temp.ek_re('V6 nobody writes the tables directly', v,
    '^err:permission denied[^,]*,err:permission denied[^,]*,err:permission denied[^,]*,err:permission denied'), '[early_childhood_key_worker_regression.sql V6 failure (message had a NULL part)]');
  v := pg_temp.ek_as(mgrA, format('select public._ec_collate(%L)::text', v_rep));
  fails := fails || coalesce(pg_temp.ek_re('V7 the collate helper is not callable by a client', v, '^err:permission denied'), '[early_childhood_key_worker_regression.sql V7 failure (message had a NULL part)]');
  select string_agg(p.proname, ',' order by p.proname) into v
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname in ('set_ec_team_member', 'save_ec_goal_part', 'open_ec_team_report', 'save_ec_report_contribution',
                       'finalise_ec_team_report', 'delete_ec_team_report', 'ec_child_workspace', 'ec_my_children',
                       '_ec_member_discipline', '_ec_is_key_worker', '_ec_can_read', '_ec_collate', '_ec_goal_client')
     and has_function_privilege('anon', p.oid, 'execute');
  fails := fails || coalesce(pg_temp.ek_eq('V8 none is anon-executable', coalesce(v, '-'), '-'), '[early_childhood_key_worker_regression.sql V8 failure (message had a NULL part)]');

  -- ===================================================================== B: (R06B) nothing told to who may not see it
  perform set_config('session_replication_role', 'replica', true);
  insert into ek_ids values ('kidBAged', gen_random_uuid()), ('kidBNoDob', gen_random_uuid());
  insert into public.clients (id, tenant_id, name, segment, date_of_birth) values
    (pg_temp.ek('kidBAged'), pg_temp.ek('tB'), 'West Aged', 'aged_care', current_date - 30000),
    (pg_temp.ek('kidBNoDob'), pg_temp.ek('tB'), 'West No Date', 'ndis', null);
  perform set_config('session_replication_role', 'origin', true);
  select string_agg(pg_temp.ek_as(mgrA, format(
           'insert into public.client_assignments (tenant_id, client_id, employee_id, is_key_worker, discipline, qualification) values (%L, %L, %L, true, %L, %L) returning id',
           pg_temp.ek('tB'), pg_temp.ek(k), pg_temp.ek('eB'), 'psychology', 'Psychologist')), ' | ' order by k) into v
    from unnest(array['kidB', 'kidBAged', 'kidBNoDob']) k;
  fails := fails || coalesce(pg_temp.ek_eq('B1 another organisation''s client gives one answer to a key worker write, whatever it is',
    v, 'err:ec_not_found: client not found | err:ec_not_found: client not found | err:ec_not_found: client not found'), '[early_childhood_key_worker_regression.sql B1 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.ek_eq('B1b the key worker trigger runs as the writer',
    (select (not prosecdef)::text from pg_proc where oid = 'public.tg_client_assignment_key_worker()'::regprocedure), 'true'), '[early_childhood_key_worker_regression.sql B1b failure (message had a NULL part)]');
  select string_agg(r || ':' || coalesce((select bool_or(t->>'employee_id' = pg_temp.ek('eSW')::text)::text
                                            from jsonb_array_elements((substr(pg_temp.ek_as(pg_temp.ek(r), format('select public.ec_child_workspace(%L)::text', kid)), 4)::jsonb)->'team') t), '-'),
                    ',' order by r) into v
    from unnest(array['mgrA', 'viewA', 'wKW']) r;
  fails := fails || coalesce(pg_temp.ek_eq('B2 the workspace shows a support worker off the team to staff only', v, 'mgrA:true,viewA:false,wKW:false'), '[early_childhood_key_worker_regression.sql B2 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.ek_eq('B3 a worker off the team: the same refusal for an existing child as a made-up one',
    pg_temp.ek_as(wX, format('select public.ec_child_workspace(%L)::text', kid)),
    pg_temp.ek_as(wX, format('select public.ec_child_workspace(%L)::text', gen_random_uuid()))), '[early_childhood_key_worker_regression.sql B3 failure (message had a NULL part)]');
  select string_agg(pg_temp.ek_as(wX, format('select public.open_ec_team_report(%L, current_date - 30, current_date, %L)::text', c, 'Probe')), ' | ' order by ord) into v
    from unnest(array[kid, pg_temp.ek('kidAged'), gen_random_uuid()]) with ordinality u(c, ord);
  fails := fails || coalesce(pg_temp.ek_re('B3b and for a report on an NDIS child, a non-NDIS client and a made-up one',
    v, '^(err:ec_not_lead[^|]*)( \| \1){2}$'), '[early_childhood_key_worker_regression.sql B3b failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.ek_eq('B3c and for a goal that exists and one that does not',
    pg_temp.ek_as(wX, format('select public.save_ec_goal_part(null, %L, %L, null, %L, null, null)::text', g1, 'physiotherapy', 'Probe')),
    pg_temp.ek_as(wX, format('select public.save_ec_goal_part(null, %L, %L, null, %L, null, null)::text', gen_random_uuid(), 'physiotherapy', 'Probe'))), '[early_childhood_key_worker_regression.sql B3c failure (message had a NULL part)]');

  select id::text into v from public.ec_team_reports where client_id = kid order by created_at limit 1;
  fails := fails || coalesce(pg_temp.ek_eq('B3d and for a report that exists and one that does not: contribute, finalise, delete',
    concat_ws(' | ',
      pg_temp.ek_as(wX, format('select public.save_ec_report_contribution(%L, null, %L, null, null, null)::text', v, 'Probe')),
      pg_temp.ek_as(wX, format('select public.finalise_ec_team_report(%L, %L, null, null, null)::text', v, 'Probe')),
      pg_temp.ek_as(wX, format('select public.delete_ec_team_report(%L)::text', v))),
    concat_ws(' | ',
      pg_temp.ek_as(wX, format('select public.save_ec_report_contribution(%L, null, %L, null, null, null)::text', gen_random_uuid(), 'Probe')),
      pg_temp.ek_as(wX, format('select public.finalise_ec_team_report(%L, %L, null, null, null)::text', gen_random_uuid(), 'Probe')),
      pg_temp.ek_as(wX, format('select public.delete_ec_team_report(%L)::text', gen_random_uuid())))), '[early_childhood_key_worker_regression.sql B3d failure (message had a NULL part)]');

  -- the same, for a caller who is on a team and a key worker, about another child: so a role check that looked at the
  -- caller instead of the child would show (review round 2)
  perform set_config('session_replication_role', 'replica', true);
  insert into ek_ids values ('gKid2', gen_random_uuid()), ('repKid2', gen_random_uuid());
  insert into public.care_plan_goals (id, tenant_id, care_plan_id, goal_text, status, review_status, created_at)
  select pg_temp.ek('gKid2'), tA, cp.id, 'Kid Two goal', 'active', 'active', now() - interval '1 day'
    from public.care_plans cp where cp.client_id = pg_temp.ek('kid2') limit 1;
  insert into public.ec_team_reports (id, tenant_id, client_id, title, period_start, period_end, created_by)
  values (pg_temp.ek('repKid2'), tA, pg_temp.ek('kid2'), 'Kid Two report', current_date - 30, current_date, mgrA);
  perform set_config('session_replication_role', 'origin', true);
  fails := fails || coalesce(pg_temp.ek_eq('B3e the key worker of one child: another child''s workspace, report and goal answer as made-up ones',
    concat_ws(' | ',
      pg_temp.ek_as(wKW, format('select public.ec_child_workspace(%L)::text', pg_temp.ek('kid2'))),
      pg_temp.ek_as(wKW, format('select public.open_ec_team_report(%L, current_date - 30, current_date, %L)::text', pg_temp.ek('kid2'), 'Probe')),
      pg_temp.ek_as(wKW, format('select public.save_ec_goal_part(null, %L, %L, null, %L, null, null)::text', pg_temp.ek('gKid2'), 'physiotherapy', 'Probe')),
      pg_temp.ek_as(wKW, format('select public.save_ec_report_contribution(%L, null, %L, null, null, null)::text', pg_temp.ek('repKid2'), 'Probe')),
      pg_temp.ek_as(wKW, format('select public.finalise_ec_team_report(%L, %L, null, null, null)::text', pg_temp.ek('repKid2'), 'Probe')),
      pg_temp.ek_as(wKW, format('select public.delete_ec_team_report(%L)::text', pg_temp.ek('repKid2')))),
    concat_ws(' | ',
      pg_temp.ek_as(wKW, format('select public.ec_child_workspace(%L)::text', gen_random_uuid())),
      pg_temp.ek_as(wKW, format('select public.open_ec_team_report(%L, current_date - 30, current_date, %L)::text', gen_random_uuid(), 'Probe')),
      pg_temp.ek_as(wKW, format('select public.save_ec_goal_part(null, %L, %L, null, %L, null, null)::text', gen_random_uuid(), 'physiotherapy', 'Probe')),
      pg_temp.ek_as(wKW, format('select public.save_ec_report_contribution(%L, null, %L, null, null, null)::text', gen_random_uuid(), 'Probe')),
      pg_temp.ek_as(wKW, format('select public.finalise_ec_team_report(%L, %L, null, null, null)::text', gen_random_uuid(), 'Probe')),
      pg_temp.ek_as(wKW, format('select public.delete_ec_team_report(%L)::text', gen_random_uuid())))), '[early_childhood_key_worker_regression.sql B3e failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.ek_eq('B3f a viewer: a report that exists answers as a made-up one (contribute, finalise, delete)',
    concat_ws(' | ',
      pg_temp.ek_as(viewA, format('select public.save_ec_report_contribution(%L, null, %L, null, null, null)::text', pg_temp.ek('repKid2'), 'Probe')),
      pg_temp.ek_as(viewA, format('select public.finalise_ec_team_report(%L, %L, null, null, null)::text', pg_temp.ek('repKid2'), 'Probe')),
      pg_temp.ek_as(viewA, format('select public.delete_ec_team_report(%L)::text', pg_temp.ek('repKid2')))),
    concat_ws(' | ',
      pg_temp.ek_as(viewA, format('select public.save_ec_report_contribution(%L, null, %L, null, null, null)::text', gen_random_uuid(), 'Probe')),
      pg_temp.ek_as(viewA, format('select public.finalise_ec_team_report(%L, %L, null, null, null)::text', gen_random_uuid(), 'Probe')),
      pg_temp.ek_as(viewA, format('select public.delete_ec_team_report(%L)::text', gen_random_uuid())))), '[early_childhood_key_worker_regression.sql B3f failure (message had a NULL part)]');
  select count(*) into v_n from public.ec_team_reports where id = pg_temp.ek('repKid2');
  fails := fails || coalesce(pg_temp.ek_eq('B3g and the report is untouched', v_n::text, '1'), '[early_childhood_key_worker_regression.sql B3g failure (message had a NULL part)]');

  -- ===================================================================== A: audit actions are server-only
  select string_agg(a, ',' order by a) into v
    from unnest(array['ec_team_member_set', 'ec_goal_part_saved', 'ec_team_report_opened', 'ec_report_contribution_saved',
                      'ec_team_report_finalised', 'ec_team_report_deleted']) a
   where not (a = any (public.audit_server_only_actions()));
  fails := fails || coalesce(pg_temp.ek_eq('A1 every action is in the server-only list', coalesce(v, '-'), '-'), '[early_childhood_key_worker_regression.sql A1 failure (message had a NULL part)]');
  v := pg_temp.ek_as(wKW, format('insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id) values (%L, %L, %L, %L, %L) returning id',
                                 tA, wKW, 'ec_team_report_finalised', 'ec_team_report', v_rep));
  fails := fails || coalesce(pg_temp.ek_re('A2 a signed-in user cannot write a look-alike', v, '^err:'), '[early_childhood_key_worker_regression.sql A2 failure (message had a NULL part)]');

  -- F: the final report is locked against direct changes (here as the owner, with no signed-in user)
  begin
    update public.ec_team_reports set summary = 'rewritten' where id = v_rep;
    v := 'ok';
  exception when others then v := 'err:' || sqlerrm; end;
  fails := fails || coalesce(pg_temp.ek_re('F1 a final report cannot be rewritten directly', v, '^err:ec_report_final'), '[early_childhood_key_worker_regression.sql F1 failure (message had a NULL part)]');
  begin
    delete from public.ec_team_reports where id = v_rep;
    v := 'ok';
  exception when others then v := 'err:' || sqlerrm; end;
  fails := fails || coalesce(pg_temp.ek_re('F2 nor deleted directly', v, '^err:ec_report_final'), '[early_childhood_key_worker_regression.sql F2 failure (message had a NULL part)]');
  begin
    update public.ec_report_contributions set progress = 'rewritten' where report_id = v_rep;
    v := 'ok';
  exception when others then v := 'err:' || sqlerrm; end;
  fails := fails || coalesce(pg_temp.ek_re('F3 nor its contributions', v, '^err:ec_report_final'), '[early_childhood_key_worker_regression.sql F3 failure (message had a NULL part)]');
  begin
    insert into public.ec_report_contributions (tenant_id, report_id, client_id, employee_id, discipline, goal_id, progress)
    values (tA, v_rep, kid, pg_temp.ek('ePT'), 'physiotherapy', null, 'added later');
    v := 'ok';
  exception when others then v := 'err:' || sqlerrm; end;
  fails := fails || coalesce(pg_temp.ek_re('F4 nor added to', v, '^err:ec_report_final'), '[early_childhood_key_worker_regression.sql F4 failure (message had a NULL part)]');
  delete from public.care_plan_goals where id = g2;
  select count(*) into v_n from public.ec_report_contributions where report_id = v_rep and goal_id = g2;
  select collated into v_j from public.ec_team_reports where id = v_rep;
  fails := fails || coalesce(pg_temp.ek_eq('F5 deleting a goal still cascades, and the signed-off snapshot keeps it',
    v_n::text || '/' || (select string_agg(x->>'goal_text', '|' order by o) from jsonb_array_elements(v_j->'goals') with ordinality t(x, o)),
    '0/Eat a meal with the family at the table|Ask for help with words or signs at kindy'), '[early_childhood_key_worker_regression.sql F5 failure (message had a NULL part)]');
  begin
    delete from public.clients where id = kid;
    v := 'ok';
  exception when others then v := 'err:' || sqlerrm; end;
  select v || '/' || count(*)::text into v from public.ec_team_reports where id = v_rep;
  fails := fails || coalesce(pg_temp.ek_re('F6 deleting the child is refused while it has a final report', v, '^err:ec_report_final.*/1$'), '[early_childhood_key_worker_regression.sql F6 failure (message had a NULL part)]');

  if fails is distinct from '' then
    raise exception 'early childhood key worker regression failed: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'early childhood key worker regression: all checks passed';
end $$;

rollback;

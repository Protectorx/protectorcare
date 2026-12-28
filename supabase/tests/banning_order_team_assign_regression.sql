-- 20261228033300_banning_order_ec_team + 20261228033400_banning_order_client_assignment: a banning order in force
-- bars the two paths that link a worker to a client without rostering. Runs in CI against a database built from
-- migrations; everything is rolled back.
--
-- Pins:
--   T  set_ec_team_member: adding a worker with a banning order in force to a child's early childhood team is refused,
--      and naming them key worker is refused, with the reason; a worker with a record found that is not a banning
--      order in force is not refused (the Q22 warn-only rule); a clean worker is added and named; once an order is
--      recorded, taking the worker off the team still works, while adding them or naming them key worker is refused;
--      after a clean recheck lifts the order they can join again
--   A  client_assignments: an active assignment of a banned worker is refused on insert, on re-activation, on a row
--      given to them, on their row re-pointed at another participant, on a discipline set on their active row (the
--      early childhood link), and on the key worker role named on their active row; ending the assignment always goes
--      through, and so does an unrelated column update on an active row; a clean worker is assigned, removed and
--      assigned again; a lifted order allows it again
--   N  recording the order tells the managers how many active assignments and early childhood team rows the worker
--      has, to reassign, the way C18 counts rostered shifts
--   K  the new trigger function is closed to anon and authenticated

\set ON_ERROR_STOP on
begin;

create temp table bt_ids (k text primary key, v uuid) on commit drop;

-- runs p_sql as a signed-in user (as anon when p_uid is null): 'ok:<first column>' or 'err:<message>'
create function pg_temp.bt_as(p_uid uuid, p_sql text) returns text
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

create function pg_temp.bt_eq(p_label text, p_got text, p_expected text) returns text
language sql immutable as $f$
  select case when p_got is not distinct from p_expected then ''
              else format('[%s: got %s, expected %s] ', p_label, coalesce(p_got, '<null>'), coalesce(p_expected, '<null>')) end
$f$;

create function pg_temp.bt_re(p_label text, p_got text, p_re text) returns text
language sql immutable as $f$
  select case when coalesce(p_got, '') ~ p_re then ''
              else format('[%s: got %s, expected to match %s] ', p_label, coalesce(p_got, '<null>'), p_re) end
$f$;

create function pg_temp.bt(p_k text) returns uuid language sql stable as $f$ select v from bt_ids where k = p_k $f$;

-- set_ec_team_member as a call string
create function pg_temp.bt_set(p_client text, p_emp text, p_disc text, p_qual text, p_kw boolean) returns text
language sql stable as $f$
  select format('select public.set_ec_team_member(%L, %L, %L, %L, %L)', pg_temp.bt(p_client), pg_temp.bt(p_emp), p_disc, p_qual, p_kw)
$f$;

-- record_register_check('worker', ...) as a call string: a dated check; empty types mean a clean 'no_record' check;
-- p_supersedes corrects an earlier check of the same worker and register (the only lift that survives one instant)
create function pg_temp.bt_chk(p_worker text, p_types text, p_in_force boolean, p_day date, p_supersedes uuid default null) returns text
language sql stable as $f$
  select format('select public.record_register_check(''worker'', %L::uuid, ''Searched name'', %L::date, %L, %L::date + 90, %L::text[], false, %L, %s, ''ndis_act'', %L)::text',
                pg_temp.bt(p_worker), p_day, case when p_types = '{}' then 'no_record' else 'record_found' end, p_day, p_types,
                case when p_types = '{}' then null else 'Recorded by the suite' end,
                coalesce(quote_literal(p_supersedes) || '::uuid', 'null'), p_in_force)
$f$;

-- fixtures, written as the owner with triggers off
do $$
declare
  t uuid := gen_random_uuid(); k text; d date;
begin
  set local session_replication_role = replica;
  insert into bt_ids values ('tA', t);
  insert into public.tenants (id, name, slug, timezone) values (t, 'BT Org', 'bt-' || substr(md5(random()::text), 1, 10), 'Australia/Sydney');
  foreach k in array array['mgrA', 'admA'] loop
    insert into bt_ids values (k, gen_random_uuid());
    insert into auth.users (id, aud, role, email, created_at, updated_at)
      values (pg_temp.bt(k), 'authenticated', 'authenticated', k || '-' || pg_temp.bt(k) || '@bt.test', now(), now());
    insert into public.profiles (id, tenant_id, full_name) values (pg_temp.bt(k), t, 'Login ' || k)
      on conflict (id) do update set tenant_id = excluded.tenant_id;
  end loop;
  insert into public.user_roles (user_id, role) values (pg_temp.bt('mgrA'), 'manager'), (pg_temp.bt('admA'), 'company_admin');
  -- Ban Upfront is banned before any test; Mid Worker is banned in the middle of the story and lifted at the end;
  -- Noticed Worker has a record found that is not a banning order; Clean Worker is never checked
  foreach k in array array['eBan', 'eMid', 'eWarn', 'eClean'] loop
    insert into bt_ids values (k, gen_random_uuid());
  end loop;
  insert into public.employees (id, tenant_id, full_name, is_active) values
    (pg_temp.bt('eBan'), t, 'Ban Upfront', true),
    (pg_temp.bt('eMid'), t, 'Mid Worker', true),
    (pg_temp.bt('eWarn'), t, 'Noticed Worker', true),
    (pg_temp.bt('eClean'), t, 'Clean Worker', true);
  d := (now() at time zone 'Australia/Sydney')::date;
  insert into bt_ids select x.k, gen_random_uuid() from unnest(array['kid', 'kid2', 'cAdult', 'cOther']) as x(k);
  insert into public.clients (id, tenant_id, name, segment, date_of_birth) values
    (pg_temp.bt('kid'), t, 'Kid One', 'ndis', d - interval '4 years'),
    (pg_temp.bt('kid2'), t, 'Kid Two', 'ndis', d - interval '3 years'),
    (pg_temp.bt('cAdult'), t, 'Ada Adult', 'ndis', d - interval '40 years'),
    (pg_temp.bt('cOther'), t, 'Olive Other', 'ndis', d - interval '35 years');
  set local session_replication_role = origin;
end $$;

do $$
declare
  fails text := '';
  v text; v_n int; v_day date;
  tA uuid := pg_temp.bt('tA'); mgrA uuid := pg_temp.bt('mgrA'); admA uuid := pg_temp.bt('admA');
begin
  v_day := (now() at time zone 'Australia/Sydney')::date;

  -- ===================================================================== T: the early childhood team
  -- the order in force before any contact with the child
  v := pg_temp.bt_as(admA, pg_temp.bt_chk('eBan', '{banning_order}', true, v_day));
  fails := fails || coalesce(pg_temp.bt_re('T0 the banning order is recorded', v, '^ok:[0-9a-f-]{36}$'), '[banning_order_team_assign_regression.sql T0 failure (message had a NULL part)]');
  v := pg_temp.bt_as(mgrA, pg_temp.bt_set('kid', 'eBan', 'occupational_therapy', 'Occupational Therapist', false));
  fails := fails || coalesce(pg_temp.bt_re('T1 a banned worker cannot join the team', v, '^err:ec_banning_order_in_force: .*a banning order is in force against the worker'), '[banning_order_team_assign_regression.sql T1 failure (message had a NULL part)]');
  v := pg_temp.bt_as(mgrA, pg_temp.bt_set('kid', 'eBan', 'occupational_therapy', 'Occupational Therapist', true));
  fails := fails || coalesce(pg_temp.bt_re('T2 nor be named key worker', v, '^err:ec_banning_order_in_force'), '[banning_order_team_assign_regression.sql T2 failure (message had a NULL part)]');
  -- a clean worker: added, then named key worker
  v := pg_temp.bt_as(mgrA, pg_temp.bt_set('kid', 'eClean', 'speech_pathology', 'Speech Pathologist, CPSP', false));
  fails := fails || coalesce(pg_temp.bt_re('T3 a clean worker joins', v, '^ok:[0-9a-f-]{36}$'), '[banning_order_team_assign_regression.sql T3 failure (message had a NULL part)]');
  v := pg_temp.bt_as(mgrA, pg_temp.bt_set('kid', 'eClean', 'speech_pathology', 'Speech Pathologist, CPSP', true));
  fails := fails || coalesce(pg_temp.bt_re('T4 and is named key worker', v, '^ok:[0-9a-f-]{36}$'), '[banning_order_team_assign_regression.sql T4 failure (message had a NULL part)]');
  -- a record found that is not a banning order in force warns only (the Q22 rule)
  v := pg_temp.bt_as(admA, pg_temp.bt_chk('eWarn', '{compliance_notice}', null, v_day));
  fails := fails || coalesce(pg_temp.bt_re('T5a the record is entered', v, '^ok:[0-9a-f-]{36}$'), '[banning_order_team_assign_regression.sql T5a failure (message had a NULL part)]');
  v := pg_temp.bt_as(mgrA, pg_temp.bt_set('kid2', 'eWarn', 'psychology', 'Psychologist', true));
  fails := fails || coalesce(pg_temp.bt_re('T5 it does not bar them', v, '^ok:[0-9a-f-]{36}$'), '[banning_order_team_assign_regression.sql T5 failure (message had a NULL part)]');

  -- Mid Worker's story: assignments and team rows first, the order recorded after them
  v := pg_temp.bt_as(mgrA, format('insert into public.client_assignments (tenant_id, client_id, employee_id) values (%L, %L, %L) returning id',
                                  tA, pg_temp.bt('cAdult'), pg_temp.bt('eMid')));
  fails := fails || coalesce(pg_temp.bt_re('A1 a clean worker is assigned', v, '^ok:[0-9a-f-]{36}$'), '[banning_order_team_assign_regression.sql A1 failure (message had a NULL part)]');
  v := pg_temp.bt_as(mgrA, pg_temp.bt_set('kid', 'eMid', 'occupational_therapy', 'Occupational Therapist', false));
  fails := fails || coalesce(pg_temp.bt_re('T6 and joins a team', v, '^ok:[0-9a-f-]{36}$'), '[banning_order_team_assign_regression.sql T6 failure (message had a NULL part)]');
  v := pg_temp.bt_as(mgrA, pg_temp.bt_set('kid2', 'eMid', 'physiotherapy', 'Physiotherapist', false));
  fails := fails || coalesce(pg_temp.bt_re('T6b and another', v, '^ok:[0-9a-f-]{36}$'), '[banning_order_team_assign_regression.sql T6b failure (message had a NULL part)]');

  -- the order is recorded: three active assignments, two of them early childhood team rows
  v := pg_temp.bt_as(admA, pg_temp.bt_chk('eMid', '{banning_order}', true, v_day));
  fails := fails || coalesce(pg_temp.bt_re('T7 the order is recorded', v, '^ok:[0-9a-f-]{36}$'), '[banning_order_team_assign_regression.sql T7 failure (message had a NULL part)]');
  insert into bt_ids values ('chkMid', substr(v, 4)::uuid);
  select count(*) into v_n from public.notifications
   where title like '%a banning order is in force against Mid Worker%'
     and message like '%3 active client assignments (2 on a child%early childhood team)%';
  fails := fails || coalesce(pg_temp.bt_re('N1 the office is told the assignments and team rows to reassign', v_n::text, '^[1-9][0-9]*$'), '[banning_order_team_assign_regression.sql N1 failure (message had a NULL part)]');

  -- the existing rows stay (the office reassigns them), but every link is now refused
  v := pg_temp.bt_as(mgrA, pg_temp.bt_set('kid', 'eMid', null, null, false));
  fails := fails || coalesce(pg_temp.bt_re('T8 taking them off the team still works', v, '^ok:[0-9a-f-]{36}$'), '[banning_order_team_assign_regression.sql T8 failure (message had a NULL part)]');
  v := pg_temp.bt_as(mgrA, pg_temp.bt_set('kid', 'eMid', 'occupational_therapy', 'Occupational Therapist', false));
  fails := fails || coalesce(pg_temp.bt_re('T9 putting them back on is refused', v, '^err:ec_banning_order_in_force'), '[banning_order_team_assign_regression.sql T9 failure (message had a NULL part)]');
  v := pg_temp.bt_as(mgrA, pg_temp.bt_set('kid2', 'eMid', 'physiotherapy', 'Physiotherapist', true));
  fails := fails || coalesce(pg_temp.bt_re('T10 naming them key worker is refused', v, '^err:ec_banning_order_in_force'), '[banning_order_team_assign_regression.sql T10 failure (message had a NULL part)]');

  -- ===================================================================== A: client_assignments
  v := pg_temp.bt_as(admA, pg_temp.bt_chk('eBan2', '{banning_order}', true, v_day));
  fails := fails || coalesce(pg_temp.bt_re('A0a no check of a worker who does not exist', v, '^err:'), '[banning_order_team_assign_regression.sql A0a failure (message had a NULL part)]');
  v := pg_temp.bt_as(mgrA, format('insert into public.client_assignments (tenant_id, client_id, employee_id) values (%L, %L, %L) returning id',
                                  tA, pg_temp.bt('cAdult'), pg_temp.bt('eBan')));
  fails := fails || coalesce(pg_temp.bt_re('A2 an active assignment of a banned worker is refused', v, '^err:Cannot assign this worker: a banning order is in force against the worker'), '[banning_order_team_assign_regression.sql A2 failure (message had a NULL part)]');
  v := pg_temp.bt_as(mgrA, format('insert into public.client_assignments (tenant_id, client_id, employee_id, is_active) values (%L, %L, %L, false) returning id',
                                  tA, pg_temp.bt('cAdult'), pg_temp.bt('eBan')));
  fails := fails || coalesce(pg_temp.bt_re('A3 an ended one is not refused', v, '^ok:[0-9a-f-]{36}$'), '[banning_order_team_assign_regression.sql A3 failure (message had a NULL part)]');
  select v || '/' || count(*)::text into v from public.client_assignments where client_id = pg_temp.bt('cAdult') and employee_id = pg_temp.bt('eBan') and is_active;
  fails := fails || coalesce(pg_temp.bt_re('A3b and nothing active was written', v, '^ok:[0-9a-f-]{36}/0$'), '[banning_order_team_assign_regression.sql A3b failure (message had a NULL part)]');
  -- Mid Worker: ending goes through, re-activating is refused, a row is not given to them, the key worker role is not named
  v := pg_temp.bt_as(mgrA, format('update public.client_assignments set is_active = false where client_id = %L and employee_id = %L returning id',
                                  pg_temp.bt('cAdult'), pg_temp.bt('eMid')));
  fails := fails || coalesce(pg_temp.bt_re('A4 ending the assignment goes through', v, '^ok:[0-9a-f-]{36}$'), '[banning_order_team_assign_regression.sql A4 failure (message had a NULL part)]');
  v := pg_temp.bt_as(mgrA, format('update public.client_assignments set is_active = true where client_id = %L and employee_id = %L returning id',
                                  pg_temp.bt('cAdult'), pg_temp.bt('eMid')));
  fails := fails || coalesce(pg_temp.bt_re('A5 re-activating it is refused', v, '^err:Cannot assign this worker'), '[banning_order_team_assign_regression.sql A5 failure (message had a NULL part)]');
  -- a clean worker is removed and assigned again while Mid Worker is banned: only the banned worker is judged
  v := pg_temp.bt_as(mgrA, format('update public.client_assignments set is_active = false where client_id = %L and employee_id = %L returning id',
                                  pg_temp.bt('kid'), pg_temp.bt('eClean')));
  fails := fails || coalesce(pg_temp.bt_re('A5b ending another worker''s row goes through', v, '^ok:[0-9a-f-]{36}$'), '[banning_order_team_assign_regression.sql A5b failure (message had a NULL part)]');
  v := pg_temp.bt_as(mgrA, format('update public.client_assignments set is_active = true where client_id = %L and employee_id = %L returning id',
                                  pg_temp.bt('kid'), pg_temp.bt('eClean')));
  fails := fails || coalesce(pg_temp.bt_re('A5c and theirs is re-activated', v, '^ok:[0-9a-f-]{36}$'), '[banning_order_team_assign_regression.sql A5c failure (message had a NULL part)]');
  v := pg_temp.bt_as(mgrA, format('insert into public.client_assignments (tenant_id, client_id, employee_id) values (%L, %L, %L) returning id',
                                  tA, pg_temp.bt('cAdult'), pg_temp.bt('eMid')));
  fails := fails || coalesce(pg_temp.bt_re('A6 a new active assignment is refused', v, '^err:Cannot assign this worker'), '[banning_order_team_assign_regression.sql A6 failure (message had a NULL part)]');
  v := pg_temp.bt_as(mgrA, format('update public.client_assignments set is_key_worker = true where client_id = %L and employee_id = %L returning id',
                                  pg_temp.bt('kid2'), pg_temp.bt('eMid')));
  fails := fails || coalesce(pg_temp.bt_re('A7 the key worker role is not named on their row', v, '^err:Cannot assign this worker'), '[banning_order_team_assign_regression.sql A7 failure (message had a NULL part)]');
  -- the trigger fires on every update, so the hand-crafted paths are closed too: the row is not re-pointed at another
  -- participant, nor given a discipline (the early childhood link); an unrelated column update still passes
  v := pg_temp.bt_as(mgrA, format('update public.client_assignments set client_id = %L where client_id = %L and employee_id = %L returning id',
                                  pg_temp.bt('cOther'), pg_temp.bt('kid2'), pg_temp.bt('eMid')));
  fails := fails || coalesce(pg_temp.bt_re('A7b moving their active row to another participant is refused', v, '^err:Cannot assign this worker'), '[banning_order_team_assign_regression.sql A7b failure (message had a NULL part)]');
  select count(*)::text into v from public.client_assignments where client_id = pg_temp.bt('cOther') and employee_id = pg_temp.bt('eMid');
  fails := fails || coalesce(pg_temp.bt_eq('A7c the row did not move', v, '0'), '[banning_order_team_assign_regression.sql A7c failure (message had a NULL part)]');
  v := pg_temp.bt_as(mgrA, format('update public.client_assignments set discipline = %L where client_id = %L and employee_id = %L returning id',
                                  'psychology', pg_temp.bt('kid'), pg_temp.bt('eMid')));
  fails := fails || coalesce(pg_temp.bt_re('A7d giving their active row a discipline is refused', v, '^err:Cannot assign this worker'), '[banning_order_team_assign_regression.sql A7d failure (message had a NULL part)]');
  v := pg_temp.bt_as(mgrA, format('update public.client_assignments set updated_at = now() where client_id = %L and employee_id = %L returning id',
                                  pg_temp.bt('kid2'), pg_temp.bt('eMid')));
  fails := fails || coalesce(pg_temp.bt_re('A7e an unrelated column update still goes through', v, '^ok:[0-9a-f-]{36}$'), '[banning_order_team_assign_regression.sql A7e failure (message had a NULL part)]');
  -- a correction that finds nothing lifts the order: everything works again
  v := pg_temp.bt_as(admA, pg_temp.bt_chk('eMid', '{}', null, v_day, pg_temp.bt('chkMid')));
  fails := fails || coalesce(pg_temp.bt_re('A8 the recheck is recorded', v, '^ok:[0-9a-f-]{36}$'), '[banning_order_team_assign_regression.sql A8 failure (message had a NULL part)]');
  v := pg_temp.bt_as(mgrA, format('update public.client_assignments set is_active = true where client_id = %L and employee_id = %L returning id',
                                  pg_temp.bt('cAdult'), pg_temp.bt('eMid')));
  fails := fails || coalesce(pg_temp.bt_re('A9 the lifted order allows it again', v, '^ok:[0-9a-f-]{36}$'), '[banning_order_team_assign_regression.sql A9 failure (message had a NULL part)]');
  v := pg_temp.bt_as(mgrA, pg_temp.bt_set('kid', 'eMid', 'occupational_therapy', 'Occupational Therapist', true));
  fails := fails || coalesce(pg_temp.bt_re('T11 and they rejoin the team as key worker', v, '^ok:[0-9a-f-]{36}$'), '[banning_order_team_assign_regression.sql T11 failure (message had a NULL part)]');

  -- ===================================================================== K: the new function stays closed
  if has_function_privilege('anon', 'public.tg_client_assignment_banning_order()', 'EXECUTE')
     or has_function_privilege('authenticated', 'public.tg_client_assignment_banning_order()', 'EXECUTE') then
    fails := fails || coalesce(pg_temp.bt_eq('K1 a client role can run the new trigger function', 'open', 'closed'), '[banning_order_team_assign_regression.sql K1 failure (message had a NULL part)]');
  end if;

  if fails is distinct from '' then
    raise exception 'banning order team assign regression failed: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'banning order team assign regression: all checks passed';
end $$;

rollback;

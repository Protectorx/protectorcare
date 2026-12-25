-- 20261217150000_worker_scope_exempts_only_office_readers: the worker-scoped policies exempt only logins with no
-- organisation on their profile and office viewer/auditor logins that are not workers. A worker whose
-- employee record was archived, a worker login with no employee record, and a portal login stamped into an
-- organisation see none of the organisation's worker-scoped rows; everyone else sees what they saw before.
-- Runs in CI against a database built from migrations; everything is rolled back.
--
-- Pins (rows visible to each login, and writes):
--   S  staff (a manager) sees every row of the organisation
--   W  a linked worker sees their own rows only
--   G  a worker whose employee record was archived sees none, and cannot write a leave request
--   U  a worker login never linked to an employee record sees none, and cannot write a leave request
--   V  a viewer, an auditor, a listed auditor account without the auditor role, and a viewer whose only employee
--      record is in another organisation read every row, as before
--   K  only those are exempt: a login of the organisation with no role, a viewer that is also a worker, partner,
--      participant, family member or provider, and a viewer with an archived employee record there see none; a viewer with a live employee
--      record there sees only their own
--   F  a family-portal login stamped into the organisation by mistake sees none
--   P  a participant (no profile organisation) still reads their own shifts, and nothing else
--   X  a subcontractor-space admin (no profile organisation) still reads the space's shifts
--   O  a manager of another organisation sees none
--   A  a write the exemption governs: a no-role or archived login cannot file availability for a worker
--      (worker_self_scope's WITH CHECK), and the worker still can
--   N  no policy still exempts every login without an employee record

begin;

create temp table ws_fail (msg text) on commit drop;
create temp table ws_res (probe text) on commit drop;
create temp table ws_ids (k text primary key, v uuid) on commit drop;
grant insert, select on ws_fail, ws_res, ws_ids to authenticated;

create function pg_temp.ws(k text) returns uuid language sql stable as $f$ select v from ws_ids where ws_ids.k = $1 $f$;

-- rows `p_sql` (a count) returns when run as `p_uid`, or -1 if it errors
create function pg_temp.ws_count(p_uid uuid, p_sql text) returns bigint
language plpgsql as $f$
declare n bigint;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  begin
    execute p_sql into n;
  exception when others then
    n := -1;
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('request.jwt.claims', null, true);
  return n;
end $f$;

-- runs a write as `p_uid` and undoes it: 'rows:<n>' or 'err:<sqlstate>'
create function pg_temp.ws_try(p_uid uuid, p_sql text) returns text
language plpgsql as $f$
declare n bigint; v text; v_state text; v_msg text; v_detail text;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  begin
    execute p_sql;
    get diagnostics n = row_count;
    raise exception using errcode = 'P0001', message = 'ws_undo', detail = n::text;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_detail = pg_exception_detail;
    if v_state = 'P0001' and v_msg = 'ws_undo' then v := 'rows:' || v_detail; else v := 'err:' || v_state; end if;
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('request.jwt.claims', null, true);
  return coalesce(v, 'err:<null>');
end $f$;

-- fixtures, written as the owner with triggers off
do $$
declare
  t uuid := gen_random_uuid(); o uuid := gen_random_uuid();
  run uuid := gen_random_uuid(); c uuid := gen_random_uuid(); other_c uuid := gen_random_uuid();
  ent uuid := gen_random_uuid();
  k text;
begin
  set local session_replication_role = replica;
  insert into ws_ids values ('t', t), ('o', o), ('run', run), ('c', c), ('ent', ent);
  insert into public.tenants (id, name, slug) values (t, 'WS Care', 'ws-' || substr(md5(random()::text), 1, 10)),
                                                    (o, 'WS Other', 'wso-' || substr(md5(random()::text), 1, 10));
  -- SEC6 (20261226060300_module_entitlement_on_data): a module's data needs the module switched on and in the
  -- plan; these fixtures use paid modules, so their organisations are on Enterprise with every module on.
  update public.tenants set plan = 'enterprise' where id in (t, o);
  insert into public.tenant_modules (tenant_id, module_id, is_enabled)
  select x.tid, y.mid, true from unnest(array[t, o]) as x(tid), unnest(public.plan_default_modules('enterprise')) as y(mid)
  on conflict (tenant_id, module_id) do update set is_enabled = true;
  foreach k in array array['mgr', 'w1', 'w2', 'gone', 'unlinked', 'viewer', 'auditor', 'stamped', 'participant', 'space', 'outsider',
                            'member', 'v_emp', 'v_par', 'v_cli', 'v_fam', 'v_prov', 'v_gone', 'v_away', 'v_own', 'listed']
  loop
    insert into ws_ids values (k, gen_random_uuid());
    insert into auth.users (id, aud, role, email, created_at, updated_at)
    values (pg_temp.ws(k), 'authenticated', 'authenticated', k || '-' || pg_temp.ws(k) || '@ws.test', now(), now());
    insert into public.profiles (id, tenant_id, full_name) values (pg_temp.ws(k), null, k)
    on conflict (id) do update set tenant_id = null;
  end loop;
  update public.profiles set tenant_id = t
   where id in (pg_temp.ws('mgr'), pg_temp.ws('w1'), pg_temp.ws('w2'), pg_temp.ws('gone'), pg_temp.ws('unlinked'),
                pg_temp.ws('viewer'), pg_temp.ws('auditor'), pg_temp.ws('stamped'), pg_temp.ws('member'),
                pg_temp.ws('v_emp'), pg_temp.ws('v_par'), pg_temp.ws('v_cli'), pg_temp.ws('v_fam'), pg_temp.ws('v_prov'),
                pg_temp.ws('v_gone'), pg_temp.ws('v_away'),
                pg_temp.ws('v_own'), pg_temp.ws('listed'));
  update public.profiles set tenant_id = o where id = pg_temp.ws('outsider');
  insert into public.user_roles (user_id, role) values
    (pg_temp.ws('mgr'), 'manager'), (pg_temp.ws('w1'), 'employee'), (pg_temp.ws('w2'), 'employee'),
    (pg_temp.ws('gone'), 'employee'), (pg_temp.ws('unlinked'), 'employee'), (pg_temp.ws('viewer'), 'viewer'),
    (pg_temp.ws('auditor'), 'auditor'), (pg_temp.ws('stamped'), 'family'), (pg_temp.ws('participant'), 'client'),
    (pg_temp.ws('outsider'), 'manager'),
    (pg_temp.ws('v_emp'), 'viewer'), (pg_temp.ws('v_emp'), 'employee'), (pg_temp.ws('v_par'), 'viewer'),
    (pg_temp.ws('v_par'), 'partner'), (pg_temp.ws('v_cli'), 'viewer'), (pg_temp.ws('v_cli'), 'client'),
    (pg_temp.ws('v_fam'), 'viewer'), (pg_temp.ws('v_fam'), 'family'), (pg_temp.ws('v_prov'), 'viewer'),
    (pg_temp.ws('v_prov'), 'provider'),
    (pg_temp.ws('v_gone'), 'viewer'), (pg_temp.ws('v_away'), 'viewer'), (pg_temp.ws('v_own'), 'viewer');
  -- an auditor account listed in auditor_accounts, stamped into the organisation, without the auditor role
  insert into public.auditor_accounts (user_id, source, first_tenant_id) values (pg_temp.ws('listed'), 'auditor_assignment', t);

  insert into ws_ids values ('e1', gen_random_uuid()), ('e2', gen_random_uuid()), ('e3', gen_random_uuid()),
                            ('e4', gen_random_uuid()), ('e5', gen_random_uuid()), ('e6', gen_random_uuid());
  insert into public.employees (id, tenant_id, full_name, user_id, deleted_at) values
    (pg_temp.ws('e1'), t, 'Worker One', pg_temp.ws('w1'), null),
    (pg_temp.ws('e2'), t, 'Worker Two', pg_temp.ws('w2'), null),
    (pg_temp.ws('e3'), t, 'Worker Gone', pg_temp.ws('gone'), now() - interval '1 day'),
    -- a viewer who was once on the payroll here (archived), one on another organisation's, one on this one's
    (pg_temp.ws('e4'), t, 'Viewer Archived', pg_temp.ws('v_gone'), now() - interval '1 day'),
    (pg_temp.ws('e5'), o, 'Viewer Elsewhere', pg_temp.ws('v_away'), null),
    (pg_temp.ws('e6'), t, 'Viewer On Payroll', pg_temp.ws('v_own'), null);

  -- pay: one entry per employee of the organisation who has worked (e1, e2, e3, and the viewer on the payroll)
  insert into public.payroll_runs (id, tenant_id, run_number, period_start, period_end) values (run, t, 'WS-1', '2026-11-01', '2026-11-14');
  insert into public.payroll_entries (tenant_id, payroll_run_id, employee_id, gross_pay, net_pay) values
    (t, run, pg_temp.ws('e1'), 100, 80), (t, run, pg_temp.ws('e2'), 200, 160), (t, run, pg_temp.ws('e3'), 300, 240),
    (t, run, pg_temp.ws('e6'), 400, 320);
  -- leave: one request per employee
  insert into public.leave_requests (tenant_id, employee_id, start_date, end_date) values
    (t, pg_temp.ws('e1'), '2026-12-01', '2026-12-02'), (t, pg_temp.ws('e2'), '2026-12-03', '2026-12-04'),
    (t, pg_temp.ws('e3'), '2026-12-05', '2026-12-06');
  -- a participant with a portal login, and their shifts with each worker; one shift of a subcontractor's space
  insert into public.clients (id, tenant_id, name, user_id) values (c, t, 'Pat Participant', pg_temp.ws('participant')),
                                                                  (other_c, t, 'Someone Else', null);
  insert into public.client_allergies (tenant_id, client_id, allergen) values (t, c, 'Penicillin');
  insert into public.business_entities (id, tenant_id, entity_type, legal_name) values (ent, t, 'provider', 'Space Pty Ltd');
  insert into public.business_entity_members (entity_id, user_id, role, active) values (ent, pg_temp.ws('space'), 'owner', true);
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, subcontractor_entity_id) values
    (t, c, pg_temp.ws('e1'), '2026-12-01', '09:00', '10:00', 'scheduled', null),
    (t, c, pg_temp.ws('e2'), '2026-12-02', '09:00', '10:00', 'scheduled', null),
    (t, other_c, pg_temp.ws('e2'), '2026-12-03', '09:00', '10:00', 'scheduled', ent);
  set local session_replication_role = origin;
end $$;

-- every probe: (pin, login, table, rows it must see)
do $$
declare
  r record; n bigint; t uuid := pg_temp.ws('t'); o uuid := pg_temp.ws('o');
  q_pay text := format('select count(*) from public.payroll_entries where tenant_id in (%L, %L)', t, o);
  q_leave text := format('select count(*) from public.leave_requests where tenant_id in (%L, %L)', t, o);
  q_shift text := format('select count(*) from public.client_shifts where tenant_id in (%L, %L)', t, o);
  q_allergy text := format('select count(*) from public.client_allergies where tenant_id in (%L, %L)', t, o);
begin
  for r in
    select * from (values
      ('S', 'mgr', 'pay', 4), ('S', 'mgr', 'leave', 3), ('S', 'mgr', 'shift', 3), ('S', 'mgr', 'allergy', 1),
      ('W', 'w1', 'pay', 1), ('W', 'w1', 'leave', 1), ('W', 'w1', 'shift', 1),
      ('G', 'gone', 'pay', 0), ('G', 'gone', 'leave', 0), ('G', 'gone', 'shift', 0), ('G', 'gone', 'allergy', 0),
      ('U', 'unlinked', 'pay', 0), ('U', 'unlinked', 'leave', 0), ('U', 'unlinked', 'shift', 0), ('U', 'unlinked', 'allergy', 0),
      ('V', 'viewer', 'pay', 4), ('V', 'viewer', 'leave', 3), ('V', 'viewer', 'shift', 3), ('V', 'viewer', 'allergy', 1),
      ('V', 'auditor', 'pay', 4), ('V', 'auditor', 'leave', 3), ('V', 'auditor', 'shift', 3), ('V', 'auditor', 'allergy', 1),
      ('F', 'stamped', 'pay', 0), ('F', 'stamped', 'leave', 0), ('F', 'stamped', 'shift', 0), ('F', 'stamped', 'allergy', 0),
      ('P', 'participant', 'pay', 0), ('P', 'participant', 'leave', 0), ('P', 'participant', 'shift', 2), ('P', 'participant', 'allergy', 0),
      ('X', 'space', 'pay', 0), ('X', 'space', 'shift', 1),
      ('O', 'outsider', 'pay', 0), ('O', 'outsider', 'leave', 0), ('O', 'outsider', 'shift', 0), ('O', 'outsider', 'allergy', 0),
      ('V', 'listed', 'pay', 4), ('V', 'listed', 'shift', 3), ('V', 'v_away', 'pay', 4), ('V', 'v_away', 'shift', 3),
      ('K', 'member', 'pay', 0), ('K', 'member', 'shift', 0), ('K', 'v_emp', 'pay', 0), ('K', 'v_emp', 'shift', 0),
      ('K', 'v_par', 'pay', 0), ('K', 'v_par', 'shift', 0), ('K', 'v_cli', 'pay', 0), ('K', 'v_cli', 'shift', 0),
      ('K', 'v_fam', 'pay', 0), ('K', 'v_fam', 'shift', 0), ('K', 'v_prov', 'pay', 0), ('K', 'v_prov', 'shift', 0),
      ('K', 'v_gone', 'pay', 0), ('K', 'v_gone', 'shift', 0), ('K', 'v_own', 'pay', 1), ('K', 'v_own', 'shift', 0)
    ) as p(pin, who, tbl, expected)
  loop
    n := pg_temp.ws_count(pg_temp.ws(r.who), case r.tbl when 'pay' then q_pay when 'leave' then q_leave
                                                         when 'shift' then q_shift else q_allergy end);
    insert into ws_res values (r.pin || ' ' || r.who || ' ' || r.tbl);
    if n is distinct from r.expected then
      insert into ws_fail values (coalesce(format('[%s %s sees %s %s rows, expected %s]', r.pin, r.who, n, r.tbl, r.expected),
                                           '[worker_scope_exempt_regression.sql: a probe message had a NULL part]'));
    end if;
  end loop;
end $$;

-- G, U: an archived or unlinked worker login cannot file leave in the organisation, for themselves or anyone
do $$
declare w text; v text; who text;
begin
  foreach who in array array['gone', 'unlinked'] loop
    foreach w in array array['e1', 'e3'] loop
      v := pg_temp.ws_try(pg_temp.ws(who), format(
        'insert into public.leave_requests (tenant_id, employee_id, start_date, end_date) values (%L, %L, %L, %L)',
        pg_temp.ws('t'), pg_temp.ws(w), '2027-01-10', '2027-01-11'));
      insert into ws_res values ('write ' || who || ' ' || w);
      if v is distinct from 'err:42501' then
        insert into ws_fail values (coalesce(format('[%s could file leave for %s: %s]', who, w, v),
                                             '[worker_scope_exempt_regression.sql: a write message had a NULL part]'));
      end if;
    end loop;
  end loop;
  -- and a linked worker still can, for themselves
  v := pg_temp.ws_try(pg_temp.ws('w1'), format(
    'insert into public.leave_requests (tenant_id, employee_id, start_date, end_date) values (%L, %L, %L, %L)',
    pg_temp.ws('t'), pg_temp.ws('e1'), '2027-01-10', '2027-01-11'));
  insert into ws_res values ('write w1 e1');
  if v is distinct from 'rows:1' then
    insert into ws_fail values (coalesce(format('[w1 could not file their own leave: %s]', v),
                                         '[worker_scope_exempt_regression.sql: a write message had a NULL part]'));
  end if;
end $$;

-- A: availability is worker-scoped and has no write policy of its own for non-staff, so worker_self_scope's WITH CHECK
-- is what refuses a no-role or archived login filing it for a worker (under the old arm both got rows:1)
do $$
declare v text; who text; expected text;
begin
  foreach who in array array['member', 'gone', 'w1'] loop
    expected := case who when 'w1' then 'rows:1' else 'err:42501' end;
    v := pg_temp.ws_try(pg_temp.ws(who), format(
      'insert into public.worker_availability (tenant_id, employee_id, day_of_week, start_time, end_time) values (%L, %L, 1, %L, %L)',
      pg_temp.ws('t'), pg_temp.ws('e1'), '09:00', '17:00'));
    insert into ws_res values ('A ' || who);
    if v is distinct from expected then
      insert into ws_fail values (coalesce(format('[A %s files availability for worker one: %s, expected %s]', who, v, expected),
                                           '[worker_scope_exempt_regression.sql: an A message had a NULL part]'));
    end if;
  end loop;
end $$;

-- N
do $$
declare v_old int; v_new int;
begin
  select count(*) into v_old from pg_policies
   where coalesce(qual, '') like '%my_employee_id() IS NULL%' or coalesce(with_check, '') like '%my_employee_id() IS NULL%';
  select count(*) into v_new from pg_policies
   where coalesce(qual, '') like '%_worker_scope_exempt%' or coalesce(with_check, '') like '%_worker_scope_exempt%';
  insert into ws_res values ('N');
  if v_old is distinct from 0 or v_new is null or v_new < 65 then
    insert into ws_fail values (coalesce(format('[N %s policies still exempt every non-worker; %s use the narrow exemption]', v_old, v_new),
                                         '[worker_scope_exempt_regression.sql: the N message had a NULL part]'));
  end if;
end $$;

do $$
declare r record; fails text := ''; v_n int;
begin
  select count(*) into v_n from ws_res;
  for r in select msg from ws_fail order by msg loop
    fails := fails || coalesce(r.msg || ' ', '[a failure message had a NULL part] ');
  end loop;
  if v_n is null or v_n < 66 then
    fails := fails || coalesce(format('[only %s probes ran] ', coalesce(v_n, 0)), '[worker_scope_exempt_regression.sql: the probe count message had a NULL part]');
  end if;
  if fails is distinct from '' then
    raise exception 'worker scope exempt regression FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'worker scope exempt regression PASS (% probes: S, W, G, U, V, K, F, P, X, O, A, N)', v_n;
end $$;

rollback;

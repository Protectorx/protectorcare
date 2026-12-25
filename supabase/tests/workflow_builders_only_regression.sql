-- 20261224000800_workflows_built_only_by_managers: workflows and workflow_actions are written only by a manager, a
-- company_admin or a platform_admin of the organisation, directly or through save_workflow; every member still reads
-- them. Runs in CI against a database built from migrations; everything is rolled back.
--
-- Pins:
--   R  an employee, a viewer and a family login of the organisation still read its workflow and actions
--   I  an employee, a viewer and a family login cannot add a workflow or an action (refused with an error), nor save
--      one through save_workflow; a manager, a company_admin and a platform_admin can
--   U  an employee, a viewer and a family login change no workflow (switch it on or off, rename it) and no action
--      (point a manager's webhook elsewhere); a manager can
--   D  an employee, a viewer and a family login delete no workflow or action; a manager can
--   C  both tables carry the three builders_only_* policies, restrictive, for authenticated

begin;

create temp table wb_fail (msg text) on commit drop;
create temp table wb_res (probe text) on commit drop;
create temp table wb_ids (k text primary key, v uuid) on commit drop;
grant insert, select on wb_fail, wb_res, wb_ids to authenticated;

create function pg_temp.wb(k text) returns uuid language sql stable as $f$ select v from wb_ids where wb_ids.k = $1 $f$;

-- rows `p_sql` (a count) returns when run as `p_uid`, or -1 if it errors
create function pg_temp.wb_count(p_uid uuid, p_sql text) returns bigint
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
create function pg_temp.wb_try(p_uid uuid, p_sql text) returns text
language plpgsql as $f$
declare n bigint; v text; v_state text; v_msg text; v_detail text;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  begin
    execute p_sql;
    get diagnostics n = row_count;
    raise exception using errcode = 'P0001', message = 'wb_undo', detail = n::text;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_detail = pg_exception_detail;
    if v_state = 'P0001' and v_msg = 'wb_undo' then v := 'rows:' || v_detail; else v := 'err:' || v_state; end if;
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('request.jwt.claims', null, true);
  return coalesce(v, 'err:<null>');
end $f$;

create function pg_temp.wb_expect(p_label text, p_got text, p_expected text) returns void
language plpgsql as $f$
begin
  insert into wb_res values (p_label);
  if p_got is distinct from p_expected then
    insert into wb_fail values (coalesce(format('[%s: got %s, expected %s]', p_label, p_got, p_expected),
                                         '[workflow_builders_only_regression.sql: a probe message had a NULL part]'));
  end if;
end $f$;

-- fixtures, written as the owner with triggers off: an organisation, its people, and a manager's workflow with a
-- webhook action
do $$
declare
  t uuid := gen_random_uuid(); k text;
begin
  set local session_replication_role = replica;
  insert into wb_ids values ('t', t), ('wf', gen_random_uuid()), ('act', gen_random_uuid());
  insert into public.tenants (id, name, slug) values (t, 'WB Care', 'wb-' || substr(md5(random()::text), 1, 10));
  -- SEC6 (20261226060300_module_entitlement_on_data): workflows' rows need the module switched on and in the plan
  -- (Business+), so the organisation is on Business with workflows on.
  update public.tenants set plan = 'business' where id = t;
  insert into public.tenant_modules (tenant_id, module_id, is_enabled) values (t, 'workflows', true)
  on conflict (tenant_id, module_id) do update set is_enabled = true;
  foreach k in array array['mgr', 'cadmin', 'padmin', 'emp', 'viewer', 'fam'] loop
    insert into wb_ids values (k, gen_random_uuid());
    insert into auth.users (id, aud, role, email, created_at, updated_at)
    values (pg_temp.wb(k), 'authenticated', 'authenticated', k || '-' || pg_temp.wb(k) || '@wb.test', now(), now());
    insert into public.profiles (id, tenant_id, full_name) values (pg_temp.wb(k), t, k)
    on conflict (id) do update set tenant_id = t;
  end loop;
  insert into public.user_roles (user_id, role) values
    (pg_temp.wb('mgr'), 'manager'), (pg_temp.wb('cadmin'), 'company_admin'), (pg_temp.wb('padmin'), 'platform_admin'),
    (pg_temp.wb('emp'), 'employee'), (pg_temp.wb('viewer'), 'viewer'), (pg_temp.wb('fam'), 'family');
  insert into public.workflows (id, tenant_id, name, trigger_type, is_active, created_by)
  values (pg_temp.wb('wf'), t, 'New hire welcome', 'employee_added', true, pg_temp.wb('mgr'));
  insert into public.workflow_actions (id, workflow_id, action_type, action_config, action_order)
  values (pg_temp.wb('act'), pg_temp.wb('wf'), 'call_webhook', '{"url": "https://hooks.wb.example.com/in"}', 0);
end $$;

do $$
declare
  k text;
  v_ins_wf text := format(
    $q$insert into public.workflows (tenant_id, name, trigger_type, is_active, created_by)
       values (%L, 'Written directly', 'employee_added', true, auth.uid())$q$, pg_temp.wb('t'));
  v_ins_act text := format(
    $q$insert into public.workflow_actions (workflow_id, action_type, action_config, action_order)
       values (%L, 'call_webhook', '{"url": "https://elsewhere.example.com/x"}', 1)$q$, pg_temp.wb('wf'));
  v_save text := $q$select public.save_workflow('Saved', null, 'employee_added',
                      '[{"type": "send_notification", "config": {}}]'::jsonb, true)$q$;
  v_switch text := format($q$update public.workflows set is_active = false where id = %L$q$, pg_temp.wb('wf'));
  v_rename text := format($q$update public.workflows set name = 'Renamed' where id = %L$q$, pg_temp.wb('wf'));
  v_repoint text := format(
    $q$update public.workflow_actions set action_config = '{"url": "https://elsewhere.example.com/x"}' where id = %L$q$,
    pg_temp.wb('act'));
  v_del_act text := format($q$delete from public.workflow_actions where id = %L$q$, pg_temp.wb('act'));
  v_del_wf text := format($q$delete from public.workflows where id = %L$q$, pg_temp.wb('wf'));
begin
  foreach k in array array['emp', 'viewer', 'fam'] loop
    -- R
    perform pg_temp.wb_expect('R ' || k || ' reads the workflow',
      pg_temp.wb_count(pg_temp.wb(k), format('select count(*) from public.workflows where id = %L', pg_temp.wb('wf')))::text, '1');
    perform pg_temp.wb_expect('R ' || k || ' reads the action',
      pg_temp.wb_count(pg_temp.wb(k), format('select count(*) from public.workflow_actions where id = %L', pg_temp.wb('act')))::text, '1');
    -- I
    perform pg_temp.wb_expect('I ' || k || ' adds a workflow', pg_temp.wb_try(pg_temp.wb(k), v_ins_wf), 'err:42501');
    perform pg_temp.wb_expect('I ' || k || ' adds an action', pg_temp.wb_try(pg_temp.wb(k), v_ins_act), 'err:42501');
    perform pg_temp.wb_expect('I ' || k || ' saves a workflow', pg_temp.wb_try(pg_temp.wb(k), v_save), 'err:42501');
    -- U
    perform pg_temp.wb_expect('U ' || k || ' switches the workflow off', pg_temp.wb_try(pg_temp.wb(k), v_switch), 'rows:0');
    perform pg_temp.wb_expect('U ' || k || ' renames the workflow', pg_temp.wb_try(pg_temp.wb(k), v_rename), 'rows:0');
    perform pg_temp.wb_expect('U ' || k || ' points the webhook elsewhere', pg_temp.wb_try(pg_temp.wb(k), v_repoint), 'rows:0');
    -- D
    perform pg_temp.wb_expect('D ' || k || ' deletes the action', pg_temp.wb_try(pg_temp.wb(k), v_del_act), 'rows:0');
    perform pg_temp.wb_expect('D ' || k || ' deletes the workflow', pg_temp.wb_try(pg_temp.wb(k), v_del_wf), 'rows:0');
  end loop;

  foreach k in array array['mgr', 'cadmin', 'padmin'] loop
    perform pg_temp.wb_expect('I ' || k || ' adds a workflow', pg_temp.wb_try(pg_temp.wb(k), v_ins_wf), 'rows:1');
    perform pg_temp.wb_expect('I ' || k || ' adds an action', pg_temp.wb_try(pg_temp.wb(k), v_ins_act), 'rows:1');
    perform pg_temp.wb_expect('I ' || k || ' saves a workflow', pg_temp.wb_try(pg_temp.wb(k), v_save), 'rows:1');
  end loop;
  perform pg_temp.wb_expect('U mgr switches the workflow off', pg_temp.wb_try(pg_temp.wb('mgr'), v_switch), 'rows:1');
  perform pg_temp.wb_expect('U mgr points the webhook elsewhere', pg_temp.wb_try(pg_temp.wb('mgr'), v_repoint), 'rows:1');
  perform pg_temp.wb_expect('D mgr deletes the action', pg_temp.wb_try(pg_temp.wb('mgr'), v_del_act), 'rows:1');
  perform pg_temp.wb_expect('D mgr deletes the workflow', pg_temp.wb_try(pg_temp.wb('mgr'), v_del_wf), 'rows:1');

  -- nothing the refused writes tried is left
  perform pg_temp.wb_expect('U the webhook still goes where the manager set it',
    (select action_config->>'url' from public.workflow_actions where id = pg_temp.wb('act')),
    'https://hooks.wb.example.com/in');
end $$;

-- C
do $$
declare v_n int; v_bad text;
begin
  select count(*), string_agg(tablename || '.' || policyname, ', ') filter (where permissive <> 'RESTRICTIVE' or roles <> '{authenticated}')
    into v_n, v_bad
    from pg_policies
   where schemaname = 'public' and tablename in ('workflows', 'workflow_actions')
     and policyname in ('builders_only_insert', 'builders_only_update', 'builders_only_delete');
  insert into wb_res values ('C');
  if v_n is distinct from 6 or v_bad is not null then
    insert into wb_fail values (coalesce(format('[C %s builders_only_* policies; not restrictive or not for authenticated: %s]',
                                                v_n, coalesce(v_bad, '-')),
                                         '[workflow_builders_only_regression.sql: the C message had a NULL part]'));
  end if;
end $$;

do $$
declare r record; fails text := ''; v_n int;
begin
  select count(*) into v_n from wb_res;
  for r in select msg from wb_fail order by msg loop
    fails := fails || coalesce(r.msg || ' ', '[a failure message had a NULL part] ');
  end loop;
  if v_n is null or v_n < 45 then
    fails := fails || coalesce(format('[only %s probes ran] ', coalesce(v_n, 0)), '[workflow_builders_only_regression.sql: the probe count message had a NULL part]');
  end if;
  if fails is distinct from '' then
    raise exception 'workflow builders only regression FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'workflow builders only regression PASS (% probes: R, I, U, D, C)', v_n;
end $$;

rollback;

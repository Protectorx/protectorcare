-- Q70 (owner decision, 26 Dec 2026): workers always have the worker portal, even when the organisation has switched
-- Client Management off. The app's /worker route no longer needs that module (src/App.tsx); this suite pins the
-- server side: nothing the worker portal reads or writes is tied to Client Management by SEC6's module gate
-- (20261226060300: module_in_use / module_data_readable policies and write triggers), so no migration was needed.
-- Runs in CI against a database built from migrations; everything is rolled back.
--
-- Pins (an Enterprise organisation in Sydney with Client Management off and Payroll on; an employee with a login):
--   W0 the state is as described: for the employee, module_in_use says Client Management is off and Payroll is on
--   W1 the employee reads their own shift for today
--   W2 the employee checks in to it and checks out (client_attendance, as the worker portal writes it)
--   W3 the employee's payslip is listed (get_my_payslips)
--   W4 switching Client Management on or off changes nothing the employee can read (clients, shifts, notes, care
--      plans, attendance, employees): it opens no client data to workers and takes none from them; a participant the
--      employee does not support stays out of reach either way (their client record; notes and care plans are
--      readable by any member of the organisation today, which Client Management does not change)
--   W5 with Payroll off, no payslip is listed: payroll stays behind its own module (SEC7E)
--   W6 no table policy, trigger or function body ties data to Client Management or the worker portal (a module check
--      such as module_in_use / module_data_readable, or a tenant_modules read, naming either)

\set ON_ERROR_STOP on
begin;

create temp table wp_fail (msg text) on commit drop;
create temp table wp_res (probe text) on commit drop;
create temp table wp_ids (k text primary key, v uuid) on commit drop;
grant select on wp_ids to authenticated;

create function pg_temp.wp(k text) returns uuid language sql stable as $f$ select v from wp_ids where wp_ids.k = $1 $f$;

-- what `p_sql` returns (one value) when run as the employee, or 'error: ...'
create function pg_temp.wp_as(p_sql text) returns text
language plpgsql as $f$
declare v text;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', pg_temp.wp('u_emp'), 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  begin
    execute p_sql into v;
  exception when others then
    v := 'error: ' || sqlerrm;
  end;
  perform set_config('role', 'postgres', true);
  perform set_config('request.jwt.claims', '', true);
  return v;
end $f$;

create function pg_temp.wp_module(p_module text, p_on boolean) returns void language sql as $f$
  insert into public.tenant_modules (tenant_id, module_id, is_enabled) values (pg_temp.wp('t'), p_module, p_on)
  on conflict (tenant_id, module_id) do update set is_enabled = excluded.is_enabled;
$f$;

-- what the employee sees, as one line
create function pg_temp.wp_seen() returns text language sql as $f$
  select pg_temp.wp_as($q$select concat_ws(',',
    (select count(*) from public.clients), (select count(*) from public.client_shifts), (select count(*) from public.client_notes),
    (select count(*) from public.care_plans), (select count(*) from public.client_attendance), (select count(*) from public.employees))$q$);
$f$;

do $$
declare v_t uuid; v_tz text := 'Australia/Sydney'; v_now timestamptz := now();
begin
  insert into wp_ids values ('u_emp', gen_random_uuid());
  insert into public.tenants (name, slug, plan, timezone)
  values ('WP Sydney', 'wp-' || substr(md5(random()::text), 1, 8), 'enterprise', v_tz) returning id into v_t;
  insert into wp_ids values ('t', v_t);
  insert into auth.users (id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, aud, role)
  select u, 'wp-' || substr(md5(random()::text), 1, 10) || '@example.test', crypt('x', gen_salt('bf')), now(), '{}'::jsonb,
         '{}'::jsonb, 'authenticated', 'authenticated'
    from unnest(array[pg_temp.wp('u_emp')]) u;
  insert into public.profiles (id, tenant_id, full_name) values (pg_temp.wp('u_emp'), v_t, 'WP Worker')
  on conflict (id) do update set tenant_id = excluded.tenant_id;
  insert into public.user_roles (user_id, role) values (pg_temp.wp('u_emp'), 'employee') on conflict do nothing;
  insert into public.employees (tenant_id, full_name, is_active, hire_date, user_id)
  values (v_t, 'WP Worker', true, current_date - 400, pg_temp.wp('u_emp')) returning id into v_t;
  insert into wp_ids values ('e', v_t);
  insert into public.employees (tenant_id, full_name, is_active, hire_date) values (pg_temp.wp('t'), 'WP Other Worker', true, current_date - 400)
  returning id into v_t;
  insert into wp_ids values ('e2', v_t);
  insert into public.clients (tenant_id, name, segment, status) values (pg_temp.wp('t'), 'WP Client', 'ndis', 'active') returning id into v_t;
  insert into wp_ids values ('c', v_t);
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (pg_temp.wp('t'), pg_temp.wp('c'), pg_temp.wp('e'), ((v_now - interval '30 minutes') at time zone v_tz)::date,
          ((v_now - interval '30 minutes') at time zone v_tz)::time, ((v_now + interval '90 minutes') at time zone v_tz)::time, 'scheduled')
  returning id into v_t;
  insert into wp_ids values ('s', v_t);
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (pg_temp.wp('t'), pg_temp.wp('c'), pg_temp.wp('e2'), (v_now at time zone v_tz)::date + 1, '09:00', '11:00', 'scheduled');
  insert into public.client_notes (tenant_id, client_id, content) values (pg_temp.wp('t'), pg_temp.wp('c'), 'WP note');
  -- a participant the employee does not support, with a note, and a care plan for each participant: rows a worker must
  -- not be given whichever way Client Management is switched
  insert into public.clients (tenant_id, name, segment, status) values (pg_temp.wp('t'), 'WP Other Client', 'ndis', 'active') returning id into v_t;
  insert into wp_ids values ('c2', v_t);
  insert into public.client_notes (tenant_id, client_id, content) values (pg_temp.wp('t'), pg_temp.wp('c2'), 'WP other note');
  insert into public.care_plans (tenant_id, client_id, plan_type, status, plan_start_date, plan_end_date)
  values (pg_temp.wp('t'), pg_temp.wp('c'), 'ndis', 'active', current_date - 60, current_date + 300),
         (pg_temp.wp('t'), pg_temp.wp('c2'), 'ndis', 'active', current_date - 60, current_date + 300);
  set local session_replication_role = replica;   -- an approved pay run, as the pay-run steps leave it
  insert into wp_ids values ('run', gen_random_uuid());
  insert into public.payroll_runs (id, tenant_id, run_number, period_start, period_end, status, approved_at)
  values (pg_temp.wp('run'), pg_temp.wp('t'), 'WP-P', current_date - 14, current_date - 1, 'approved', now());
  insert into public.payroll_entries (tenant_id, payroll_run_id, employee_id) values (pg_temp.wp('t'), pg_temp.wp('run'), pg_temp.wp('e'));
  set local session_replication_role = origin;
  perform pg_temp.wp_module('client-management', false);
  perform pg_temp.wp_module('payroll', true);
  perform pg_temp.wp_module('worker-portal', true);
end $$;

do $$
declare v_s text; v_off text; v_on text; v_att uuid;
begin
  -- W0
  v_s := pg_temp.wp_as($q$select public.module_in_use(array['client-management'])::text || ',' || public.module_in_use(array['payroll'])::text$q$);
  insert into wp_res values ('W0');
  if v_s is distinct from 'false,true' then
    insert into wp_fail values (coalesce('[W0 client-management,payroll in use for the employee: ' || v_s || ', wanted false,true]', '[W0 message had a NULL part]'));
  end if;
  -- W1
  v_s := pg_temp.wp_as(format('select count(*)::text from public.client_shifts where id = %L', pg_temp.wp('s')));
  insert into wp_res values ('W1');
  if v_s is distinct from '1' then
    insert into wp_fail values (coalesce('[W1 the employee sees their shift ' || v_s || ' time(s)]', '[W1 message had a NULL part]'));
  end if;
  -- W2
  v_s := pg_temp.wp_as(format($q$with a as (insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in)
                                  values (%L, %L, %L, %L, now() - interval '20 minutes') returning id) select id::text from a$q$,
                              pg_temp.wp('t'), pg_temp.wp('c'), pg_temp.wp('e'), pg_temp.wp('s')));
  insert into wp_res values ('W2');
  if v_s is null or v_s like 'error:%' then
    insert into wp_fail values (coalesce('[W2 check-in refused: ' || v_s || ']', '[W2 the check-in returned no row]'));
  else
    v_att := v_s::uuid;
    v_s := pg_temp.wp_as(format($q$with a as (update public.client_attendance set check_out = now() where id = %L returning id) select count(*)::text from a$q$, v_att));
    if v_s is distinct from '1' then
      insert into wp_fail values (coalesce('[W2 check-out updated ' || v_s || ' row(s)]', '[W2 message had a NULL part]'));
    end if;
  end if;
  -- W3
  v_s := pg_temp.wp_as('select count(*)::text from public.get_my_payslips()');
  insert into wp_res values ('W3');
  if v_s is distinct from '1' then
    insert into wp_fail values (coalesce('[W3 the employee''s payslips listed: ' || v_s || ', wanted 1]', '[W3 message had a NULL part]'));
  end if;
  -- W4
  v_off := pg_temp.wp_seen();
  perform pg_temp.wp_module('client-management', true);
  v_on := pg_temp.wp_seen();
  perform pg_temp.wp_module('client-management', false);
  insert into wp_res values ('W4');
  -- and it is not everything: the participant the employee does not support stays out of reach (their notes and care
  -- plans are readable by any member of the organisation today, with or without Client Management: not this task's)
  v_s := pg_temp.wp_as(format('select count(*)::text from public.clients where id = %L', pg_temp.wp('c')));
  if v_off is distinct from v_on or v_off like 'error:%' or v_off is null or split_part(v_off, ',', 1) <> '1' or v_s is distinct from '1' then
    insert into wp_fail values (coalesce(format('[W4 the employee sees %s with Client Management off and %s with it on]', v_off, v_on), '[W4 message had a NULL part]'));
  end if;
  -- W5
  perform pg_temp.wp_module('payroll', false);
  v_s := pg_temp.wp_as('select count(*)::text from public.get_my_payslips()');
  perform pg_temp.wp_module('payroll', true);
  insert into wp_res values ('W5');
  if v_s is distinct from '0' then
    insert into wp_fail values (coalesce('[W5 with Payroll off the employee''s payslips listed: ' || v_s || ', wanted 0]', '[W5 message had a NULL part]'));
  end if;
end $$;

-- W6
do $$
declare v_bad text;
begin
  select string_agg(c.relname || '.' || p.polname, ', ' order by c.relname, p.polname) into v_bad
    from pg_policy p join pg_class c on c.oid = p.polrelid join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public'
     and (coalesce(pg_get_expr(p.polqual, p.polrelid), '') || ' ' || coalesce(pg_get_expr(p.polwithcheck, p.polrelid), ''))
         ~ '(client-management|worker-portal)';
  v_bad := concat_ws('; ', v_bad,
    (select string_agg(t.tgname || ' on ' || t.tgrelid::regclass::text, ', ')
       from pg_trigger t
      where not t.tgisinternal and pg_get_triggerdef(t.oid) ~ '(client-management|worker-portal)'),
    (select string_agg(p.oid::regprocedure::text, ', ')
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.prokind = 'f'
        and replace(pg_get_functiondef(p.oid), E'\r\n', E'\n')
            ~* '(module_(in_use|active_for_tenant|data_readable|readable_for_tenant)\s*\([^;]*''(client-management|worker-portal)''|tenant_modules[^;]*''(client-management|worker-portal)'')'));
  insert into wp_res values ('W6');
  if v_bad is distinct from '' then
    insert into wp_fail values (coalesce('[W6 a policy or trigger ties data to Client Management or the worker portal: ' || v_bad || ']', '[W6 message had a NULL part]'));
  end if;
end $$;

do $$
declare r record; fails text := ''; v_n int;
begin
  select count(*) into v_n from wp_res;
  for r in select msg from wp_fail order by msg loop
    fails := fails || coalesce(r.msg || ' ', '[a failure message had a NULL part] ');
  end loop;
  if v_n is null or v_n < 7 then
    fails := fails || coalesce(format('[only %s probes ran] ', coalesce(v_n, 0)),
                               '[worker_portal_without_client_management_regression.sql: the probe count message had a NULL part]');
  end if;
  if fails is distinct from '' then
    raise exception 'worker portal without client management regression FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'worker portal without client management regression PASS (% probes: W0-W6)', v_n;
end $$;

rollback;

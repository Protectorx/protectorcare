-- 20261223182200_report_care_sources: the report builder's care sources are readable by staff of the organisation
-- only, carry no sensitive columns, and a scheduled care report runs with the scheduling manager's own access and
-- goes only to staff. Runs in CI against a database built from migrations; everything is rolled back.
--
-- Pins:
--   V  each of the six views: the manager reads their organisation's rows; a worker, a viewer and another
--      organisation's manager read none of them (the worker though can read the same claims and incidents directly,
--      which is why the views carry their own gate); the service role (no signed-in user) reads none; anon cannot
--      select them at all
--   C  no view carries a contact detail, scheme number, bank, super or tax detail, salary, date of birth or incident
--      narrative; _care_report_columns is exactly each view's columns without tenant_id, and null for anything else
--   D  what the rows say: shift hours (overnight included), budgets' remaining and used %, both claim programmes,
--      deleted clients and workers left out
--   S  report_schedule_rows: only the service role may run it; it returns the saved columns, applies the saved
--      filters with typed, bound values, and the recipients who are still staff; it refuses a column or filter column
--      not on the allowlist, a business table, and a schedule whose manager is no longer staff of the organisation;
--      it leaves the request's claims as they were
--   T  a care report can be scheduled to staff of the organisation only; a business report's recipients are not
--      checked

begin;

create temp table rc_fail (msg text) on commit drop;
create temp table rc_res (probe text) on commit drop;
create temp table rc_ids (k text primary key, v uuid) on commit drop;
grant insert, select on rc_fail, rc_res, rc_ids to authenticated, service_role;

create function pg_temp.rc(k text) returns uuid language sql stable as $f$ select v from rc_ids where rc_ids.k = $1 $f$;

-- what `p_sql` returns (one value, as text) when run as `p_uid`, or 'err:<sqlstate>'
create function pg_temp.rc_val(p_uid uuid, p_sql text) returns text
language plpgsql as $f$
declare v text; v_state text;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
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

-- the same as the service role, with no signed-in user (as the scheduled job runs)
create function pg_temp.rc_service(p_sql text) returns text
language plpgsql as $f$
declare v text; v_state text;
begin
  perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
  perform set_config('role', 'service_role', true);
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

create function pg_temp.rc_json(p text) returns jsonb language sql immutable as $f$
  select case when p like 'err:%' or p = '<null>' then jsonb_build_object('error', p) else p::jsonb end $f$;

create function pg_temp.rc_expect(p_label text, p_got text, p_expected text) returns void
language plpgsql as $f$
begin
  insert into rc_res values (p_label);
  if p_got is distinct from p_expected then
    insert into rc_fail values (coalesce(format('[%s: got %s, expected %s]', p_label, p_got, p_expected),
                                         '[report_care_sources_regression.sql: a probe message had a NULL part]'));
  end if;
end $f$;

-- fixtures, written as the owner with triggers off
do $$
declare ta uuid := gen_random_uuid(); tb uuid := gen_random_uuid(); k text;
begin
  set local session_replication_role = replica;
  insert into rc_ids values ('ta', ta), ('tb', tb);
  insert into public.tenants (id, name, slug) values
    (ta, 'RC Care', 'rc-' || substr(md5(random()::text), 1, 10)),
    (tb, 'RB Care', 'rb-' || substr(md5(random()::text), 1, 10));
  foreach k in array array['mgr', 'admin2', 'w1', 'viewer', 'mgrb'] loop
    insert into rc_ids values (k, gen_random_uuid());
    insert into auth.users (id, aud, role, email, created_at, updated_at)
    values (pg_temp.rc(k), 'authenticated', 'authenticated', k || '-' || pg_temp.rc(k) || '@rc.test', now(), now());
    insert into public.profiles (id, tenant_id, full_name)
    values (pg_temp.rc(k), case when k = 'mgrb' then tb else ta end, k)
    on conflict (id) do update set tenant_id = excluded.tenant_id;
  end loop;
  insert into public.user_roles (user_id, role) values
    (pg_temp.rc('mgr'), 'manager'), (pg_temp.rc('admin2'), 'company_admin'), (pg_temp.rc('w1'), 'employee'),
    (pg_temp.rc('viewer'), 'viewer'), (pg_temp.rc('mgrb'), 'manager');

  insert into rc_ids values ('e1', gen_random_uuid()), ('e2', gen_random_uuid()), ('eb', gen_random_uuid()),
    ('c1', gen_random_uuid()), ('c2', gen_random_uuid()), ('cb', gen_random_uuid()),
    ('d_care', gen_random_uuid()), ('d_inv', gen_random_uuid()), ('sch', gen_random_uuid()), ('sch_inv', gen_random_uuid());
  insert into public.employees (id, tenant_id, full_name, user_id, is_active, salary, bank_account_name, deleted_at) values
    (pg_temp.rc('e1'), ta, 'Worker One', pg_temp.rc('w1'), true, 70000, 'W One', null),
    (pg_temp.rc('e2'), ta, 'Gone Worker', null, false, 1, null, now()),
    (pg_temp.rc('eb'), tb, 'Worker B', null, true, 1, null, null);
  insert into public.clients (id, tenant_id, name, segment, email, phone, city, date_of_birth, deleted_at) values
    (pg_temp.rc('c1'), ta, 'Alex Rivers', 'ndis', 'alex@rc.test', '0412 345 678', 'Parramatta', '1990-01-01', null),
    (pg_temp.rc('c2'), ta, 'Deleted Client', 'aged_care', null, null, null, null, now()),
    (pg_temp.rc('cb'), tb, 'Other Org Client', 'ndis', null, null, null, null, null);
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, service_type) values
    (ta, pg_temp.rc('c1'), pg_temp.rc('e1'), '2026-12-01', '09:00', '11:30', 'completed', 'Community access'),
    (ta, pg_temp.rc('c1'), pg_temp.rc('e1'), '2026-12-02', '22:00', '06:00', 'completed', 'Overnight support'),
    (ta, pg_temp.rc('c1'), pg_temp.rc('e1'), '2026-12-03', '09:00', '10:00', 'scheduled', 'Personal care'),
    (tb, pg_temp.rc('cb'), pg_temp.rc('eb'), '2026-12-01', '09:00', '10:00', 'completed', 'Other org shift');
  insert into public.ndis_claims (tenant_id, client_id, claim_reference, support_item_number, quantity, unit_price, total, status) values
    (ta, pg_temp.rc('c1'), 'RC-N1', '01_011_0107_1_1', 2, 70.23, 140.46, 'submitted'),
    (tb, pg_temp.rc('cb'), 'RB-N1', '01_011_0107_1_1', 1, 70.23, 70.23, 'submitted');
  insert into public.aged_care_claims (tenant_id, client_id, claim_reference, service_code, quantity, unit_price, total, status) values
    (ta, pg_temp.rc('c1'), 'RC-A1', 'SAH-PC', 1, 100, 100, 'draft');
  insert into public.incidents (tenant_id, client_id, employee_id, incident_type, severity, description, status, witnesses) values
    (ta, pg_temp.rc('c1'), pg_temp.rc('e1'), 'fall', 'medium', 'Slipped in the bathroom; bruised hip.', 'open', 'Neighbour'),
    (tb, pg_temp.rc('cb'), pg_temp.rc('eb'), 'fall', 'low', 'Other org incident.', 'open', null);
  insert into public.funding_buckets (tenant_id, client_id, segment, category_name, allocated_amount, spent_amount, committed_amount, is_active) values
    (ta, pg_temp.rc('c1'), 'ndis', 'Core supports', 1000, 250, 100, true),
    (tb, pg_temp.rc('cb'), 'ndis', 'Core supports', 500, 0, 0, true);

  insert into public.report_definitions (id, tenant_id, name, query_config, created_by) values
    (pg_temp.rc('d_care'), ta, 'Completed shifts', jsonb_build_object('table', 'report_shifts',
       'selectedCols', jsonb_build_array('client', 'hours', 'status'),
       'filters', jsonb_build_array(jsonb_build_object('column', 'status', 'operator', 'eq', 'value', 'completed'))), pg_temp.rc('mgr')),
    (pg_temp.rc('d_inv'), ta, 'Invoices', jsonb_build_object('table', 'invoices'), pg_temp.rc('mgr'));
  -- a care schedule written before the recipient rule, to a staff member and an outsider
  insert into public.report_schedules (id, tenant_id, report_definition_id, frequency, recipients, created_by) values
    (pg_temp.rc('sch'), ta, pg_temp.rc('d_care'), 'weekly',
     array['MGR-' || pg_temp.rc('mgr') || '@RC.TEST', 'outsider@elsewhere.test'], pg_temp.rc('mgr')),
    (pg_temp.rc('sch_inv'), ta, pg_temp.rc('d_inv'), 'weekly', array['outsider@elsewhere.test'], pg_temp.rc('mgr'));
  set local session_replication_role = origin;
end $$;

-- V: who reads the views
do $$
declare v text; ta uuid := pg_temp.rc('ta'); expected text;
begin
  foreach v in array array['report_clients', 'report_shifts', 'report_claims', 'report_incidents', 'report_budgets', 'report_workers'] loop
    expected := case v when 'report_clients' then '1' when 'report_shifts' then '3' when 'report_claims' then '2'
                       when 'report_incidents' then '1' when 'report_budgets' then '1' else '1' end;
    perform pg_temp.rc_expect('V1 manager reads ' || v, pg_temp.rc_val(pg_temp.rc('mgr'), format('select count(*) from public.%I', v)), expected);
    perform pg_temp.rc_expect('V2 company admin reads ' || v, pg_temp.rc_val(pg_temp.rc('admin2'), format('select count(*) from public.%I', v)), expected);
    perform pg_temp.rc_expect('V3 worker reads no ' || v, pg_temp.rc_val(pg_temp.rc('w1'), format('select count(*) from public.%I', v)), '0');
    perform pg_temp.rc_expect('V4 viewer reads no ' || v, pg_temp.rc_val(pg_temp.rc('viewer'), format('select count(*) from public.%I', v)), '0');
    perform pg_temp.rc_expect('V5 other organisation manager reads none of this organisation in ' || v,
      pg_temp.rc_val(pg_temp.rc('mgrb'), format('select count(*) from public.%I where tenant_id = %L', v, ta)), '0');
    perform pg_temp.rc_expect('V6 service role reads no ' || v, pg_temp.rc_service(format('select count(*) from public.%I', v)), '0');
    perform pg_temp.rc_expect('V7 anon cannot select ' || v, has_table_privilege('anon', 'public.' || v, 'select')::text, 'false');
  end loop;
  perform pg_temp.rc_expect('V8 other organisation manager reads its own shifts',
    pg_temp.rc_val(pg_temp.rc('mgrb'), 'select string_agg(service, ''|'') from public.report_shifts'), 'Other org shift');
  -- the contrast: the worker's own policies let it read the claims and incidents directly
  perform pg_temp.rc_expect('V9 the worker can read the claim table itself (why the views gate)',
    pg_temp.rc_val(pg_temp.rc('w1'), 'select (count(*) > 0)::text from public.ndis_claims'), 'true');
end $$;

-- C: no sensitive column
do $$
declare v_bad text; v_mismatch text;
begin
  select string_agg(table_name || '.' || column_name, ', ') into v_bad
    from information_schema.columns
   where table_schema = 'public'
     and table_name in ('report_clients', 'report_shifts', 'report_claims', 'report_incidents', 'report_budgets', 'report_workers')
     and column_name ~ '(email|phone|address|ndis_number|aged_care_number|bank|super|tfn|tax_file|salary|date_of_birth|description|narrative|witness|notifier|police|investigation|emergency|_enc$|_mask$)';
  perform pg_temp.rc_expect('C1 no sensitive column in any view', coalesce(v_bad, '-'), '-');
  select string_agg(v, ', ') into v_mismatch
    from unnest(array['report_clients', 'report_shifts', 'report_claims', 'report_incidents', 'report_budgets', 'report_workers']) v
   where public._care_report_columns(v) is distinct from
         (select array_agg(column_name::text order by ordinal_position) from information_schema.columns
           where table_schema = 'public' and table_name = v and column_name <> 'tenant_id');
  perform pg_temp.rc_expect('C2 the allowlist is each view''s columns', coalesce(v_mismatch, '-'), '-');
  perform pg_temp.rc_expect('C3 the allowlist names no other source',
    coalesce(public._care_report_columns('invoices')::text, '-') || ' ' || coalesce(public._care_report_columns('employees')::text, '-')
      || ' ' || coalesce(public._care_report_columns(null)::text, '-'), '- - -');
end $$;

-- D: what the rows say
do $$
declare m uuid := pg_temp.rc('mgr');
begin
  perform pg_temp.rc_expect('D1 shift hours, overnight included',
    pg_temp.rc_val(m, 'select string_agg(hours::text, '','' order by shift_date) from public.report_shifts'), '2.50,8.00,1.00');
  perform pg_temp.rc_expect('D2 shifts name the client and worker',
    pg_temp.rc_val(m, 'select string_agg(distinct client || ''/'' || worker, '','') from public.report_shifts'), 'Alex Rivers/Worker One');
  perform pg_temp.rc_expect('D3 budget remaining and used %',
    pg_temp.rc_val(m, 'select remaining || '' '' || used_pct || '' '' || category from public.report_budgets'), '650.00 25.0 Core supports');
  perform pg_temp.rc_expect('D4 both claim programmes',
    pg_temp.rc_val(m, 'select string_agg(programme || '':'' || claim_reference, '','' order by programme) from public.report_claims'), 'Aged care:RC-A1,NDIS:RC-N1');
  perform pg_temp.rc_expect('D5 deleted clients and workers are left out',
    pg_temp.rc_val(m, 'select (select string_agg(name, '','') from public.report_clients) || '' / '' || (select string_agg(name, '','') from public.report_workers)'),
    'Alex Rivers / Worker One');
  perform pg_temp.rc_expect('D6 client age, not birth date',
    pg_temp.rc_val(m, 'select (age between 30 and 40)::text from public.report_clients'), 'true');
end $$;

-- S: the scheduled runner
do $$
declare v_j text; v_before text;
begin
  perform pg_temp.rc_expect('S1 a signed-in manager cannot run it',
    pg_temp.rc_val(pg_temp.rc('mgr'), format('select public.report_schedule_rows(%L)::text', pg_temp.rc('sch'))), 'err:42501');
  perform pg_temp.rc_expect('S2 anon cannot run it',
    has_function_privilege('anon', 'public.report_schedule_rows(uuid, integer)', 'execute')::text, 'false');
  perform pg_temp.rc_expect('S2b authenticated cannot run it',
    has_function_privilege('authenticated', 'public.report_schedule_rows(uuid, integer)', 'execute')::text, 'false');

  v_j := pg_temp.rc_service(format('select public.report_schedule_rows(%L)::text', pg_temp.rc('sch')));
  perform pg_temp.rc_expect('S3 the saved columns and filter, as the manager',
    (select string_agg((x->>'client') || '|' || (x->>'hours') || '|' || (x->>'status'), ',' order by x->>'hours')
       from jsonb_array_elements(pg_temp.rc_json(v_j)->'rows') x), 'Alex Rivers|2.50|completed,Alex Rivers|8.00|completed');
  perform pg_temp.rc_expect('S4 only the saved columns',
    (select string_agg(k, ',' order by k) from jsonb_object_keys(pg_temp.rc_json(v_j)->'rows'->0) k), 'client,hours,status');
  perform pg_temp.rc_expect('S5 recipients still entitled: staff only',
    (pg_temp.rc_json(v_j)->'recipients')::text, format('["mgr-%s@rc.test"]', pg_temp.rc('mgr')));

  -- typed comparison: hours > 3 keeps the 8-hour shift only
  update public.report_definitions set query_config = jsonb_set(query_config, '{filters}',
    jsonb_build_array(jsonb_build_object('column', 'hours', 'operator', 'gt', 'value', '3'))) where id = pg_temp.rc('d_care');
  v_j := pg_temp.rc_service(format('select public.report_schedule_rows(%L)::text', pg_temp.rc('sch')));
  perform pg_temp.rc_expect('S6 a number filter compares numbers',
    (select string_agg(x->>'hours', ',') from jsonb_array_elements(pg_temp.rc_json(v_j)->'rows') x), '8.00');

  update public.report_definitions set query_config = jsonb_set(query_config, '{filters}',
    jsonb_build_array(jsonb_build_object('column', 'client', 'operator', 'ilike', 'value', $q$x'; drop table public.tenants; --$q$))) where id = pg_temp.rc('d_care');
  perform pg_temp.rc_expect('S7 a filter value is bound, not spliced',
    pg_temp.rc_service(format('select jsonb_array_length(public.report_schedule_rows(%L)->''rows'')::text', pg_temp.rc('sch'))), '0');

  update public.report_definitions set query_config = jsonb_set(query_config, '{filters}',
    jsonb_build_array(jsonb_build_object('column', 'tenant_id', 'operator', 'eq', 'value', pg_temp.rc('tb')))) where id = pg_temp.rc('d_care');
  perform pg_temp.rc_expect('S8 a filter column off the allowlist is refused',
    pg_temp.rc_service(format('select public.report_schedule_rows(%L)::text', pg_temp.rc('sch'))), 'err:22023');

  update public.report_definitions set query_config = jsonb_build_object('table', 'report_shifts',
    'selectedCols', jsonb_build_array('client', 'tenant_id')) where id = pg_temp.rc('d_care');
  perform pg_temp.rc_expect('S9 a column off the allowlist is refused',
    pg_temp.rc_service(format('select public.report_schedule_rows(%L)::text', pg_temp.rc('sch'))), 'err:22023');

  update public.report_definitions set query_config = jsonb_build_object('table', 'report_shifts',
    'filters', jsonb_build_array(jsonb_build_object('column', 'status', 'operator', 'between', 'value', 'x'))) where id = pg_temp.rc('d_care');
  perform pg_temp.rc_expect('S10 an unknown operator is refused',
    pg_temp.rc_service(format('select public.report_schedule_rows(%L)::text', pg_temp.rc('sch'))), 'err:22023');

  perform pg_temp.rc_expect('S11 a business table is refused',
    pg_temp.rc_service(format('select public.report_schedule_rows(%L)::text', pg_temp.rc('sch_inv'))), 'err:22023');

  update public.report_definitions set query_config = jsonb_build_object('table', 'report_workers') where id = pg_temp.rc('d_care');
  perform pg_temp.rc_expect('S12 no saved columns: every allowed column, never tenant_id',
    pg_temp.rc_service(format('select (select string_agg(k, '','' order by k) from jsonb_object_keys(public.report_schedule_rows(%L)->''rows''->0) k)', pg_temp.rc('sch'))),
    'department,employment_type,hire_date,is_active,is_registered_nurse,name,onboarding_status,position,schads_level,weekly_capacity_hours');

  v_before := current_setting('request.jwt.claims', true);
  perform set_config('request.jwt.claims', '{"role":"service_role","marker":"kept"}', true);
  perform public.report_schedule_rows(pg_temp.rc('sch'));
  perform pg_temp.rc_expect('S13 the request''s claims are put back', current_setting('request.jwt.claims', true), '{"role":"service_role","marker":"kept"}');
  perform set_config('request.jwt.claims', coalesce(v_before, ''), true);

  delete from public.user_roles where user_id = pg_temp.rc('mgr') and role = 'manager';
  perform pg_temp.rc_expect('S14 refused once the manager is no longer staff',
    pg_temp.rc_service(format('select public.report_schedule_rows(%L)::text', pg_temp.rc('sch'))), 'err:42501');
  insert into public.user_roles (user_id, role) values (pg_temp.rc('mgr'), 'manager');
  update public.profiles set tenant_id = pg_temp.rc('tb') where id = pg_temp.rc('mgr');
  perform pg_temp.rc_expect('S15 refused once the manager belongs to another organisation',
    pg_temp.rc_service(format('select public.report_schedule_rows(%L)::text', pg_temp.rc('sch'))), 'err:42501');
  update public.profiles set tenant_id = pg_temp.rc('ta') where id = pg_temp.rc('mgr');
end $$;

-- T: who a care report may be scheduled to
do $$
declare ta uuid := pg_temp.rc('ta'); q text := 'insert into public.report_schedules (tenant_id, report_definition_id, frequency, recipients) values (%L, %L, ''weekly'', %L) returning 1';
        v text;
begin
  v := pg_temp.rc_val(pg_temp.rc('mgr'), format(q, ta, pg_temp.rc('d_care'), array['outsider@elsewhere.test']));
  perform pg_temp.rc_expect('T1 a care report to an outsider is refused', v, 'err:42501');
  v := pg_temp.rc_val(pg_temp.rc('mgr'), format(q, ta, pg_temp.rc('d_care'), array['w1-' || pg_temp.rc('w1') || '@rc.test']));
  perform pg_temp.rc_expect('T2 a care report to a worker of the organisation is refused', v, 'err:42501');
  v := pg_temp.rc_val(pg_temp.rc('mgr'), format(q, ta, pg_temp.rc('d_care'), array['MGRB-' || pg_temp.rc('mgrb') || '@rc.test']));
  perform pg_temp.rc_expect('T3 a care report to another organisation''s manager is refused', v, 'err:42501');
  v := pg_temp.rc_val(pg_temp.rc('mgr'), format(q, ta, pg_temp.rc('d_care'), array['admin2-' || pg_temp.rc('admin2') || '@rc.test']));
  perform pg_temp.rc_expect('T4 a care report to staff of the organisation is scheduled', v, '1');
  v := pg_temp.rc_val(pg_temp.rc('mgr'), format(q, ta, pg_temp.rc('d_inv'), array['outsider@elsewhere.test']));
  perform pg_temp.rc_expect('T5 a business report''s recipients are not checked', v, '1');
  v := pg_temp.rc_val(pg_temp.rc('mgr'), format('update public.report_schedules set recipients = recipients || %L::text where id = %L returning 1',
                                                 'outsider@elsewhere.test', pg_temp.rc('sch')));
  perform pg_temp.rc_expect('T6 adding an outsider to a care schedule is refused', v, 'err:42501');
end $$;

do $$
declare r record; fails text := ''; v_n int;
begin
  select count(*) into v_n from rc_res;
  for r in select msg from rc_fail order by msg loop
    fails := fails || coalesce(r.msg || ' ', '[a failure message had a NULL part] ');
  end loop;
  if v_n is null or v_n < 70 then
    fails := fails || coalesce(format('[only %s probes ran] ', coalesce(v_n, 0)), '[report_care_sources_regression.sql: the probe count message had a NULL part]');
  end if;
  if fails is distinct from '' then
    raise exception 'report care sources regression FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'report care sources regression PASS (% probes: V, C, D, S, T)', v_n;
end $$;

rollback;

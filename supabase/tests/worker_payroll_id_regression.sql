-- Who can write a worker's payroll ID (employees.external_id), which the payroll export (PR #150) matches hours by.
-- The suite pins the protections already in place, so the worker profile's new Payroll ID field (P13) cannot become a
-- way for anyone but office staff to change it, and the audit trigger of 20261223233400_payroll_id_audit. Runs in CI
-- against a database built from migrations; everything is rolled back.
--
-- Personas: tenant A's company_admin, manager, worker (employee role, linked to their own employees row), viewer and
-- auditor; tenant B's company_admin; a manager with no organisation; anon.
--
-- Pins:
--   W   company_admin, manager and platform_admin set and change any worker's payroll ID in their organisation; a
--       worker cannot set their own (employees_worker_field_guard) though they can still edit their own phone, cannot
--       touch another worker's row and cannot create a worker row carrying an ID (worker_self_scope); a viewer (also
--       worker_self_scope: not staff, no employee row), an auditor (the auditor write block), another organisation's
--       admin, a manager with no organisation and anon change nothing
--   A   every set or change is in audit_logs as payroll_id_changed, with the old and new value and who made it; an
--       update that leaves the ID alone, and a refused attempt, log nothing
--   U   a payroll ID is unique within an organisation (idx_employees_tenant_external_id), the same ID may be used in
--       another organisation, and any number of workers may have none

\set ON_ERROR_STOP on
begin;

create temp table pi_ids (k text primary key, v uuid not null) on commit drop;
create temp table pi_fail (msg text not null) on commit drop;
create temp table pi_res (probe text not null) on commit drop;

create function pg_temp.id(p_k text) returns uuid language sql stable as $$ select v from pi_ids where k = p_k $$;

-- Runs one statement as a login (or anon), keeping its effects: 'rows:<n>' or 'err:<sqlstate>:<message>'.
create function pg_temp.pi(p_who text, p_sql text) returns text language plpgsql as $f$
declare n bigint; v text; v_state text; v_msg text;
begin
  if p_who = 'anon' then
    perform set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
    perform set_config('role', 'anon', true);
  else
    perform set_config('request.jwt.claims', json_build_object('sub', pg_temp.id(p_who), 'role', 'authenticated')::text, true);
    perform set_config('role', 'authenticated', true);
  end if;
  begin
    execute p_sql;
    get diagnostics n = row_count;
    v := 'rows:' || n;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
    v := 'err:' || v_state || ':' || v_msg;
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('request.jwt.claims', null, true);
  return coalesce(v, 'err:<null>');
end $f$;

create function pg_temp.expect(p_label text, p_got text, p_prefix text) returns void language plpgsql as $f$
begin
  insert into pi_res values (p_label);
  if p_got is null or left(p_got, length(p_prefix)) is distinct from p_prefix then
    insert into pi_fail values (coalesce('[' || p_label || ' expected ' || p_prefix || ', got ' || p_got || ']',
                                         '[worker_payroll_id_regression.sql:55 failure (message had a NULL part)]'));
  end if;
end $f$;

create function pg_temp.set_id(p_emp text, p_value text) returns text language sql as $f$
  select format('update public.employees set external_id = %L where id = %L', p_value, pg_temp.id(p_emp));
$f$;

create function pg_temp.id_of(p_emp text) returns text language sql stable as $f$
  select external_id from public.employees where id = pg_temp.id(p_emp);
$f$;

-- ---- fixtures, written as the owner with triggers off ------------------------------------------------------------
do $$
declare k text; ta uuid := gen_random_uuid(); tb uuid := gen_random_uuid();
begin
  set local session_replication_role = replica;
  insert into pi_ids values ('ta', ta), ('tb', tb);
  insert into public.tenants (id, name, slug) values
    (ta, 'PI Care', 'pi-a-' || substr(md5(random()::text), 1, 10)),
    (tb, 'PI Other', 'pi-b-' || substr(md5(random()::text), 1, 10));
  foreach k in array array['admin_a', 'mgr_a', 'worker_a', 'viewer_a', 'auditor_a', 'admin_b', 'loner', 'plat_a']
  loop
    insert into pi_ids values (k, gen_random_uuid());
    insert into auth.users (id, aud, role, email, created_at, updated_at)
    values (pg_temp.id(k), 'authenticated', 'authenticated', k || '-' || pg_temp.id(k) || '@pi.test', now(), now());
    insert into public.profiles (id, tenant_id, full_name) values (pg_temp.id(k), null, k)
    on conflict (id) do update set tenant_id = null;
  end loop;
  update public.profiles set tenant_id = ta
   where id in (pg_temp.id('admin_a'), pg_temp.id('mgr_a'), pg_temp.id('worker_a'), pg_temp.id('viewer_a'), pg_temp.id('auditor_a'), pg_temp.id('plat_a'));
  update public.profiles set tenant_id = tb where id = pg_temp.id('admin_b');
  insert into public.user_roles (user_id, role) values
    (pg_temp.id('admin_a'), 'company_admin'), (pg_temp.id('mgr_a'), 'manager'), (pg_temp.id('worker_a'), 'employee'),
    (pg_temp.id('viewer_a'), 'viewer'), (pg_temp.id('auditor_a'), 'auditor'), (pg_temp.id('admin_b'), 'company_admin'),
    (pg_temp.id('loner'), 'manager'), (pg_temp.id('plat_a'), 'platform_admin');
  insert into pi_ids values ('e_worker', gen_random_uuid()), ('e_other', gen_random_uuid()), ('e_third', gen_random_uuid()),
                            ('e_b', gen_random_uuid());
  insert into public.employees (id, tenant_id, full_name, user_id, is_active, external_id) values
    (pg_temp.id('e_worker'), ta, 'Wendy Worker', pg_temp.id('worker_a'), true, 'EMP-1'),
    (pg_temp.id('e_other'), ta, 'Olly Other', null, true, null),
    (pg_temp.id('e_third'), ta, 'Tina Third', null, true, null),
    (pg_temp.id('e_b'), tb, 'Bob B', null, true, null);
  set local session_replication_role = origin;
end $$;

-- ---- W: who writes it ---------------------------------------------------------------------------------------------
do $$
declare v text;
begin
  perform pg_temp.expect('W1 company_admin sets a worker''s payroll ID', pg_temp.pi('admin_a', pg_temp.set_id('e_other', 'KP-100')), 'rows:1');
  if pg_temp.id_of('e_other') is distinct from 'KP-100' then insert into pi_fail values ('[W1b the company_admin''s ID was not saved]'); end if;
  perform pg_temp.expect('W2 manager changes it', pg_temp.pi('mgr_a', pg_temp.set_id('e_other', 'KP-200')), 'rows:1');
  perform pg_temp.expect('W2b manager sets another worker''s', pg_temp.pi('mgr_a', pg_temp.set_id('e_third', 'KP-300')), 'rows:1');
  perform pg_temp.expect('W2d platform_admin of the organisation changes it', pg_temp.pi('plat_a', pg_temp.set_id('e_third', 'KP-301')), 'rows:1');
  if pg_temp.id_of('e_other') is distinct from 'KP-200' then insert into pi_fail values ('[W2c the manager''s change was not saved]'); end if;

  perform pg_temp.expect('W3 a worker cannot set their own payroll ID', pg_temp.pi('worker_a', pg_temp.set_id('e_worker', 'MINE-9')), 'err:P0001:workers can self-edit only contact details');
  perform pg_temp.expect('W3b but can still edit their own phone', pg_temp.pi('worker_a',
    format('update public.employees set phone = %L where id = %L', '0400 000 000', pg_temp.id('e_worker'))), 'rows:1');
  perform pg_temp.expect('W4 a worker cannot touch another worker''s row', pg_temp.pi('worker_a', pg_temp.set_id('e_other', 'HIJACK')), 'rows:0');
  -- Refused either way (no row matched, or an error): only "rows:1" would be wrong. W10b checks the value too.
  v := pg_temp.pi('viewer_a', pg_temp.set_id('e_other', 'VIEWER'));
  insert into pi_res values ('W5');
  if v is null or v like 'rows:1%' then insert into pi_fail values (coalesce('[W5 a viewer changed a payroll ID: ' || v || ']', '[worker_payroll_id_regression.sql:120 failure (message had a NULL part)]')); end if;
  perform pg_temp.expect('W11 a worker cannot create a worker row with an ID', pg_temp.pi('worker_a',
    format('insert into public.employees (tenant_id, full_name, external_id) values (%L, %L, %L)', pg_temp.id('ta'), 'Fake Worker', 'FAKE-1')), 'err:42501');
  perform pg_temp.expect('W12 nor can a viewer', pg_temp.pi('viewer_a',
    format('insert into public.employees (tenant_id, full_name, external_id) values (%L, %L, %L)', pg_temp.id('ta'), 'Fake Viewer', 'FAKE-2')), 'err:42501');
  perform pg_temp.expect('W6 an auditor is refused', pg_temp.pi('auditor_a', pg_temp.set_id('e_other', 'AUDITOR')), 'err:42501:auditor_read_only');
  perform pg_temp.expect('W7 another organisation''s admin changes nothing', pg_temp.pi('admin_b', pg_temp.set_id('e_other', 'OTHER-ORG')), 'rows:0');
  perform pg_temp.expect('W8 a manager with no organisation changes nothing', pg_temp.pi('loner', pg_temp.set_id('e_other', 'LONER')), 'rows:0');
  perform pg_temp.expect('W9 anon is refused', pg_temp.pi('anon', pg_temp.set_id('e_other', 'ANON')), 'err:42501');

  if pg_temp.id_of('e_worker') is distinct from 'EMP-1' then insert into pi_fail values ('[W10 the worker''s own payroll ID changed]'); end if;
  if pg_temp.id_of('e_other') is distinct from 'KP-200' then
    insert into pi_fail values (coalesce('[W10b a refused attempt changed Olly''s payroll ID to ' || pg_temp.id_of('e_other') || ']', '[worker_payroll_id_regression.sql:123 failure (message had a NULL part)]'));
  end if;
end $$;

-- ---- U: one per organisation --------------------------------------------------------------------------------------
do $$
begin
  perform pg_temp.expect('U1 a payroll ID already used in the organisation is refused', pg_temp.pi('admin_a', pg_temp.set_id('e_third', 'KP-200')), 'err:23505');
  perform pg_temp.expect('U2 the same ID in another organisation is fine', pg_temp.pi('admin_b', pg_temp.set_id('e_b', 'KP-200')), 'rows:1');
  perform pg_temp.expect('U3 any number of workers may have none', pg_temp.pi('admin_a',
    format('update public.employees set external_id = null where id in (%L, %L)', pg_temp.id('e_third'), pg_temp.id('e_other'))), 'rows:2');
end $$;

-- ---- A: the audit trail -------------------------------------------------------------------------------------------
do $$
declare n int;
begin
  -- Olly: set by the company_admin (KP-100), changed by the manager (KP-200), cleared by the company_admin (U3).
  select count(*) into n from public.audit_logs
   where entity_type = 'employee' and entity_id = pg_temp.id('e_other') and action = 'payroll_id_changed';
  if n <> 3 then insert into pi_fail values (coalesce('[A1 expected 3 payroll ID changes for Olly, found ' || n || ']', '[worker_payroll_id_regression.sql:152 failure (message had a NULL part)]')); end if;
  select count(*) into n from public.audit_logs
   where entity_id = pg_temp.id('e_other') and action = 'payroll_id_changed' and user_id = pg_temp.id('mgr_a')
     and old_data->>'external_id' = 'KP-100' and new_data->>'external_id' = 'KP-200' and tenant_id = pg_temp.id('ta');
  if n <> 1 then insert into pi_fail values ('[A2 the manager''s change is not logged with its old and new value]'); end if;
  select count(*) into n from public.audit_logs
   where entity_id = pg_temp.id('e_other') and action = 'payroll_id_changed' and user_id = pg_temp.id('admin_a')
     and old_data->>'external_id' = 'KP-200' and new_data ? 'external_id' and new_data->>'external_id' is null;
  if n <> 1 then insert into pi_fail values ('[A3 clearing the ID is not logged]'); end if;
  -- Saving Wendy's ID unchanged (as the profile's Save does with every field) logs nothing, nor do her phone change and
  -- every refused attempt.
  perform pg_temp.expect('A0 saving the same ID again', pg_temp.pi('admin_a', pg_temp.set_id('e_worker', 'EMP-1')), 'rows:1');
  select count(*) into n from public.audit_logs where entity_id = pg_temp.id('e_worker') and action = 'payroll_id_changed';
  if n <> 0 then insert into pi_fail values (coalesce('[A4 an update that left the ID alone was logged: ' || n || ']', '[worker_payroll_id_regression.sql:165 failure (message had a NULL part)]')); end if;
  select count(*) into n from public.audit_logs
   where action = 'payroll_id_changed' and new_data->>'external_id' in ('MINE-9', 'HIJACK', 'VIEWER', 'AUDITOR', 'OTHER-ORG', 'LONER', 'ANON', 'FAKE-1', 'FAKE-2');
  if n <> 0 then insert into pi_fail values (coalesce('[A5 a refused attempt was logged: ' || n || ']', '[worker_payroll_id_regression.sql:169 failure (message had a NULL part)]')); end if;
  -- An insert carrying an ID is logged too (the data migration import's path).
  insert into public.employees (tenant_id, full_name, external_id) values (pg_temp.id('ta'), 'Ian Imported', 'IMP-1');
  select count(*) into n from public.audit_logs where action = 'payroll_id_changed' and new_data->>'external_id' = 'IMP-1' and old_data is null;
  if n <> 1 then insert into pi_fail values ('[A6 an imported worker''s ID is not logged]'); end if;
  insert into pi_res values ('A1'), ('A2'), ('A3'), ('A4'), ('A5'), ('A6');
end $$;

do $$
declare fails text := ''; r record; n int;
begin
  for r in select msg from pi_fail loop
    fails := fails || coalesce(r.msg || ' ', '[worker_payroll_id_regression.sql:140 failure (message had a NULL part)]');
  end loop;
  select count(*) into n from pi_res;
  if n < 24 then
    fails := fails || coalesce('[only ' || n || ' probes ran]', '[worker_payroll_id_regression.sql:144 failure (message had a NULL part)]');
  end if;
  if fails is distinct from '' then
    raise exception 'worker payroll ID regression FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'worker payroll ID regression PASS (% probes)', n;
end $$;

rollback;

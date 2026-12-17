-- 20261218100000_auditor_assignment_reads_honour_portal_and_expiry: the policies that admit an auditor by assignment
-- (worker qualifications, their certificate files, a submitted result) admit them only while the assignment is
-- active and unexpired and the organisation has the Auditor Portal on (both its modules). Runs in CI against a
-- database built from migrations; everything is rolled back.
--
-- The auditors are tenant-less, as auditor_begin_session leaves one whose organisation switched the portal off, so
-- only the assignment policies can admit them. Organisation T has the portal on, U has Auditor Portal on but
-- Compliance Docs off, W has neither.
--
-- Pins (rows visible to each auditor; a result they submit):
--   L  an active assignment to T, no expiry, and one expiring tomorrow: read T's qualifications and files, submit
--   E  an assignment to T whose expires_at has passed: nothing, and cannot submit
--   R  a revoked assignment, and one whose result is already submitted: nothing, as before
--   M  an active assignment to U (one module off) and to W (portal off): nothing there, and cannot submit
--   O  the live auditor of T reads nothing of U or W
--   S  T's manager still reads T's qualifications and files
--   C  the four assignment policies use _auditor_assignment_live and look up auditor_assignments no other way

begin;

create temp table aa_fail (msg text) on commit drop;
create temp table aa_res (probe text) on commit drop;
create temp table aa_ids (k text primary key, v uuid) on commit drop;
grant insert, select on aa_fail, aa_res, aa_ids to authenticated;

create function pg_temp.aa(k text) returns uuid language sql stable as $f$ select v from aa_ids where aa_ids.k = $1 $f$;

-- rows `p_sql` (a count) returns when run as `p_uid`, or -1 if it errors
create function pg_temp.aa_count(p_uid uuid, p_sql text) returns bigint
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
create function pg_temp.aa_try(p_uid uuid, p_sql text) returns text
language plpgsql as $f$
declare n bigint; v text; v_state text; v_msg text; v_detail text;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  begin
    execute p_sql;
    get diagnostics n = row_count;
    raise exception using errcode = 'P0001', message = 'aa_undo', detail = n::text;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_detail = pg_exception_detail;
    if v_state = 'P0001' and v_msg = 'aa_undo' then v := 'rows:' || v_detail; else v := 'err:' || v_state; end if;
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('request.jwt.claims', null, true);
  return coalesce(v, 'err:<null>');
end $f$;

-- fixtures, written as the owner with triggers off
do $$
declare
  k text; tn text; t uuid; e uuid; i int;
begin
  set local session_replication_role = replica;
  foreach tn in array array['T', 'U', 'W'] loop
    insert into aa_ids values (tn, gen_random_uuid());
    insert into public.tenants (id, name, slug)
    values (pg_temp.aa(tn), 'AA ' || tn, 'aa-' || lower(tn) || '-' || substr(md5(random()::text), 1, 10));
  end loop;
  insert into public.tenant_modules (tenant_id, module_id, is_enabled) values
    (pg_temp.aa('T'), 'auditor-portal', true), (pg_temp.aa('T'), 'compliance-docs', true),
    (pg_temp.aa('U'), 'auditor-portal', true), (pg_temp.aa('U'), 'compliance-docs', false),
    (pg_temp.aa('W'), 'auditor-portal', false), (pg_temp.aa('W'), 'compliance-docs', false);

  -- two workers in each organisation, each with one qualification and its certificate file
  foreach tn in array array['T', 'U', 'W'] loop
    t := pg_temp.aa(tn);
    for i in 1..2 loop
      e := gen_random_uuid();
      insert into public.employees (id, tenant_id, full_name) values (e, t, tn || ' worker ' || i);
      insert into public.employee_qualifications (id, tenant_id, employee_id, qualification_type, expiry_date, created_at, updated_at)
      values (gen_random_uuid(), t, e, 'first_aid', current_date + 365, now(), now());
      insert into storage.objects (bucket_id, name) values ('qualification-documents', t || '/' || e || '/aa-cert.pdf');
    end loop;
  end loop;

  foreach k in array array['mgr', 'live', 'future', 'expired', 'revoked', 'submitted', 'half', 'off'] loop
    insert into aa_ids values (k, gen_random_uuid());
    insert into auth.users (id, aud, role, email, created_at, updated_at)
    values (pg_temp.aa(k), 'authenticated', 'authenticated', k || '-' || pg_temp.aa(k) || '@aa.test', now(), now());
    insert into public.profiles (id, tenant_id, full_name) values (pg_temp.aa(k), null, k)
    on conflict (id) do update set tenant_id = null;
    insert into public.user_roles (user_id, role)
    values (pg_temp.aa(k), case k when 'mgr' then 'manager'::public.app_role else 'auditor'::public.app_role end);
  end loop;
  update public.profiles set tenant_id = pg_temp.aa('T') where id = pg_temp.aa('mgr');

  insert into public.auditor_assignments (auditor_user_id, tenant_id, assigned_by, status, expires_at) values
    (pg_temp.aa('live'), pg_temp.aa('T'), pg_temp.aa('mgr'), 'active', null),
    (pg_temp.aa('future'), pg_temp.aa('T'), pg_temp.aa('mgr'), 'active', now() + interval '1 day'),
    (pg_temp.aa('expired'), pg_temp.aa('T'), pg_temp.aa('mgr'), 'active', now() - interval '1 day'),
    (pg_temp.aa('revoked'), pg_temp.aa('T'), pg_temp.aa('mgr'), 'revoked', null),
    (pg_temp.aa('submitted'), pg_temp.aa('T'), pg_temp.aa('mgr'), 'result_submitted', null),
    (pg_temp.aa('half'), pg_temp.aa('U'), pg_temp.aa('mgr'), 'active', null),
    (pg_temp.aa('off'), pg_temp.aa('W'), pg_temp.aa('mgr'), 'active', null);
  set local session_replication_role = origin;
end $$;

-- reads: (pin, login, organisation, what, rows it must see)
do $$
declare
  r record; n bigint;
begin
  for r in
    select * from (values
      ('L', 'live', 'T', 'quals', 2), ('L', 'live', 'T', 'files', 2),
      ('L', 'future', 'T', 'quals', 2), ('L', 'future', 'T', 'files', 2),
      ('E', 'expired', 'T', 'quals', 0), ('E', 'expired', 'T', 'files', 0),
      ('R', 'revoked', 'T', 'quals', 0), ('R', 'revoked', 'T', 'files', 0),
      ('R', 'submitted', 'T', 'quals', 0), ('R', 'submitted', 'T', 'files', 0),
      ('M', 'half', 'U', 'quals', 0), ('M', 'half', 'U', 'files', 0),
      ('M', 'off', 'W', 'quals', 0), ('M', 'off', 'W', 'files', 0),
      ('O', 'live', 'U', 'quals', 0), ('O', 'live', 'U', 'files', 0),
      ('O', 'live', 'W', 'quals', 0), ('O', 'live', 'W', 'files', 0),
      ('S', 'mgr', 'T', 'quals', 2), ('S', 'mgr', 'T', 'files', 2)
    ) as p(pin, who, org, what, expected)
  loop
    n := pg_temp.aa_count(pg_temp.aa(r.who), case r.what
      when 'quals' then format('select count(*) from public.employee_qualifications where tenant_id = %L', pg_temp.aa(r.org))
      else format('select count(*) from storage.objects where bucket_id = %L and name like %L',
                  'qualification-documents', pg_temp.aa(r.org) || '/%') end);
    insert into aa_res values (r.pin || ' ' || r.who || ' ' || r.org || ' ' || r.what);
    if n is distinct from r.expected then
      insert into aa_fail values (coalesce(format('[%s %s sees %s of %s''s %s, expected %s]', r.pin, r.who, n, r.org, r.what, r.expected),
                                           '[auditor_assignment_live_regression.sql: a probe message had a NULL part]'));
    end if;
  end loop;
end $$;

-- a result submitted for the auditor's organisation
do $$
declare r record; v text;
begin
  for r in
    select * from (values
      ('L', 'live', 'T', 'rows:1'), ('L', 'future', 'T', 'rows:1'),
      ('E', 'expired', 'T', 'err:42501'), ('R', 'revoked', 'T', 'err:42501'),
      ('M', 'half', 'U', 'err:42501'), ('M', 'off', 'W', 'err:42501')
    ) as p(pin, who, org, expected)
  loop
    v := pg_temp.aa_try(pg_temp.aa(r.who), format(
      'insert into public.audit_results (tenant_id, auditor_user_id, result, notes) values (%L, %L, %L, %L)',
      pg_temp.aa(r.org), pg_temp.aa(r.who), 'pass', repeat('Observed practice matches the documented procedures. ', 3)));
    insert into aa_res values ('result ' || r.pin || ' ' || r.who);
    if v is distinct from r.expected then
      insert into aa_fail values (coalesce(format('[%s %s submits a result for %s: %s, expected %s]', r.pin, r.who, r.org, v, r.expected),
                                           '[auditor_assignment_live_regression.sql: a result message had a NULL part]'));
    end if;
  end loop;
end $$;

-- C
do $$
declare v_using int; v_bare text;
begin
  select count(*) into v_using from pg_policies
   where (schemaname, tablename, policyname) in (
           ('public', 'employees', 'Auditors can view assigned tenant employees'),
           ('public', 'employee_qualifications', 'Auditors can view qualifications in assigned tenants'),
           ('public', 'audit_results', 'auditors_insert_results'),
           ('storage', 'objects', 'qualification_docs_read'))
     and strpos(coalesce(qual, '') || coalesce(with_check, ''), '_auditor_assignment_live(') > 0
     and strpos(coalesce(qual, '') || coalesce(with_check, ''), 'auditor_assignments') = 0;
  insert into aa_res values ('C');
  if v_using is distinct from 4 then
    insert into aa_fail values (coalesce(format('[C %s of the 4 assignment policies use _auditor_assignment_live alone]', v_using),
                                         '[auditor_assignment_live_regression.sql: the C message had a NULL part]'));
  end if;
end $$;

do $$
declare r record; fails text := ''; v_n int;
begin
  select count(*) into v_n from aa_res;
  for r in select msg from aa_fail order by msg loop
    fails := fails || coalesce(r.msg || ' ', '[a failure message had a NULL part] ');
  end loop;
  if v_n is null or v_n < 27 then
    fails := fails || coalesce(format('[only %s probes ran] ', coalesce(v_n, 0)), '[auditor_assignment_live_regression.sql: the probe count message had a NULL part]');
  end if;
  if fails is distinct from '' then
    raise exception 'auditor assignment live regression FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'auditor assignment live regression PASS (% probes: L, E, R, M, O, S, C)', v_n;
end $$;

rollback;

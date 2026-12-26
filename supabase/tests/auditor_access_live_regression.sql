-- 20261218100000_auditor_access_honours_portal_and_expiry: an auditor gets in only while their assignment is live -
-- the right status, not expired, and the organisation's Auditor Portal on (both its modules) - on every path: the
-- policies that admit an auditor by assignment (worker qualifications, their certificate files, the notes thread, a
-- submitted result), get_qualification_document_path, and the portal's own gate (_auditor_live_assignment,
-- auditor_begin_session, the portal RPCs). Runs in CI against a database built from migrations; all rolled back.
--
-- The auditors are tenant-less, as auditor_begin_session leaves one that is not live, so only the assignment paths can
-- admit them. Organisations: T and V have the portal on; U has Auditor Portal on and Compliance Docs off; X has
-- Compliance Docs on and Auditor Portal off; W has neither.
--
-- Pins:
--   L  an active assignment to T, no expiry, and one expiring tomorrow: read T's qualifications and files, submit
--   E  an assignment to T whose expires_at has passed: nothing, and cannot submit
--   R  a revoked assignment, and one whose result is already submitted: nothing on these paths, as before
--   M  active assignments to U, X and W (a module or the portal off): nothing there, and cannot submit
--   O  the live auditor of T reads nothing of U, V or W
--   S  T's manager still reads T's qualifications and files
--   N  the notes thread: the live and result-submitted auditors read their own; the portal-off, revoked and expired
--      auditors read none
--   G  the portal gate: the live, expiring-tomorrow and result-submitted auditors' sessions start and their portal RPCs
--      answer; the expired auditor's portal RPCs return nothing or refuse, and their session is reported expired,
--      with the organisation stamp cleared
--   P  get_qualification_document_path: the live auditor gets T's path; the portal-off and expired auditors do not;
--      an unknown id is refused as not authorised, not reported missing
--   C  the four assignment policies use _auditor_active_tenant_ids and look up auditor_assignments no other way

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

-- the error message `p_sql` raises when run as `p_uid`, or 'ok'
create function pg_temp.aa_msg(p_uid uuid, p_sql text) returns text
language plpgsql as $f$
declare v text := 'ok';
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  begin
    execute p_sql;
  exception when others then
    v := sqlerrm;
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('request.jwt.claims', null, true);
  return coalesce(v, '<null>');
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

create function pg_temp.aa_expect(p_label text, p_got text, p_expected text) returns void
language plpgsql as $f$
begin
  insert into aa_res values (p_label);
  if p_got is distinct from p_expected then
    insert into aa_fail values (coalesce(format('[%s: got %s, expected %s]', p_label, p_got, p_expected),
                                         '[auditor_access_live_regression.sql: a probe message had a NULL part]'));
  end if;
end $f$;

-- fixtures, written as the owner with triggers off
do $$
declare
  k text; tn text; t uuid; e uuid; q uuid; i int; a record;
begin
  set local session_replication_role = replica;
  foreach tn in array array['T', 'U', 'V', 'W', 'X'] loop
    insert into aa_ids values (tn, gen_random_uuid());
    insert into public.tenants (id, name, slug)
    values (pg_temp.aa(tn), 'AA ' || tn, 'aa-' || lower(tn) || '-' || substr(md5(random()::text), 1, 10));
  end loop;
  insert into public.tenant_modules (tenant_id, module_id, is_enabled) values
    (pg_temp.aa('T'), 'auditor-portal', true), (pg_temp.aa('T'), 'compliance-docs', true),
    (pg_temp.aa('U'), 'auditor-portal', true), (pg_temp.aa('U'), 'compliance-docs', false),
    (pg_temp.aa('V'), 'auditor-portal', true), (pg_temp.aa('V'), 'compliance-docs', true),
    (pg_temp.aa('W'), 'auditor-portal', false), (pg_temp.aa('W'), 'compliance-docs', false),
    (pg_temp.aa('X'), 'auditor-portal', false), (pg_temp.aa('X'), 'compliance-docs', true);

  -- two workers in each organisation, each with one qualification and its certificate file
  foreach tn in array array['T', 'U', 'V', 'W', 'X'] loop
    t := pg_temp.aa(tn);
    for i in 1..2 loop
      e := gen_random_uuid(); q := gen_random_uuid();
      if i = 1 then insert into aa_ids values (tn || '_e', e), (tn || '_q', q); end if;
      insert into public.employees (id, tenant_id, full_name) values (e, t, tn || ' worker ' || i);
      insert into public.employee_qualifications (id, tenant_id, employee_id, qualification_type, expiry_date, document_url, created_at, updated_at)
      values (q, t, e, 'first_aid', current_date + 365, t || '/' || e || '/aa-cert.pdf', now(), now());
      insert into storage.objects (bucket_id, name) values ('qualification-documents', t || '/' || e || '/aa-cert.pdf');
    end loop;
  end loop;

  foreach k in array array['mgr', 'live', 'future', 'expired', 'revoked', 'submitted', 'half', 'cdonly', 'off'] loop
    insert into aa_ids values (k, gen_random_uuid());
    insert into auth.users (id, aud, role, email, created_at, updated_at)
    values (pg_temp.aa(k), 'authenticated', 'authenticated', k || '-' || pg_temp.aa(k) || '@aa.test', now(), now());
    insert into public.profiles (id, tenant_id, full_name) values (pg_temp.aa(k), null, k)
    on conflict (id) do update set tenant_id = null;
    insert into public.user_roles (user_id, role)
    values (pg_temp.aa(k), case k when 'mgr' then 'manager'::public.app_role else 'auditor'::public.app_role end);
  end loop;
  update public.profiles set tenant_id = pg_temp.aa('T') where id = pg_temp.aa('mgr');
  -- (a role belongs to its organisation since MPW1: the manager role, given while the login was in none, is T's)
  update public.user_role_grants set tenant_id = pg_temp.aa('T') where user_id = pg_temp.aa('mgr') and role = 'manager';

  for a in select * from (values
      ('live', 'T', 'active', null::timestamptz), ('future', 'T', 'active', now() + interval '1 day'),
      ('expired', 'T', 'active', now() - interval '1 day'), ('revoked', 'T', 'revoked', null),
      ('submitted', 'T', 'result_submitted', null), ('half', 'U', 'active', null), ('cdonly', 'X', 'active', null),
      ('off', 'W', 'active', null)) as x(who, org, status, expires)
  loop
    insert into aa_ids values ('a_' || a.who, gen_random_uuid());
    insert into public.auditor_assignments (id, auditor_user_id, tenant_id, assigned_by, status, expires_at)
    values (pg_temp.aa('a_' || a.who), pg_temp.aa(a.who), pg_temp.aa(a.org), pg_temp.aa('mgr'), a.status, a.expires);
    insert into public.audit_notes (assignment_id, tenant_id, section_key, auditor_note, created_by, provider_response)
    values (pg_temp.aa('a_' || a.who), pg_temp.aa(a.org), 'general', 'Note by ' || a.who, pg_temp.aa(a.who), 'Our response');
  end loop;
  set local session_replication_role = origin;
end $$;

-- reads: (pin, login, organisation, what, rows it must see)
do $$
declare r record; n bigint;
begin
  for r in
    select * from (values
      ('L', 'live', 'T', 'quals', 2), ('L', 'live', 'T', 'files', 2),
      ('L', 'future', 'T', 'quals', 2), ('L', 'future', 'T', 'files', 2),
      ('E', 'expired', 'T', 'quals', 0), ('E', 'expired', 'T', 'files', 0),
      ('R', 'revoked', 'T', 'quals', 0), ('R', 'revoked', 'T', 'files', 0),
      ('R', 'submitted', 'T', 'quals', 0), ('R', 'submitted', 'T', 'files', 0),
      ('M', 'half', 'U', 'quals', 0), ('M', 'half', 'U', 'files', 0),
      ('M', 'cdonly', 'X', 'quals', 0), ('M', 'cdonly', 'X', 'files', 0),
      ('M', 'off', 'W', 'quals', 0), ('M', 'off', 'W', 'files', 0),
      ('O', 'live', 'U', 'quals', 0), ('O', 'live', 'U', 'files', 0),
      ('O', 'live', 'V', 'quals', 0), ('O', 'live', 'V', 'files', 0),
      ('O', 'live', 'W', 'quals', 0), ('O', 'live', 'W', 'files', 0),
      ('S', 'mgr', 'T', 'quals', 2), ('S', 'mgr', 'T', 'files', 2)
    ) as p(pin, who, org, what, expected)
  loop
    n := pg_temp.aa_count(pg_temp.aa(r.who), case r.what
      when 'quals' then format('select count(*) from public.employee_qualifications where tenant_id = %L', pg_temp.aa(r.org))
      else format('select count(*) from storage.objects where bucket_id = %L and name like %L',
                  'qualification-documents', pg_temp.aa(r.org) || '/%') end);
    perform pg_temp.aa_expect(format('%s %s sees %s''s %s', r.pin, r.who, r.org, r.what), n::text, r.expected::text);
  end loop;
end $$;

-- a result submitted for the auditor's organisation
do $$
declare r record;
begin
  for r in
    select * from (values
      ('L', 'live', 'T', 'rows:1'), ('L', 'future', 'T', 'rows:1'),
      ('E', 'expired', 'T', 'err:42501'), ('R', 'revoked', 'T', 'err:42501'),
      ('M', 'half', 'U', 'err:42501'), ('M', 'off', 'W', 'err:42501')
    ) as p(pin, who, org, expected)
  loop
    perform pg_temp.aa_expect(format('%s %s submits a result for %s', r.pin, r.who, r.org),
      pg_temp.aa_try(pg_temp.aa(r.who), format(
        'insert into public.audit_results (tenant_id, auditor_user_id, result, notes) values (%L, %L, %L, %L)',
        pg_temp.aa(r.org), pg_temp.aa(r.who), 'pass', repeat('Observed practice matches the documented procedures. ', 3))),
      r.expected);
  end loop;
end $$;

-- N: the notes thread (each auditor has one note on their own assignment)
do $$
declare r record;
begin
  for r in select * from (values ('live', 1), ('submitted', 1), ('off', 0), ('revoked', 0), ('expired', 0)) as p(who, expected) loop
    perform pg_temp.aa_expect(format('N %s reads the notes of their assignment', r.who),
      pg_temp.aa_count(pg_temp.aa(r.who), format('select count(*) from public.audit_notes where assignment_id = %L',
                                                 pg_temp.aa('a_' || r.who)))::text, r.expected::text);
  end loop;
end $$;

-- P: get_qualification_document_path
do $$
begin
  perform pg_temp.aa_expect('P live gets the path of T''s certificate',
    pg_temp.aa_count(pg_temp.aa('live'), format('select count(*) from public.get_qualification_document_path(%L)', pg_temp.aa('T_q')))::text, '1');
  perform pg_temp.aa_expect('P off gets the path of W''s certificate',
    pg_temp.aa_msg(pg_temp.aa('off'), format('select * from public.get_qualification_document_path(%L)', pg_temp.aa('W_q'))),
    'Not authorised to view this document');
  perform pg_temp.aa_expect('P expired gets the path of T''s certificate',
    pg_temp.aa_msg(pg_temp.aa('expired'), format('select * from public.get_qualification_document_path(%L)', pg_temp.aa('T_q'))),
    'Not authorised to view this document');
  perform pg_temp.aa_expect('P live asks about an unknown qualification',
    pg_temp.aa_msg(pg_temp.aa('live'), format('select * from public.get_qualification_document_path(%L)', gen_random_uuid())),
    'Not authorised to view this document');
end $$;

-- G: the portal gate (last: auditor_begin_session writes the caller's profile)
do $$
begin
  perform pg_temp.aa_expect('G the live auditor lists a T worker''s qualifications',
    pg_temp.aa_count(pg_temp.aa('live'), format('select count(*) from public.list_employee_qualifications_for_auditor(%L)', pg_temp.aa('T_e')))::text, '1');
  perform pg_temp.aa_expect('G the expired auditor lists a T worker''s qualifications',
    pg_temp.aa_count(pg_temp.aa('expired'), format('select count(*) from public.list_employee_qualifications_for_auditor(%L)', pg_temp.aa('T_e')))::text, '0');
  perform pg_temp.aa_expect('G the auditor whose assignment expires tomorrow lists a T worker''s qualifications',
    pg_temp.aa_count(pg_temp.aa('future'), format('select count(*) from public.list_employee_qualifications_for_auditor(%L)', pg_temp.aa('T_e')))::text, '1');
  perform pg_temp.aa_expect('G the expired auditor is told there is no live assignment',
    pg_temp.aa_msg(pg_temp.aa('expired'), 'select count(*) from public.auditor_screening_audit()'), 'no live audit assignment');
  perform pg_temp.aa_expect('G the session of the auditor whose assignment expires tomorrow starts',
    pg_temp.aa_count(pg_temp.aa('future'), 'select count(*) from public.auditor_begin_session() where not expired and module_enabled')::text, '1');
  perform pg_temp.aa_expect('G the submitted auditor''s session starts',
    pg_temp.aa_count(pg_temp.aa('submitted'), 'select count(*) from public.auditor_begin_session() where not expired and module_enabled')::text, '1');
  perform pg_temp.aa_expect('G the live auditor''s session starts in T with the portal on',
    pg_temp.aa_count(pg_temp.aa('live'), 'select count(*) from public.auditor_begin_session() where not expired and module_enabled')::text, '1');
  perform pg_temp.aa_expect('G the live auditor is stamped into T',
    (select count(*) from public.profiles where id = pg_temp.aa('live') and tenant_id = pg_temp.aa('T'))::text, '1');
  -- an expired auditor still stamped into T from an earlier session
  update public.profiles set tenant_id = pg_temp.aa('T') where id = pg_temp.aa('expired');
  perform pg_temp.aa_expect('G the expired auditor''s session reports it expired',
    pg_temp.aa_count(pg_temp.aa('expired'), 'select count(*) from public.auditor_begin_session() where expired')::text, '1');
  perform pg_temp.aa_expect('G the expired auditor''s organisation stamp is cleared',
    (select count(*) from public.profiles where id = pg_temp.aa('expired') and tenant_id is null)::text, '1');
end $$;

-- C
do $$
declare v_using int;
begin
  select count(*) into v_using from pg_policies
   where (schemaname, tablename, policyname) in (
           ('public', 'employees', 'Auditors can view assigned tenant employees'),
           ('public', 'employee_qualifications', 'Auditors can view qualifications in assigned tenants'),
           ('public', 'audit_results', 'auditors_insert_results'),
           ('storage', 'objects', 'qualification_docs_read'))
     and strpos(coalesce(qual, '') || coalesce(with_check, ''), '_auditor_active_tenant_ids()') > 0
     and strpos(coalesce(qual, '') || coalesce(with_check, ''), 'auditor_assignments') = 0;
  perform pg_temp.aa_expect('C the four assignment policies use _auditor_active_tenant_ids alone', v_using::text, '4');
end $$;

do $$
declare r record; fails text := ''; v_n int;
begin
  select count(*) into v_n from aa_res;
  for r in select msg from aa_fail order by msg loop
    fails := fails || coalesce(r.msg || ' ', '[a failure message had a NULL part] ');
  end loop;
  if v_n is null or v_n < 50 then
    fails := fails || coalesce(format('[only %s probes ran] ', coalesce(v_n, 0)), '[auditor_access_live_regression.sql: the probe count message had a NULL part]');
  end if;
  if fails is distinct from '' then
    raise exception 'auditor access live regression FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'auditor access live regression PASS (% probes: L, E, R, M, O, S, N, P, G, C)', v_n;
end $$;

rollback;

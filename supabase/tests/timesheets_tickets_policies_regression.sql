-- Timesheets and tickets policies (20261225093800_timesheets_tickets_policies, board task SEC19).
-- Runs in CI against a database built from migrations; everything is rolled back.
--
-- Personas: staff of organisation A (a manager, a company admin, a platform admin); outsiders: a worker of A (employee
-- row), a viewer of A, a partner of A, a dedicated auditor login, a tenant-less signup, organisation B's manager,
-- company admin and worker, and anon. Every refusal is pinned to its code: 42501 (row level security or a missing
-- privilege; the auditor write block raises it too), or no row reached where a policy filters rows out.
-- Pins:
--   P1  timesheets read: each staff member of A sees exactly A's entries; no outsider sees any of A's (B's manager
--       sees only B's)
--   P2  timesheets add: A's staff add an open entry of A, with A's employee, project and task, as themselves; refused
--       (42501): an entry marked invoiced, one in B, one naming B's project, task or employee, one written as someone
--       else, and any entry by an outsider; hours must be 0 to 24 (NaN, below 0 and over 24 refused by the check,
--       23514; 0 and 24 accepted); an upsert onto an existing entry, A's or B's, does not change it
--   P3  timesheets change: no one changes an entry, A's or B's: not its invoiced mark (cleared or set), not its hours,
--       not even A's staff (42501: no client may update the table)
--   P4  timesheets delete: A's staff delete an open entry of A; an invoiced entry of A and any entry of B stay (no row
--       reached); no outsider deletes any of A's entries, with a WHERE or without one (which only the DELETE policies
--       judge)
--   P5  tickets: A's staff read exactly A's tickets; no outsider sees any of A's; no one adds, changes or deletes a
--       ticket, A's staff included (42501: no client write privilege)
--   P6  the policies themselves: timesheets has exactly the permissive select / insert / delete policies for
--       authenticated, no permissive UPDATE or ALL; tickets exactly one permissive select; the restrictive Tenant
--       isolation and auditor_no_* policies are still there
--   P7  with SEC18: an entry A's manager added through row level security is invoiced by
--       public.invoice_timesheet_entries, and can then neither be deleted nor have its mark cleared

\set ON_ERROR_STOP on
begin;

-- runs one statement as a login (null: anon) and undoes it; returns 'rows:<n>' or 'err:<sqlstate>'
create function pg_temp.try(p_uid uuid, p_sql text) returns text language plpgsql as $$
declare n bigint; st text;
begin
  begin
    perform set_config('request.jwt.claims',
      case when p_uid is null then json_build_object('role', 'anon')::text
           else json_build_object('sub', p_uid, 'role', 'authenticated')::text end, true);
    perform set_config('role', case when p_uid is null then 'anon' else 'authenticated' end, true);
    execute p_sql;
    get diagnostics n = row_count;
    raise exception 'undo' using errcode = 'P0U01';
  exception
    when sqlstate 'P0U01' then return 'rows:' || n;
    when others then get stacked diagnostics st = returned_sqlstate; return 'err:' || st;
  end;
end $$;

-- the same, but keeps what the statement did
create function pg_temp.keep(p_uid uuid, p_sql text) returns text language plpgsql as $$
declare n bigint; st text;
begin
  begin
    perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
    perform set_config('role', 'authenticated', true);
    execute p_sql;
    get diagnostics n = row_count;
    reset role;
    perform set_config('request.jwt.claims', '', true);
    return 'rows:' || n;
  exception when others then
    get stacked diagnostics st = returned_sqlstate;
    return 'err:' || st;
  end;
end $$;

-- how many rows a select returns as a login (null: anon), or -1 if it is refused
create function pg_temp.cnt(p_uid uuid, p_sql text) returns bigint language plpgsql as $$
declare n bigint;
begin
  begin
    perform set_config('request.jwt.claims',
      case when p_uid is null then json_build_object('role', 'anon')::text
           else json_build_object('sub', p_uid, 'role', 'authenticated')::text end, true);
    perform set_config('role', case when p_uid is null then 'anon' else 'authenticated' end, true);
    execute 'select count(*) from (' || p_sql || ') q' into n;
    raise exception 'undo' using errcode = 'P0U01';
  exception
    when sqlstate 'P0U01' then return n;
    when insufficient_privilege then return -1;
    when others then return -2;
  end;
end $$;

do $$
declare
  v_a uuid; v_b uuid;
  u_mgr uuid := gen_random_uuid(); u_cadm uuid := gen_random_uuid(); u_padm uuid := gen_random_uuid();
  u_wrk uuid := gen_random_uuid(); u_view uuid := gen_random_uuid(); u_aud uuid := gen_random_uuid();
  u_mgr_b uuid := gen_random_uuid(); u_part uuid := gen_random_uuid(); u_sign uuid := gen_random_uuid();
  u_cadm_b uuid := gen_random_uuid(); u_wrk_b uuid := gen_random_uuid();
  e_a uuid; e_b uuid; p_a uuid; p_b uuid; k_a uuid; k_b uuid;
  t_open uuid; t_inv uuid; t_b uuid; t_new uuid; tk_a uuid; tk_b uuid;
  v_who text; v_uid uuid; res text; n bigint; v_txt text; v_sql text; v_expected text; v_n bigint;
  fails text := '';
begin
  -- ---- fixtures ----------------------------------------------------------------------------------------------
  insert into public.tenants (name, slug) values ('TTP A', 'ttpa-' || substr(md5(random()::text), 1, 8)) returning id into v_a;
  insert into public.tenants (name, slug) values ('TTP B', 'ttpb-' || substr(md5(random()::text), 1, 8)) returning id into v_b;
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 'ttp-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'
    from unnest(array[u_mgr, u_cadm, u_padm, u_wrk, u_view, u_aud, u_mgr_b, u_part, u_sign, u_cadm_b, u_wrk_b]) u;
  insert into public.profiles (id, tenant_id, full_name)
  values (u_mgr, v_a, 'TTP Manager'), (u_cadm, v_a, 'TTP Company Admin'), (u_padm, v_a, 'TTP Platform Admin'),
         (u_wrk, v_a, 'TTP Worker'), (u_view, v_a, 'TTP Viewer'), (u_aud, v_a, 'TTP Auditor'), (u_mgr_b, v_b, 'TTP B Manager'),
         (u_part, v_a, 'TTP Partner'), (u_sign, null, 'TTP Signup'), (u_cadm_b, v_b, 'TTP B Company Admin'), (u_wrk_b, v_b, 'TTP B Worker')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role)
  values (u_mgr, 'manager'), (u_cadm, 'company_admin'), (u_padm, 'platform_admin'), (u_wrk, 'employee'),
         (u_view, 'viewer'), (u_aud, 'auditor'), (u_mgr_b, 'manager'), (u_part, 'partner'), (u_cadm_b, 'company_admin'),
         (u_wrk_b, 'employee')
    on conflict do nothing;
  insert into public.employees (tenant_id, full_name, user_id) values (v_a, 'TTP Worker', u_wrk) returning id into e_a;
  insert into public.employees (tenant_id, full_name, user_id) values (v_b, 'TTP B Worker', u_wrk_b) returning id into e_b;
  insert into public.projects (tenant_id, name) values (v_a, 'TTP Alpha') returning id into p_a;
  insert into public.projects (tenant_id, name) values (v_b, 'TTP Beta') returning id into p_b;
  insert into public.tasks (tenant_id, title, project_id) values (v_a, 'TTP Task A', p_a) returning id into k_a;
  insert into public.tasks (tenant_id, title, project_id) values (v_b, 'TTP Task B', p_b) returning id into k_b;
  insert into public.timesheets (tenant_id, employee_id, project_id, hours, is_billable, invoiced, created_by)
  values (v_a, e_a, p_a, 2, true, false, u_mgr) returning id into t_open;
  insert into public.timesheets (tenant_id, employee_id, project_id, hours, is_billable, invoiced, created_by)
  values (v_a, e_a, p_a, 3, true, true, u_mgr) returning id into t_inv;
  insert into public.timesheets (tenant_id, employee_id, project_id, hours, is_billable, invoiced, created_by)
  values (v_b, e_b, p_b, 4, true, false, u_mgr_b) returning id into t_b;
  insert into public.tickets (tenant_id, subject) values (v_a, 'TTP ticket A') returning id into tk_a;
  insert into public.tickets (tenant_id, subject) values (v_b, 'TTP ticket B') returning id into tk_b;

  create temp table outsiders (w text, u uuid) on commit drop;
  insert into outsiders values ('worker', u_wrk), ('viewer', u_view), ('partner', u_part), ('auditor', u_aud), ('signup', u_sign),
    ('manager_b', u_mgr_b), ('company_admin_b', u_cadm_b), ('worker_b', u_wrk_b), ('anon', null);

  -- ---- P1 timesheets read --------------------------------------------------------------------------------
  for v_who, v_uid in select * from (values ('manager', u_mgr), ('company_admin', u_cadm), ('platform_admin', u_padm)) v(w, u) loop
    n := pg_temp.cnt(v_uid, format('select 1 from public.timesheets where tenant_id in (%L, %L)', v_a, v_b));
    if n is distinct from 2 then
      fails := fails || coalesce('[P1 ' || v_who || ' sees ' || n || ' entries, expected A''s 2] ', '[timesheets_tickets_policies_regression:P1a failure (message had a NULL part)]');
    end if;
  end loop;
  -- an outsider sees none of A's entries (anon: no privilege at all, -1)
  for v_who, v_uid in select * from pg_temp.outsiders loop
    n := pg_temp.cnt(v_uid, format('select 1 from public.timesheets where tenant_id = %L', v_a));
    v_n := case when v_uid is null then -1 else 0 end;  -- set first: no CASE inside an IF condition
    if n is distinct from v_n then
      fails := fails || coalesce('[P1 ' || v_who || ' got ' || n || ' for A''s entries] ', '[timesheets_tickets_policies_regression:P1b failure (message had a NULL part)]');
    end if;
  end loop;
  n := pg_temp.cnt(u_mgr_b, format('select 1 from public.timesheets where tenant_id in (%L, %L)', v_a, v_b));
  if n is distinct from 1 then
    fails := fails || coalesce('[P1 B''s manager sees ' || n || ' entries, expected B''s 1] ', '[timesheets_tickets_policies_regression:P1c failure (message had a NULL part)]');
  end if;

  -- ---- P2 timesheets add ---------------------------------------------------------------------------------
  for v_who, v_uid in select * from (values ('manager', u_mgr), ('company_admin', u_cadm), ('platform_admin', u_padm)) v(w, u) loop
    res := pg_temp.try(v_uid, format(
      'insert into public.timesheets (tenant_id, employee_id, project_id, task_id, hours, is_billable, created_by) values (%L, %L, %L, %L, 1.5, true, %L)',
      v_a, e_a, p_a, k_a, v_uid));
    if res is distinct from 'rows:1' then
      fails := fails || coalesce('[P2 ' || v_who || ' could not add an entry: ' || res || '] ', '[timesheets_tickets_policies_regression:P2a failure (message had a NULL part)]');
    end if;
  end loop;
  for v_txt, v_sql, v_expected in select * from (values
      ('invoiced', format('insert into public.timesheets (tenant_id, hours, is_billable, invoiced, created_by) values (%L, 1, true, true, %L)', v_a, u_mgr), 'err:42501'),
      ('tenant_b', format('insert into public.timesheets (tenant_id, hours, created_by) values (%L, 1, %L)', v_b, u_mgr), 'err:42501'),
      ('project_b', format('insert into public.timesheets (tenant_id, project_id, hours, created_by) values (%L, %L, 1, %L)', v_a, p_b, u_mgr), 'err:42501'),
      ('task_b', format('insert into public.timesheets (tenant_id, task_id, hours, created_by) values (%L, %L, 1, %L)', v_a, k_b, u_mgr), 'err:42501'),
      ('employee_b', format('insert into public.timesheets (tenant_id, employee_id, hours, created_by) values (%L, %L, 1, %L)', v_a, e_b, u_mgr), 'err:42501'),
      ('as_someone_else', format('insert into public.timesheets (tenant_id, hours, created_by) values (%L, 1, %L)', v_a, u_cadm), 'err:42501'),
      ('hours_nan', format('insert into public.timesheets (tenant_id, hours, created_by) values (%L, %L::numeric, %L)', v_a, 'NaN', u_mgr), 'err:23514'),
      ('hours_negative', format('insert into public.timesheets (tenant_id, hours, created_by) values (%L, -0.5, %L)', v_a, u_mgr), 'err:23514'),
      ('hours_over_24', format('insert into public.timesheets (tenant_id, hours, created_by) values (%L, 24.01, %L)', v_a, u_mgr), 'err:23514'),
      ('hours_0', format('insert into public.timesheets (tenant_id, hours, created_by) values (%L, 0, %L)', v_a, u_mgr), 'rows:1'),
      ('hours_24', format('insert into public.timesheets (tenant_id, hours, created_by) values (%L, 24, %L)', v_a, u_mgr), 'rows:1'),
      ('upsert_own', format('insert into public.timesheets (id, tenant_id, hours, created_by) values (%L, %L, 9, %L) on conflict (id) do update set hours = 9', t_open, v_a, u_mgr), 'err:42501'),
      ('upsert_b', format('insert into public.timesheets (id, tenant_id, hours, created_by) values (%L, %L, 9, %L) on conflict (id) do update set hours = 9', t_b, v_a, u_mgr), 'err:42501')) v(k, s, e)
  loop
    res := pg_temp.try(u_mgr, v_sql);
    if res is distinct from v_expected then
      fails := fails || coalesce('[P2 the manager''s ' || v_txt || ' entry: ' || res || ', expected ' || v_expected || '] ', '[timesheets_tickets_policies_regression:P2b failure (message had a NULL part)]');
    end if;
  end loop;
  for v_who, v_uid in select * from pg_temp.outsiders loop
    res := pg_temp.try(v_uid, format('insert into public.timesheets (tenant_id, hours, created_by) values (%L, 1, %L)', v_a, v_uid));
    if res is distinct from 'err:42501' then
      fails := fails || coalesce('[P2 ' || v_who || ' adding an entry to A: ' || res || ', expected err:42501] ', '[timesheets_tickets_policies_regression:P2c failure (message had a NULL part)]');
    end if;
  end loop;

  -- ---- P3 timesheets change ------------------------------------------------------------------------------
  for v_who, v_uid in select * from (values ('manager', u_mgr), ('company_admin', u_cadm), ('platform_admin', u_padm)) v(w, u)
                      union all select * from pg_temp.outsiders loop
    for v_txt, v_sql in select * from (values
        ('clear_mark', format('update public.timesheets set invoiced = false where id = %L', t_inv)),
        ('set_mark', format('update public.timesheets set invoiced = true where id = %L', t_open)),
        ('hours', format('update public.timesheets set hours = 9 where id in (%L, %L)', t_open, t_inv)),
        ('b_entry', format('update public.timesheets set hours = 9 where id = %L', t_b))) v(k, s)
    loop
      res := pg_temp.try(v_uid, v_sql);
      if res is distinct from 'err:42501' then
        fails := fails || coalesce('[P3 ' || v_who || ' changing an entry (' || v_txt || '): ' || res || ', expected err:42501] ', '[timesheets_tickets_policies_regression:P3 failure (message had a NULL part)]');
      end if;
    end loop;
  end loop;

  -- ---- P4 timesheets delete ------------------------------------------------------------------------------
  for v_who, v_uid in select * from (values ('manager', u_mgr), ('company_admin', u_cadm), ('platform_admin', u_padm)) v(w, u) loop
    res := pg_temp.try(v_uid, format('delete from public.timesheets where id = %L', t_open));
    if res is distinct from 'rows:1' then
      fails := fails || coalesce('[P4 ' || v_who || ' could not delete an open entry: ' || res || '] ', '[timesheets_tickets_policies_regression:P4a failure (message had a NULL part)]');
    end if;
    res := pg_temp.try(v_uid, format('delete from public.timesheets where id in (%L, %L)', t_inv, t_b));
    if res is distinct from 'rows:0' then
      fails := fails || coalesce('[P4 ' || v_who || ' deleting an invoiced entry or B''s: ' || res || ', expected rows:0] ', '[timesheets_tickets_policies_regression:P4b failure (message had a NULL part)]');
    end if;
  end loop;
  -- an outsider reaches none of A's entries (the auditor's delete is refused by the auditor write block; anon has no
  -- privilege)
  for v_who, v_uid in select * from pg_temp.outsiders loop
    res := pg_temp.try(v_uid, format('delete from public.timesheets where id in (%L, %L)', t_open, t_inv));
    v_expected := case when v_uid is null or v_who = 'auditor' then 'err:42501' else 'rows:0' end;
    if res is distinct from v_expected then
      fails := fails || coalesce('[P4 ' || v_who || ' deleting A''s entries: ' || res || '] ', '[timesheets_tickets_policies_regression:P4c failure (message had a NULL part)]');
    end if;
    -- a DELETE with no WHERE reads no column, so PostgreSQL applies only the DELETE policies, not the SELECT ones:
    -- this is what shows the delete policy itself refuses an outsider. B's staff reach exactly B's one open entry.
    if v_who in ('manager_b', 'company_admin_b') then v_expected := 'rows:1'; end if;
    res := pg_temp.try(v_uid, 'delete from public.timesheets');
    if res is distinct from v_expected then
      fails := fails || coalesce('[P4 ' || v_who || ' deleting with no WHERE: ' || res || ', expected ' || v_expected || '] ', '[timesheets_tickets_policies_regression:P4d failure (message had a NULL part)]');
    end if;
  end loop;

  -- ---- P5 tickets ----------------------------------------------------------------------------------------
  for v_who, v_uid in select * from (values ('manager', u_mgr), ('company_admin', u_cadm), ('platform_admin', u_padm)) v(w, u) loop
    n := pg_temp.cnt(v_uid, format('select 1 from public.tickets where tenant_id in (%L, %L)', v_a, v_b));
    if n is distinct from 1 then
      fails := fails || coalesce('[P5 ' || v_who || ' sees ' || n || ' tickets, expected A''s 1] ', '[timesheets_tickets_policies_regression:P5a failure (message had a NULL part)]');
    end if;
  end loop;
  for v_who, v_uid in select * from pg_temp.outsiders loop
    n := pg_temp.cnt(v_uid, format('select 1 from public.tickets where tenant_id = %L', v_a));
    v_n := case when v_uid is null then -1 else 0 end;  -- set first: no CASE inside an IF condition
    if n is distinct from v_n then
      fails := fails || coalesce('[P5 ' || v_who || ' got ' || n || ' for A''s tickets] ', '[timesheets_tickets_policies_regression:P5b failure (message had a NULL part)]');
    end if;
  end loop;
  for v_who, v_uid in select * from (values ('manager', u_mgr), ('company_admin', u_cadm), ('platform_admin', u_padm)) v(w, u)
                      union all select * from pg_temp.outsiders loop
    for v_txt, v_sql in select * from (values
        ('add', format('insert into public.tickets (tenant_id, subject, created_by) values (%L, %L, %L)', v_a, 'x', v_uid)),
        ('change', format('update public.tickets set subject = %L where id = %L', 'y', tk_a)),
        ('delete', format('delete from public.tickets where id = %L', tk_a))) v(k, s)
    loop
      res := pg_temp.try(v_uid, v_sql);
      if res is distinct from 'err:42501' then
        fails := fails || coalesce('[P5 ' || v_who || ' trying to ' || v_txt || ' a ticket: ' || res || ', expected err:42501] ', '[timesheets_tickets_policies_regression:P5c failure (message had a NULL part)]');
      end if;
    end loop;
  end loop;

  -- ---- P6 the policies themselves ------------------------------------------------------------------------
  select string_agg(policyname || ':' || cmd, ' ' order by policyname) into v_txt
    from pg_policies where schemaname = 'public' and tablename = 'timesheets' and permissive = 'PERMISSIVE';
  if v_txt is distinct from 'timesheets_staff_delete:DELETE timesheets_staff_insert:INSERT timesheets_staff_select:SELECT' then
    fails := fails || coalesce('[P6 timesheets permissive policies: ' || coalesce(v_txt, '(none)') || '] ', '[timesheets_tickets_policies_regression:P6a failure (message had a NULL part)]');
  end if;
  if exists (select 1 from pg_policies where schemaname = 'public' and tablename in ('timesheets', 'tickets') and permissive = 'PERMISSIVE'
               and roles is distinct from '{authenticated}'::name[]) then
    fails := fails || coalesce('[P6 a permissive policy is not for authenticated only] ', '[timesheets_tickets_policies_regression:P6b failure (message had a NULL part)]');
  end if;
  select string_agg(policyname || ':' || cmd, ' ' order by policyname) into v_txt
    from pg_policies where schemaname = 'public' and tablename = 'tickets' and permissive = 'PERMISSIVE';
  if v_txt is distinct from 'tickets_staff_select:SELECT' then
    fails := fails || coalesce('[P6 tickets permissive policies: ' || coalesce(v_txt, '(none)') || '] ', '[timesheets_tickets_policies_regression:P6c failure (message had a NULL part)]');
  end if;
  select string_agg(tablename || '.' || policyname, ' ' order by tablename, policyname) into v_txt
    from pg_policies where schemaname = 'public' and tablename in ('timesheets', 'tickets') and permissive = 'RESTRICTIVE'
     and policyname in ('Tenant isolation', 'auditor_no_delete', 'auditor_no_insert', 'auditor_no_update');
  if v_txt is distinct from 'tickets.Tenant isolation tickets.auditor_no_delete tickets.auditor_no_insert tickets.auditor_no_update timesheets.Tenant isolation timesheets.auditor_no_delete timesheets.auditor_no_insert timesheets.auditor_no_update' then
    fails := fails || coalesce('[P6 the restrictive policies changed: ' || coalesce(v_txt, '(none)') || '] ', '[timesheets_tickets_policies_regression:P6d failure (message had a NULL part)]');
  end if;

  -- ---- P7 with SEC18's invoicing ---------------------------------------------------------------------------
  res := pg_temp.keep(u_mgr, format(
    'insert into public.timesheets (id, tenant_id, project_id, hours, is_billable, created_by) values (%L, %L, %L, 1.25, true, %L)',
    '00000000-0000-4000-8000-00000000c19a', v_a, p_a, u_mgr));
  t_new := '00000000-0000-4000-8000-00000000c19a';
  if res is distinct from 'rows:1' then
    fails := fails || coalesce('[P7a the manager could not add the entry: ' || res || '] ', '[timesheets_tickets_policies_regression:P7a failure (message had a NULL part)]');
  else
    res := pg_temp.keep(u_mgr, format('select public.invoice_timesheet_entries(array[%L]::uuid[], 80)', t_new));
    if coalesce(res, '') is distinct from 'rows:1' or (select invoiced from public.timesheets where id = t_new) is distinct from true then
      fails := fails || coalesce('[P7b the entry was not invoiced: ' || res || '] ', '[timesheets_tickets_policies_regression:P7b failure (message had a NULL part)]');
    end if;
    res := pg_temp.try(u_mgr, format('delete from public.timesheets where id = %L', t_new));
    if res is distinct from 'rows:0' then
      fails := fails || coalesce('[P7c the invoiced entry was deleted: ' || res || '] ', '[timesheets_tickets_policies_regression:P7c failure (message had a NULL part)]');
    end if;
    res := pg_temp.try(u_mgr, format('update public.timesheets set invoiced = false where id = %L', t_new));
    if res is distinct from 'err:42501' then
      fails := fails || coalesce('[P7d the mark was cleared: ' || res || '] ', '[timesheets_tickets_policies_regression:P7d failure (message had a NULL part)]');
    end if;
  end if;

  if fails is distinct from '' then
    raise exception 'timesheets_tickets_policies_regression FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'timesheets_tickets_policies_regression PASS';
end $$;

rollback;

-- Q72: a participant's client notes and care plans are read only by whoever may read that participant
-- (20261226191900_participant_notes_care_plans_scope). Runs in CI against a database built from migrations; everything
-- is rolled back.
--
-- One organisation with participants P1 and P2 (a note and a care plan each), and another organisation with P3.
-- Pins:
--   S1 a manager, a company_admin and a viewer (an office reader) read every note and care plan of their organisation,
--      and none of the other's
--   S2 a worker rostered on P1 reads P1's only; a worker assigned to P2 reads P2's only; a worker with neither reads
--      none; a viewer who also has an employee record (not an office reader, as for clients) reads none; P2's support
--      coordinator reads P2's only
--   S3 the client portal login of P1 reads P1's care plan (its own policy) and no note
--   S4 the same rule as the participant's record: for every one of those logins, the participants whose notes, and
--      whose care plans, it reads are exactly the participants (clients) it reads, the portal login aside
--   S5 the rule is in one place: clients_select, client_notes_select and care_plans_select each read
--      (select _reads_every_client()) or _is_client_coordinator(<client>) or is_my_client(<client>), and
--      _can_read_client is the same three; the old tenant-wide care plan policy is gone
--   S6 writes are as before: client_notes' insert, update and delete policies, and care plans' three write policies,
--      check only the organisation; a manager still updates a care plan
--   S7 a rostered worker adds a note for their participant and reads it back (insert ... returning, as the offline
--      sync does) and edits it; a worker with no care relationship edits none of that participant's notes

\set ON_ERROR_STOP on
begin;

create temp table sc_fail (msg text) on commit drop;
create temp table sc_res (probe text) on commit drop;
create temp table sc_ids (k text primary key, v uuid) on commit drop;
grant select on sc_ids to authenticated;

create function pg_temp.sc(k text) returns uuid language sql stable as $f$ select v from sc_ids where sc_ids.k = $1 $f$;

-- the labels (P1, P2, P3) of what `p_table` shows the login `p_user`, or 'error: ...'
create function pg_temp.sc_seen(p_user text, p_table text) returns text
language plpgsql as $f$
declare v text; col text := case when p_table = 'clients' then 'id' else 'client_id' end;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', pg_temp.sc('u_' || p_user), 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  begin
    execute format($q$select coalesce(string_agg(distinct k.k, ',' order by k.k), '-')
                        from public.%I x join sc_ids k on k.v = x.%I and k.k in ('P1', 'P2', 'P3')$q$, p_table, col) into v;
  exception when others then
    v := 'error: ' || sqlerrm;
  end;
  perform set_config('role', 'postgres', true);
  perform set_config('request.jwt.claims', '', true);
  return v;
end $f$;

do $$
declare v_t uuid; v_t2 uuid; v_id uuid; u text;
begin
  insert into public.tenants (name, slug, plan) values ('SC org', 'sc-' || substr(md5(random()::text), 1, 8), 'enterprise') returning id into v_t;
  insert into public.tenants (name, slug, plan) values ('SC other', 'sc2-' || substr(md5(random()::text), 1, 8), 'enterprise') returning id into v_t2;
  insert into sc_ids values ('t', v_t), ('t2', v_t2);
  foreach u in array array['mgr', 'cadm', 'viewer', 'emp_a', 'emp_b', 'emp_c', 'vemp', 'coord', 'portal', 'mgr2'] loop
    insert into sc_ids values ('u_' || u, gen_random_uuid());
    insert into auth.users (id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, aud, role)
    values (pg_temp.sc('u_' || u), 'sc-' || u || '-' || substr(md5(random()::text), 1, 8) || '@example.test', crypt('x', gen_salt('bf')),
            now(), '{}', '{}', 'authenticated', 'authenticated');
    insert into public.profiles (id, tenant_id, full_name)
    values (pg_temp.sc('u_' || u), case when u = 'mgr2' then v_t2 else v_t end, 'SC ' || u)
    on conflict (id) do update set tenant_id = excluded.tenant_id;
  end loop;
  insert into public.user_roles (user_id, role) values
    (pg_temp.sc('u_mgr'), 'manager'), (pg_temp.sc('u_cadm'), 'company_admin'), (pg_temp.sc('u_viewer'), 'viewer'),
    (pg_temp.sc('u_emp_a'), 'employee'), (pg_temp.sc('u_emp_b'), 'employee'), (pg_temp.sc('u_emp_c'), 'employee'),
    (pg_temp.sc('u_vemp'), 'viewer'), (pg_temp.sc('u_coord'), 'employee'), (pg_temp.sc('u_portal'), 'client'),
    (pg_temp.sc('u_mgr2'), 'manager')
  on conflict do nothing;
  foreach u in array array['emp_a', 'emp_b', 'emp_c', 'vemp'] loop
    insert into public.employees (tenant_id, full_name, is_active, hire_date, user_id)
    values (v_t, 'SC ' || u, true, current_date - 400, pg_temp.sc('u_' || u)) returning id into v_id;
    insert into sc_ids values ('e_' || u, v_id);
  end loop;
  insert into public.clients (tenant_id, name, segment, status, user_id) values (v_t, 'SC P1', 'ndis', 'active', pg_temp.sc('u_portal')) returning id into v_id;
  insert into sc_ids values ('P1', v_id);
  insert into public.clients (tenant_id, name, segment, status) values (v_t, 'SC P2', 'ndis', 'active') returning id into v_id;
  insert into sc_ids values ('P2', v_id);
  insert into public.clients (tenant_id, name, segment, status) values (v_t2, 'SC P3', 'ndis', 'active') returning id into v_id;
  insert into sc_ids values ('P3', v_id);
  -- the care relationships: emp_a rostered on P1, emp_b assigned to P2, coord coordinating P2
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_t, pg_temp.sc('P1'), pg_temp.sc('e_emp_a'), current_date + 1, '09:00', '11:00', 'scheduled');
  insert into public.client_assignments (tenant_id, client_id, employee_id, is_active) values (v_t, pg_temp.sc('P2'), pg_temp.sc('e_emp_b'), true);
  insert into public.coordinator_assignments (tenant_id, user_id, client_id, is_active, start_date)
  values (v_t, pg_temp.sc('u_coord'), pg_temp.sc('P2'), true, current_date - 30);
  foreach u in array array['P1', 'P2', 'P3'] loop
    insert into public.client_notes (tenant_id, client_id, content)
    values (case when u = 'P3' then v_t2 else v_t end, pg_temp.sc(u), 'SC note for ' || u);
    insert into public.care_plans (tenant_id, client_id, plan_type, status, plan_start_date, plan_end_date)
    values (case when u = 'P3' then v_t2 else v_t end, pg_temp.sc(u), 'ndis', 'active', current_date - 60, current_date + 300);
  end loop;
end $$;

do $$
declare r record; v_notes text; v_plans text; v_clients text;
begin
  for r in select * from (values
      ('S1', 'mgr', 'P1,P2', 'P1,P2'), ('S1', 'cadm', 'P1,P2', 'P1,P2'), ('S1', 'viewer', 'P1,P2', 'P1,P2'), ('S1', 'mgr2', 'P3', 'P3'),
      ('S2', 'emp_a', 'P1', 'P1'), ('S2', 'emp_b', 'P2', 'P2'), ('S2', 'emp_c', '-', '-'), ('S2', 'vemp', '-', '-'),
      ('S2', 'coord', 'P2', 'P2'),
      ('S3', 'portal', '-', 'P1')
    ) t(probe, who, want_notes, want_plans)
  loop
    v_notes := pg_temp.sc_seen(r.who, 'client_notes');
    v_plans := pg_temp.sc_seen(r.who, 'care_plans');
    insert into sc_res values (r.probe || ' ' || r.who);
    if v_notes is distinct from r.want_notes or v_plans is distinct from r.want_plans then
      insert into sc_fail values (coalesce(format('[%s %s reads notes of %s and care plans of %s, wanted %s and %s]',
                                                  r.probe, r.who, v_notes, v_plans, r.want_notes, r.want_plans),
                                           '[participant_notes_care_plans_scope_regression.sql: an S1-S3 message had a NULL part]'));
    end if;
    if r.probe <> 'S3' then
      v_clients := pg_temp.sc_seen(r.who, 'clients');
      insert into sc_res values ('S4 ' || r.who);
      if v_clients is distinct from v_notes or v_clients is distinct from v_plans then
        insert into sc_fail values (coalesce(format('[S4 %s reads participants %s but notes of %s and care plans of %s]',
                                                    r.who, v_clients, v_notes, v_plans),
                                             '[participant_notes_care_plans_scope_regression.sql: an S4 message had a NULL part]'));
      end if;
    end if;
  end loop;
end $$;

-- S5, S6: the policies
do $$
declare v_bad text; v_n int;
begin
  -- every permissive read policy of the three tables, the portals' own aside, is the rule's three parts
  select string_agg(c.relname || '.' || p.polname, ', ') into v_bad
    from pg_policy p join pg_class c on c.oid = p.polrelid
   where c.relname in ('clients', 'client_notes', 'care_plans') and c.relnamespace = 'public'::regnamespace
     and p.polpermissive and p.polcmd in ('r', '*')
     and p.polname not in ('Client reads own care plans', 'Client reads own record')
     and not (pg_get_expr(p.polqual, p.polrelid) like '%( SELECT _reads_every_client() AS _reads_every_client)%'
              and pg_get_expr(p.polqual, p.polrelid) like '%_is_client_coordinator(' || case when c.relname = 'clients' then 'id' else 'client_id' end || ')%'
              and pg_get_expr(p.polqual, p.polrelid) like '%is_my_client(' || case when c.relname = 'clients' then 'id' else 'client_id' end || ')%');
  select count(*) into v_n from pg_policy p join pg_class c on c.oid = p.polrelid
   where c.relnamespace = 'public'::regnamespace
     and (c.relname, p.polname) in (('clients', 'clients_select'), ('client_notes', 'client_notes_select'), ('care_plans', 'care_plans_select'));
  insert into sc_res values ('S5');
  if v_bad is not null or v_n is distinct from 3
     or exists (select 1 from pg_policy where polrelid = 'public.care_plans'::regclass and polname = 'Tenant isolation for care_plans')
     or replace(pg_get_functiondef('public._can_read_client(uuid)'::regprocedure), E'\r\n', E'\n')
        !~ 'select public\._reads_every_client\(\)\s+or public\._is_client_coordinator\(_client_id\)\s+or public\.is_my_client\(_client_id\)' then
    insert into sc_fail values (coalesce(format('[S5 read policies not the rule''s three parts: %s; %s of 3 present; or _can_read_client changed]', coalesce(v_bad, '-'), v_n),
                                         '[participant_notes_care_plans_scope_regression.sql: the S5 message had a NULL part]'));
  end if;
  select string_agg(c.relname || '.' || p.polname || '=' || coalesce(pg_get_expr(p.polqual, p.polrelid), '') || '/' || coalesce(pg_get_expr(p.polwithcheck, p.polrelid), ''), '; ')
    into v_bad
    from pg_policy p join pg_class c on c.oid = p.polrelid
   where p.polpermissive and p.polcmd in ('a', 'w', 'd')
     and ((c.relname = 'client_notes' and p.polname in ('client_notes_insert', 'client_notes_update', 'client_notes_delete'))
       or (c.relname = 'care_plans' and p.polname in ('care_plans_insert', 'care_plans_update', 'care_plans_delete')))
     and not (coalesce(pg_get_expr(p.polqual, p.polrelid), '(tenant_id = get_user_tenant_id(auth.uid()))') = '(tenant_id = get_user_tenant_id(auth.uid()))'
              and coalesce(pg_get_expr(p.polwithcheck, p.polrelid), '(tenant_id = get_user_tenant_id(auth.uid()))') = '(tenant_id = get_user_tenant_id(auth.uid()))');
  select count(*) into v_n from pg_policy p join pg_class c on c.oid = p.polrelid
   where p.polpermissive and p.polcmd in ('a', 'w', 'd') and c.relname in ('client_notes', 'care_plans');
  insert into sc_res values ('S6 policies');
  if v_bad is not null or v_n is distinct from 6 then
    insert into sc_fail values (coalesce(format('[S6 write policies changed (%s of 6 permissive): %s]', v_n, coalesce(v_bad, '-')),
                                         '[participant_notes_care_plans_scope_regression.sql: the S6 message had a NULL part]'));
  end if;
end $$;

do $$
declare v_s text;
begin
  -- a manager updates P1's care plan; the worker rostered on P1 adds a note for P1
  perform set_config('request.jwt.claims', json_build_object('sub', pg_temp.sc('u_mgr'), 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  begin
    with u as (update public.care_plans set updated_at = now() where client_id = pg_temp.sc('P1') returning 1) select count(*)::text into v_s from u;
  exception when others then v_s := 'error: ' || sqlerrm; end;
  perform set_config('role', 'postgres', true);
  insert into sc_res values ('S6 manager update');
  if v_s is distinct from '1' then
    insert into sc_fail values (coalesce('[S6 the manager updated ' || v_s || ' care plan(s)]', '[S6 message had a NULL part]'));
  end if;
  -- S7
  perform set_config('request.jwt.claims', json_build_object('sub', pg_temp.sc('u_emp_a'), 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  begin
    with n as (insert into public.client_notes (tenant_id, client_id, content) values (pg_temp.sc('t'), pg_temp.sc('P1'), 'SC worker note')
               returning content)
    select content into v_s from n;
    with u as (update public.client_notes set content = 'SC worker note, edited' where content = 'SC worker note' returning 1)
    select v_s || ',' || count(*)::text into v_s from u;
  exception when others then v_s := 'error: ' || sqlerrm; end;
  perform set_config('role', 'postgres', true);
  insert into sc_res values ('S7 rostered worker');
  if v_s is distinct from 'SC worker note,1' then
    insert into sc_fail values (coalesce('[S7 the rostered worker''s note, read back and edited: ' || v_s || ', wanted SC worker note,1]', '[S7 message had a NULL part]'));
  end if;
  perform set_config('request.jwt.claims', json_build_object('sub', pg_temp.sc('u_emp_c'), 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  begin
    with u as (update public.client_notes set content = content where client_id = pg_temp.sc('P1') returning 1) select count(*)::text into v_s from u;
  exception when others then v_s := 'error: ' || sqlerrm; end;
  perform set_config('role', 'postgres', true);
  perform set_config('request.jwt.claims', '', true);
  insert into sc_res values ('S7 stranger');
  if v_s is distinct from '0' then
    insert into sc_fail values (coalesce('[S7 a worker with no care relationship edited ' || v_s || ' of P1''s notes]', '[S7 message had a NULL part]'));
  end if;
end $$;

do $$
declare r record; fails text := ''; v_n int;
begin
  select count(*) into v_n from sc_res;
  for r in select msg from sc_fail order by msg loop
    fails := fails || coalesce(r.msg || ' ', '[a failure message had a NULL part] ');
  end loop;
  if v_n is null or v_n < 24 then
    fails := fails || coalesce(format('[only %s probes ran] ', coalesce(v_n, 0)),
                               '[participant_notes_care_plans_scope_regression.sql: the probe count message had a NULL part]');
  end if;
  if fails is distinct from '' then
    raise exception 'participant notes care plans scope regression FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'participant notes care plans scope regression PASS (% probes: S1-S7)', v_n;
end $$;

rollback;

-- 20261223204000_client_assignments_write_scope: a worker cannot make themselves "my client" for a client they were
-- not given. public.is_my_client() answers true for an active client_assignments row or any client_shifts row naming
-- the worker, and that answer opens the client's clinical records; so only the organisation's managers and admins
-- (public.is_tenant_staff) add, change or remove an assignment, and a worker cannot insert a shift. Only staff
-- hard-delete a client. Runs in CI against a database built from migrations; everything is rolled back.
--
-- Pins:
--   W  a worker cannot assign themselves or another worker to a client, re-activate an ended assignment (update or
--      upsert), re-point someone else's assignment at themselves, or delete one; afterwards is_my_client() still
--      answers false for the clients they tried
--   O  the same refusals for the viewer, a coordinator (employee login with a coordinator assignment), a partner
--      login, the auditor, a manager who is also an auditor, a family login, a client login, anon, and tenant B's
--      worker and manager on tenant A's rows (the auditor and the manager-auditor are also stopped by the auditor
--      guard, the family login and tenant B's logins on tenant A's rows by the organisation check, and tenant B's
--      worker naming tenant A's client by the same-organisation tie, so those probes are extra coverage rather than
--      pins of this change; tenant B's worker ending their own assignment is one)
--   S  the legitimate flow (the Assign Workers dialog): a manager, a company admin and a platform admin of the
--      organisation assign a worker, end the assignment (is_active = false), re-activate it and delete a row; the
--      worker's is_my_client() follows each step
--   T  ties still hold for staff: no row for another organisation, or naming another organisation's client or
--      employee, by insert or update; an update or delete with no filter (where the read policy does not apply)
--      reaches only the organisation's rows for staff and none for a worker
--   R  reading is unchanged: a worker still reads their own assignment, staff read the organisation's, tenant B reads
--      none of tenant A's
--   H  shifts: a worker cannot insert a shift (cancelled, scheduled, open or sick) for themselves, on any client, and
--      the refusal is the worker_no_insert policy; nor can the coordinator with an employee row or tenant B's worker;
--      an upsert that would take an open shift or another worker's, or move their own to another client, is refused
--      by worker_no_insert too (the insert check runs on the proposed row first); the same moves by update are
--      refused by the older guards (worker_self_scope, the worker pay guard), pinned here as extra coverage;
--      afterwards is_my_client() still answers false; a worker still updates their own shift's notes and reads it;
--      the manager, the company admin and the platform admin still book a worker or an open shift
--   K  clients: only staff hard-delete a client; a worker, the coordinator, the viewer, a partner, family and client
--      logins, tenant B's worker delete none (rows 0); the auditor and the manager-auditor are stopped by the auditor
--      guard; the manager, the company admin and the platform admin may; tenant B's manager, even unfiltered, reaches
--      only tenant B's clients (the viewer, the family login and tenant B's logins by id were refused before this
--      change too, so those probes are extra coverage)
--   G  catalogue: RLS on; the three write policies name is_tenant_staff and no other permissive write policy exists;
--      the RESTRICTIVE ties, the auditor policies and the auditor trigger are still attached; anon holds no write
--      grant and no client role holds TRUNCATE; no SECURITY DEFINER function mentions client_assignments unless it is
--      on the listed allowlist with its reason (is_my_client() and R06's early childhood functions), and the only one
--      that writes it is set_ec_team_member, behind is_tenant_staff; client_shifts.worker_no_insert is RESTRICTIVE, for
--      inserts, and tests staff and the worker-scope exemption

begin;

create temp table sa_fail (msg text) on commit drop;
create temp table sa_res (probe text) on commit drop;
create temp table sa_ids (k text primary key, v uuid) on commit drop;
grant insert, select, update on sa_fail, sa_res, sa_ids to authenticated, anon;

create function pg_temp.sa(k text) returns uuid language sql stable as $f$ select v from sa_ids where sa_ids.k = $1 $f$;

-- run `p_sql` (one value) as `p_uid` (null: anon) and keep its effect: the value as text, or 'err:<sqlstate>'
create function pg_temp.sa_do(p_uid uuid, p_sql text) returns text
language plpgsql as $f$
declare v text; v_state text;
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
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate;
    v := 'err:' || v_state;
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('request.jwt.claims', null, true);
  return coalesce(v, '<null>');
end $f$;

-- run a write as `p_uid` (null: anon) and undo it: 'rows:<n>' or 'err:<sqlstate>'
create function pg_temp.sa_try(p_uid uuid, p_sql text) returns text
language plpgsql as $f$
declare n bigint; v text; v_state text; v_msg text; v_detail text;
begin
  if p_uid is null then
    perform set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
    perform set_config('role', 'anon', true);
  else
    perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
    perform set_config('role', 'authenticated', true);
  end if;
  begin
    execute p_sql;
    get diagnostics n = row_count;
    raise exception using errcode = 'P0001', message = 'sa_undo', detail = n::text;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_detail = pg_exception_detail;
    if v_state = 'P0001' and v_msg = 'sa_undo' then v := 'rows:' || v_detail; else v := 'err:' || v_state; end if;
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('request.jwt.claims', null, true);
  return coalesce(v, 'err:<null>');
end $f$;

-- run a write as `p_uid` and undo it: the refusal's message, or 'no error'
create function pg_temp.sa_msg(p_uid uuid, p_sql text) returns text
language plpgsql as $f$
declare v text; v_msg text;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  begin
    execute p_sql;
    raise exception using errcode = 'P0001', message = 'sa_undo';
  exception when others then
    get stacked diagnostics v_msg = message_text;
    v := case when v_msg = 'sa_undo' then 'no error' else v_msg end;
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('request.jwt.claims', null, true);
  return coalesce(v, '<null>');
end $f$;

create function pg_temp.sa_expect(p_label text, p_got text, p_expected text) returns void
language plpgsql as $f$
begin
  insert into sa_res values (p_label);
  if p_got is distinct from p_expected then
    insert into sa_fail values (coalesce(format('[%s: got %s, expected %s]', p_label, p_got, p_expected),
                                         '[client_assignments_write_scope_regression.sql: a probe message had a NULL part]'));
  end if;
end $f$;

-- the owner's view of one assignment: 'active' / 'ended' / 'gone', and whose it is
create function pg_temp.sa_row(p_id uuid) returns text language sql stable as $f$
  select coalesce((select format('%s/%s/%s', case when a.is_active then 'active' else 'ended' end,
                                 (select k from sa_ids where v = a.employee_id), (select k from sa_ids where v = a.client_id))
                     from public.client_assignments a where a.id = p_id), 'gone')
$f$;

-- fixtures, written as the owner with triggers off
do $$
declare
  t uuid := gen_random_uuid(); tb uuid := gen_random_uuid(); k text;
begin
  set local session_replication_role = replica;
  insert into sa_ids values ('t', t), ('tb', tb), ('c1', gen_random_uuid()), ('c2', gen_random_uuid()), ('c3', gen_random_uuid()),
                            ('c4', gen_random_uuid()), ('c5', gen_random_uuid()), ('cb', gen_random_uuid()),
                            ('s_w1c5', gen_random_uuid()), ('s_open_c2', gen_random_uuid()), ('s_w2c3', gen_random_uuid()), ('e1', gen_random_uuid()), ('e2', gen_random_uuid()),
                            ('e3', gen_random_uuid()), ('eb', gen_random_uuid()), ('ecoord', gen_random_uuid()),
                            ('a_e2c1', gen_random_uuid()), ('a_e1c3', gen_random_uuid()), ('a_ebcb', gen_random_uuid());
  insert into public.tenants (id, name, slug) values
    (t, 'SA Care', 'sa-' || substr(md5(random()::text), 1, 10)),
    (tb, 'SA Other', 'sb-' || substr(md5(random()::text), 1, 10));
  foreach k in array array['mgr', 'adm', 'plat', 'w1', 'w2', 'coord', 'viewer', 'partner', 'aud', 'mgraud', 'fam', 'cli',
                           'mgrb', 'wb'] loop
    insert into sa_ids values (k, gen_random_uuid());
    insert into auth.users (id, aud, role, email, created_at, updated_at)
    values (pg_temp.sa(k), 'authenticated', 'authenticated', k || '-' || pg_temp.sa(k) || '@sa.test', now(), now());
    insert into public.profiles (id, tenant_id, full_name)
    values (pg_temp.sa(k), case when k in ('mgrb', 'wb') then tb when k = 'fam' then null else t end, k)
    on conflict (id) do update set tenant_id = excluded.tenant_id;
  end loop;
  insert into public.user_roles (user_id, role) values
    (pg_temp.sa('mgr'), 'manager'), (pg_temp.sa('adm'), 'company_admin'), (pg_temp.sa('plat'), 'platform_admin'),
    (pg_temp.sa('w1'), 'employee'), (pg_temp.sa('w2'), 'employee'), (pg_temp.sa('coord'), 'employee'),
    (pg_temp.sa('viewer'), 'viewer'), (pg_temp.sa('partner'), 'partner'), (pg_temp.sa('aud'), 'auditor'),
    (pg_temp.sa('mgraud'), 'manager'), (pg_temp.sa('mgraud'), 'auditor'), (pg_temp.sa('fam'), 'family'),
    (pg_temp.sa('cli'), 'client'), (pg_temp.sa('mgrb'), 'manager'), (pg_temp.sa('wb'), 'employee');
  insert into public.clients (id, tenant_id, name) values
    (pg_temp.sa('c1'), t, 'Ada Client'), (pg_temp.sa('c2'), t, 'Ben Client'), (pg_temp.sa('c3'), t, 'Cat Client'),
    (pg_temp.sa('c4'), t, 'Dan Client'), (pg_temp.sa('c5'), t, 'Eve Client'), (pg_temp.sa('cb'), tb, 'Other Client');
  update public.clients set user_id = pg_temp.sa('cli') where id = pg_temp.sa('c4');
  insert into public.employees (id, tenant_id, full_name, user_id) values
    (pg_temp.sa('e1'), t, 'Worker One', pg_temp.sa('w1')), (pg_temp.sa('e2'), t, 'Worker Two', pg_temp.sa('w2')),
    (pg_temp.sa('e3'), t, 'Worker Three', null), (pg_temp.sa('ecoord'), t, 'Coordinator', pg_temp.sa('coord')),
    (pg_temp.sa('eb'), tb, 'Worker B', pg_temp.sa('wb'));
  -- worker two cares for client one; worker one's assignment to client three has ended; worker B cares for B's client
  insert into public.client_assignments (id, tenant_id, client_id, employee_id, is_active) values
    (pg_temp.sa('a_e2c1'), t, pg_temp.sa('c1'), pg_temp.sa('e2'), true),
    (pg_temp.sa('a_e1c3'), t, pg_temp.sa('c3'), pg_temp.sa('e1'), false),
    (pg_temp.sa('a_ebcb'), tb, pg_temp.sa('cb'), pg_temp.sa('eb'), true);
  -- worker one is rostered to client five; client two has an open shift; worker two is rostered to client three
  insert into public.client_shifts (id, tenant_id, client_id, employee_id, shift_date, start_time, end_time, status) values
    (pg_temp.sa('s_w1c5'), t, pg_temp.sa('c5'), pg_temp.sa('e1'), current_date + 2, '09:00', '11:00', 'scheduled'),
    (pg_temp.sa('s_open_c2'), t, pg_temp.sa('c2'), null, current_date + 3, '09:00', '11:00', 'scheduled'),
    (pg_temp.sa('s_w2c3'), t, pg_temp.sa('c3'), pg_temp.sa('e2'), current_date + 4, '09:00', '11:00', 'scheduled');
  insert into public.coordinator_assignments (tenant_id, user_id, client_id, is_active, start_date) values
    (t, pg_temp.sa('coord'), pg_temp.sa('c1'), true, current_date - 30);
  set local session_replication_role = origin;
end $$;

do $$
declare
  t uuid := pg_temp.sa('t'); tb uuid := pg_temp.sa('tb');
  c1 uuid := pg_temp.sa('c1'); c2 uuid := pg_temp.sa('c2'); c3 uuid := pg_temp.sa('c3'); cb uuid := pg_temp.sa('cb');
  e1 uuid := pg_temp.sa('e1'); e2 uuid := pg_temp.sa('e2'); e3 uuid := pg_temp.sa('e3'); eb uuid := pg_temp.sa('eb');
  a_e2c1 uuid := pg_temp.sa('a_e2c1'); a_e1c3 uuid := pg_temp.sa('a_e1c3'); a_ebcb uuid := pg_temp.sa('a_ebcb');
  who text; v text; v_new uuid;
  q_ins text := 'insert into public.client_assignments (tenant_id, client_id, employee_id, assigned_by) values (%L, %L, %L, %L)';
  q_mine text := 'select public.is_my_client(%L)::text';
begin
  -- ---- W: worker one ---------------------------------------------------------------------------------------------
  perform pg_temp.sa_expect('W worker one is not linked to client two before', pg_temp.sa_do(pg_temp.sa('w1'), format(q_mine, c2)), 'false');
  perform pg_temp.sa_expect('W worker one is not linked to client three (assignment ended) before',
    pg_temp.sa_do(pg_temp.sa('w1'), format(q_mine, c3)), 'false');
  perform pg_temp.sa_expect('W worker one assigns themselves to client two',
    pg_temp.sa_try(pg_temp.sa('w1'), format(q_ins, t, c2, e1, pg_temp.sa('mgr'))), 'err:42501');
  perform pg_temp.sa_expect('W the refusal is row-level security',
    pg_temp.sa_msg(pg_temp.sa('w1'), format(q_ins, t, c2, e1, pg_temp.sa('w1'))),
    'new row violates row-level security policy for table "client_assignments"');
  perform pg_temp.sa_expect('W worker one assigns worker three to client two',
    pg_temp.sa_try(pg_temp.sa('w1'), format(q_ins, t, c2, e3, pg_temp.sa('w1'))), 'err:42501');
  perform pg_temp.sa_expect('W worker one re-activates their ended assignment',
    pg_temp.sa_try(pg_temp.sa('w1'), format('update public.client_assignments set is_active = true where id = %L', a_e1c3)), 'rows:0');
  perform pg_temp.sa_expect('W worker one re-activates it by upsert',
    pg_temp.sa_try(pg_temp.sa('w1'), format(q_ins || ' on conflict (client_id, employee_id) do update set is_active = true', t, c3, e1, pg_temp.sa('w1'))),
    'err:42501');
  perform pg_temp.sa_expect('W worker one re-points worker two''s assignment at themselves',
    pg_temp.sa_try(pg_temp.sa('w1'), format('update public.client_assignments set employee_id = %L where id = %L', e1, a_e2c1)), 'rows:0');
  perform pg_temp.sa_expect('W worker one deletes worker two''s assignment',
    pg_temp.sa_try(pg_temp.sa('w1'), format('delete from public.client_assignments where id = %L', a_e2c1)), 'rows:0');
  perform pg_temp.sa_expect('W worker one deletes their own ended assignment',
    pg_temp.sa_try(pg_temp.sa('w1'), format('delete from public.client_assignments where id = %L', a_e1c3)), 'rows:0');
  -- the same attempts, kept rather than undone, then checked as the owner
  v := pg_temp.sa_do(pg_temp.sa('w1'), format('with u as (update public.client_assignments set is_active = true where id = %L returning 1) select count(*)::text from u', a_e1c3));
  perform pg_temp.sa_expect('W kept: the re-activation wrote nothing', v, '0');
  v := pg_temp.sa_do(pg_temp.sa('w1'), format('with u as (update public.client_assignments set employee_id = %L where id = %L returning 1) select count(*)::text from u', e1, a_e2c1));
  perform pg_temp.sa_expect('W kept: the re-point wrote nothing', v, '0');
  perform pg_temp.sa_expect('W the ended assignment is still ended', pg_temp.sa_row(a_e1c3), 'ended/e1/c3');
  perform pg_temp.sa_expect('W worker two''s assignment is unchanged', pg_temp.sa_row(a_e2c1), 'active/e2/c1');
  perform pg_temp.sa_expect('W worker one is still not linked to client two', pg_temp.sa_do(pg_temp.sa('w1'), format(q_mine, c2)), 'false');
  perform pg_temp.sa_expect('W worker one is still not linked to client three', pg_temp.sa_do(pg_temp.sa('w1'), format(q_mine, c3)), 'false');
  perform pg_temp.sa_expect('W worker one is still not linked to client one', pg_temp.sa_do(pg_temp.sa('w1'), format(q_mine, c1)), 'false');
  perform pg_temp.sa_expect('W no row for worker one on client two exists',
    (select count(*)::text from public.client_assignments where employee_id = e1 and client_id = c2), '0');

  -- ---- O: every other non-staff login of tenant A, and tenant B --------------------------------------------------
  foreach who in array array['w2', 'coord', 'viewer', 'partner', 'aud', 'mgraud', 'fam', 'cli', 'wb', 'mgrb'] loop
    perform pg_temp.sa_expect('O ' || who || ' inserts an assignment in tenant A',
      pg_temp.sa_try(pg_temp.sa(who), format(q_ins, t, c2, e1, pg_temp.sa(who))), 'err:42501');
    perform pg_temp.sa_expect('O ' || who || ' re-activates an ended assignment',
      pg_temp.sa_try(pg_temp.sa(who), format('update public.client_assignments set is_active = true where id = %L', a_e1c3)),
      case when who in ('aud', 'mgraud') then 'err:42501' else 'rows:0' end);
    perform pg_temp.sa_expect('O ' || who || ' re-points an assignment',
      pg_temp.sa_try(pg_temp.sa(who), format('update public.client_assignments set employee_id = %L where id = %L', e3, a_e2c1)),
      case when who in ('aud', 'mgraud') then 'err:42501' else 'rows:0' end);
    perform pg_temp.sa_expect('O ' || who || ' deletes an assignment',
      pg_temp.sa_try(pg_temp.sa(who), format('delete from public.client_assignments where id = %L', a_e2c1)),
      case when who in ('aud', 'mgraud') then 'err:42501' else 'rows:0' end);
  end loop;
  perform pg_temp.sa_expect('O the coordinator assigns themselves (their employee row) to their own client',
    pg_temp.sa_try(pg_temp.sa('coord'), format(q_ins, t, c1, pg_temp.sa('ecoord'), pg_temp.sa('coord'))), 'err:42501');
  perform pg_temp.sa_expect('O worker two assigns themselves to client two',
    pg_temp.sa_try(pg_temp.sa('w2'), format(q_ins, t, c2, e2, pg_temp.sa('w2'))), 'err:42501');
  perform pg_temp.sa_expect('O the manager-auditor is stopped by the auditor guard',
    (pg_temp.sa_msg(pg_temp.sa('mgraud'), format(q_ins, t, c2, e1, pg_temp.sa('mgraud'))) like 'auditor_read_only:%')::text, 'true');
  perform pg_temp.sa_expect('O tenant B''s worker assigns themselves to tenant A''s client (their own organisation id)',
    pg_temp.sa_try(pg_temp.sa('wb'), format(q_ins, tb, c2, eb, pg_temp.sa('wb'))), 'err:42501');
  perform pg_temp.sa_expect('O tenant B''s worker ends their own assignment in their own organisation',
    pg_temp.sa_try(pg_temp.sa('wb'), format('update public.client_assignments set is_active = false where id = %L', a_ebcb)), 'rows:0');
  perform pg_temp.sa_expect('O anon inserts',
    pg_temp.sa_try(null, format(q_ins, t, c2, e1, null)), 'err:42501');
  perform pg_temp.sa_expect('O anon updates',
    pg_temp.sa_try(null, format('update public.client_assignments set is_active = true where id = %L', a_e1c3)), 'err:42501');
  perform pg_temp.sa_expect('O every assignment is as it was',
    (select string_agg(pg_temp.sa_row(x), ',' order by x) from unnest(array[a_e2c1, a_e1c3, a_ebcb]) x),
    (select string_agg(y, ',' order by x) from unnest(array[a_e2c1, a_e1c3, a_ebcb], array['active/e2/c1', 'ended/e1/c3', 'active/eb/cb']) as z(x, y)));

  -- ---- S: the Assign Workers dialog, by each staff role ----------------------------------------------------------
  foreach who in array array['mgr', 'adm', 'plat'] loop
    perform pg_temp.sa_expect('S ' || who || ' assigns worker one to client two',
      pg_temp.sa_try(pg_temp.sa(who), format(q_ins, t, c2, e1, pg_temp.sa(who))), 'rows:1');
    perform pg_temp.sa_expect('S ' || who || ' ends an assignment',
      pg_temp.sa_try(pg_temp.sa(who), format('update public.client_assignments set is_active = false where id = %L', a_e2c1)), 'rows:1');
    perform pg_temp.sa_expect('S ' || who || ' re-activates an ended assignment',
      pg_temp.sa_try(pg_temp.sa(who), format('update public.client_assignments set is_active = true where id = %L', a_e1c3)), 'rows:1');
    perform pg_temp.sa_expect('S ' || who || ' deletes an assignment',
      pg_temp.sa_try(pg_temp.sa(who), format('delete from public.client_assignments where id = %L', a_e1c3)), 'rows:1');
  end loop;
  -- kept: the manager assigns, the worker gains the client; ended, the worker loses it; re-activated, gains it again
  v := pg_temp.sa_do(pg_temp.sa('mgr'), format(q_ins || ' returning id::text', t, c2, e1, pg_temp.sa('mgr')));
  perform pg_temp.sa_expect('S kept: the manager''s assignment is written', (v ~ '^[0-9a-f-]{36}$')::text, 'true');
  if v ~ '^[0-9a-f-]{36}$' then v_new := v::uuid; end if;
  perform pg_temp.sa_expect('S worker one is now linked to client two', pg_temp.sa_do(pg_temp.sa('w1'), format(q_mine, c2)), 'true');
  perform pg_temp.sa_expect('S worker one reads the new assignment',
    pg_temp.sa_do(pg_temp.sa('w1'), format('select count(*)::text from public.client_assignments where id = %L', v_new)), '1');
  perform pg_temp.sa_expect('S worker one cannot end it themselves either',
    pg_temp.sa_try(pg_temp.sa('w1'), format('update public.client_assignments set is_active = false where id = %L', v_new)), 'rows:0');
  v := pg_temp.sa_do(pg_temp.sa('mgr'), format('with u as (update public.client_assignments set is_active = false where id = %L returning 1) select count(*)::text from u', v_new));
  perform pg_temp.sa_expect('S kept: the manager ends it', v, '1');
  perform pg_temp.sa_expect('S worker one is no longer linked to client two', pg_temp.sa_do(pg_temp.sa('w1'), format(q_mine, c2)), 'false');
  v := pg_temp.sa_do(pg_temp.sa('adm'), format('with u as (update public.client_assignments set is_active = true where id = %L returning 1) select count(*)::text from u', v_new));
  perform pg_temp.sa_expect('S kept: the company admin re-activates it', v, '1');
  perform pg_temp.sa_expect('S worker one is linked to client two again', pg_temp.sa_do(pg_temp.sa('w1'), format(q_mine, c2)), 'true');
  v := pg_temp.sa_do(pg_temp.sa('adm'), format('with d as (delete from public.client_assignments where id = %L returning 1) select count(*)::text from d', v_new));
  perform pg_temp.sa_expect('S kept: the company admin deletes it', v, '1');
  perform pg_temp.sa_expect('S worker one is not linked once it is deleted', pg_temp.sa_do(pg_temp.sa('w1'), format(q_mine, c2)), 'false');

  -- ---- T: staff stay inside their organisation -------------------------------------------------------------------
  perform pg_temp.sa_expect('T the manager writes a row for tenant B',
    pg_temp.sa_try(pg_temp.sa('mgr'), format(q_ins, tb, cb, eb, pg_temp.sa('mgr'))), 'err:42501');
  perform pg_temp.sa_expect('T the manager names tenant B''s client',
    pg_temp.sa_try(pg_temp.sa('mgr'), format(q_ins, t, cb, e1, pg_temp.sa('mgr'))), 'err:42501');
  perform pg_temp.sa_expect('T the manager names tenant B''s employee',
    pg_temp.sa_try(pg_temp.sa('mgr'), format(q_ins, t, c2, eb, pg_temp.sa('mgr'))), 'err:42501');
  perform pg_temp.sa_expect('T the manager moves an assignment to tenant B''s client',
    pg_temp.sa_try(pg_temp.sa('mgr'), format('update public.client_assignments set client_id = %L where id = %L', cb, a_e2c1)), 'err:42501');
  perform pg_temp.sa_expect('T the manager moves an assignment into tenant B',
    pg_temp.sa_try(pg_temp.sa('mgr'), format('update public.client_assignments set tenant_id = %L where id = %L', tb, a_e2c1)), 'err:42501');
  perform pg_temp.sa_expect('T the manager touches tenant B''s assignment',
    pg_temp.sa_try(pg_temp.sa('mgr'), format('update public.client_assignments set is_active = false where id = %L', a_ebcb)), 'rows:0');
  perform pg_temp.sa_expect('T the manager deletes tenant B''s assignment',
    pg_temp.sa_try(pg_temp.sa('mgr'), format('delete from public.client_assignments where id = %L', a_ebcb)), 'rows:0');
  -- with no filter the read policy is not applied, so these show the write policies' own organisation check
  perform pg_temp.sa_expect('T an update with no filter reaches only the organisation''s rows',
    pg_temp.sa_try(pg_temp.sa('mgr'), 'update public.client_assignments set is_active = false'), 'rows:2');
  perform pg_temp.sa_expect('T a delete with no filter reaches only the organisation''s rows',
    pg_temp.sa_try(pg_temp.sa('mgr'), 'delete from public.client_assignments'), 'rows:2');
  perform pg_temp.sa_expect('T a worker''s update with no filter reaches nothing',
    pg_temp.sa_try(pg_temp.sa('w1'), 'update public.client_assignments set is_active = true'), 'rows:0');
  perform pg_temp.sa_expect('T a worker''s delete with no filter reaches nothing',
    pg_temp.sa_try(pg_temp.sa('w1'), 'delete from public.client_assignments'), 'rows:0');
  perform pg_temp.sa_expect('T tenant B''s manager still manages their own',
    pg_temp.sa_try(pg_temp.sa('mgrb'), format('update public.client_assignments set is_active = false where id = %L', a_ebcb)), 'rows:1');

  -- ---- R: reading is unchanged -----------------------------------------------------------------------------------
  perform pg_temp.sa_expect('R worker two reads their own assignment',
    pg_temp.sa_do(pg_temp.sa('w2'), format('select count(*)::text from public.client_assignments where employee_id = %L', e2)), '1');
  perform pg_temp.sa_expect('R worker two is linked to client one', pg_temp.sa_do(pg_temp.sa('w2'), format(q_mine, c1)), 'true');
  perform pg_temp.sa_expect('R the manager reads the organisation''s assignments',
    pg_temp.sa_do(pg_temp.sa('mgr'), format('select count(*)::text from public.client_assignments where tenant_id = %L', t)), '2');
  perform pg_temp.sa_expect('R tenant B''s manager reads none of tenant A''s',
    pg_temp.sa_do(pg_temp.sa('mgrb'), format('select count(*)::text from public.client_assignments where tenant_id = %L', t)), '0');
  perform pg_temp.sa_expect('R anon reads nothing',
    pg_temp.sa_do(null, 'select count(*)::text from public.client_assignments'), 'err:42501');
end $$;

-- ---- H: shifts ------------------------------------------------------------------------------------------------------
do $$
declare
  t uuid := pg_temp.sa('t'); tb uuid := pg_temp.sa('tb');
  c1 uuid := pg_temp.sa('c1'); c2 uuid := pg_temp.sa('c2'); c5 uuid := pg_temp.sa('c5'); cb uuid := pg_temp.sa('cb');
  e1 uuid := pg_temp.sa('e1'); e2 uuid := pg_temp.sa('e2'); eb uuid := pg_temp.sa('eb'); ecoord uuid := pg_temp.sa('ecoord');
  s_w1c5 uuid := pg_temp.sa('s_w1c5'); s_open_c2 uuid := pg_temp.sa('s_open_c2'); s_w2c3 uuid := pg_temp.sa('s_w2c3');
  who text; v text; st text;
  q_shift text := 'insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status) '
               || 'values (%L, %L, %L, current_date + 10, ''14:00'', ''15:00'', %L)';
  q_mine text := 'select public.is_my_client(%L)::text';
begin
  perform pg_temp.sa_expect('H worker one is not linked to client two before', pg_temp.sa_do(pg_temp.sa('w1'), format(q_mine, c2)), 'false');
  foreach st in array array['cancelled', 'scheduled', 'open', 'sick'] loop
    perform pg_temp.sa_expect('H worker one inserts a ' || st || ' shift for themselves on client two',
      pg_temp.sa_try(pg_temp.sa('w1'), format(q_shift, t, c2, e1, st)), 'err:42501');
  end loop;
  perform pg_temp.sa_expect('H the refusal is the worker_no_insert policy',
    pg_temp.sa_msg(pg_temp.sa('w1'), format(q_shift, t, c2, e1, 'cancelled')),
    'new row violates row-level security policy "worker_no_insert" for table "client_shifts"');
  perform pg_temp.sa_expect('H worker one inserts a shift for themselves on their own client',
    pg_temp.sa_try(pg_temp.sa('w1'), format(q_shift, t, c5, e1, 'scheduled')), 'err:42501');
  perform pg_temp.sa_expect('H worker one upserts a shift for themselves',
    pg_temp.sa_try(pg_temp.sa('w1'), format(q_shift || ' on conflict (id) do nothing', t, c2, e1, 'cancelled')), 'err:42501');
  perform pg_temp.sa_expect('H worker one takes the open shift by upsert',
    pg_temp.sa_msg(pg_temp.sa('w1'), format('insert into public.client_shifts (id, tenant_id, client_id, employee_id, shift_date, start_time, end_time, status) '
      || 'values (%L, %L, %L, %L, current_date + 3, ''09:00'', ''11:00'', ''scheduled'') on conflict (id) do update set employee_id = excluded.employee_id',
      s_open_c2, t, c2, e1)),
    'new row violates row-level security policy "worker_no_insert" for table "client_shifts"');
  perform pg_temp.sa_expect('H worker one takes worker two''s shift by upsert',
    pg_temp.sa_msg(pg_temp.sa('w1'), format('insert into public.client_shifts (id, tenant_id, client_id, employee_id, shift_date, start_time, end_time, status) '
      || 'values (%L, %L, %L, %L, current_date + 4, ''09:00'', ''11:00'', ''scheduled'') on conflict (id) do update set employee_id = excluded.employee_id',
      s_w2c3, t, pg_temp.sa('c3'), e1)),
    'new row violates row-level security policy "worker_no_insert" for table "client_shifts"');
  perform pg_temp.sa_expect('H worker one moves their own shift to client two by upsert',
    pg_temp.sa_msg(pg_temp.sa('w1'), format('insert into public.client_shifts (id, tenant_id, client_id, employee_id, shift_date, start_time, end_time, status) '
      || 'values (%L, %L, %L, %L, current_date + 2, ''09:00'', ''11:00'', ''scheduled'') on conflict (id) do update set client_id = excluded.client_id',
      s_w1c5, t, c2, e1)),
    'new row violates row-level security policy "worker_no_insert" for table "client_shifts"');
  perform pg_temp.sa_expect('H the coordinator (with an employee row) inserts a shift for themselves on their client',
    pg_temp.sa_try(pg_temp.sa('coord'), format(q_shift, t, c1, ecoord, 'cancelled')), 'err:42501');
  perform pg_temp.sa_expect('H worker two inserts a shift for themselves on client two',
    pg_temp.sa_try(pg_temp.sa('w2'), format(q_shift, t, c2, e2, 'cancelled')), 'err:42501');
  perform pg_temp.sa_expect('H tenant B''s worker inserts a shift for themselves on B''s client',
    pg_temp.sa_try(pg_temp.sa('wb'), format(q_shift, tb, cb, eb, 'cancelled')), 'err:42501');
  foreach who in array array['viewer', 'partner', 'aud', 'fam', 'cli'] loop
    perform pg_temp.sa_expect('H ' || who || ' inserts a shift for worker one',
      pg_temp.sa_try(pg_temp.sa(who), format(q_shift, t, c2, e1, 'cancelled')), 'err:42501');
  end loop;
  perform pg_temp.sa_expect('H worker one moves their own shift to client two',
    pg_temp.sa_try(pg_temp.sa('w1'), format('update public.client_shifts set client_id = %L where id = %L', c2, s_w1c5)), 'err:42501');
  perform pg_temp.sa_expect('H worker one takes the open shift on client two',
    pg_temp.sa_try(pg_temp.sa('w1'), format('update public.client_shifts set employee_id = %L where id = %L', e1, s_open_c2)), 'rows:0');
  perform pg_temp.sa_expect('H worker one takes worker two''s shift',
    pg_temp.sa_try(pg_temp.sa('w1'), format('update public.client_shifts set employee_id = %L where id = %L', e1, s_w2c3)), 'rows:0');
  perform pg_temp.sa_expect('H worker one is still not linked to client two', pg_temp.sa_do(pg_temp.sa('w1'), format(q_mine, c2)), 'false');
  perform pg_temp.sa_expect('H no shift names worker one on client two',
    (select count(*)::text from public.client_shifts where employee_id = e1 and client_id = c2), '0');
  -- what a worker still does
  perform pg_temp.sa_expect('H worker one updates their own shift''s notes',
    pg_temp.sa_try(pg_temp.sa('w1'), format('update public.client_shifts set notes = ''Bring the hoist sling'' where id = %L', s_w1c5)), 'rows:1');
  perform pg_temp.sa_expect('H worker one reads their own shift',
    pg_temp.sa_do(pg_temp.sa('w1'), format('select count(*)::text from public.client_shifts where id = %L', s_w1c5)), '1');
  perform pg_temp.sa_expect('H worker one is linked to the client they are rostered to', pg_temp.sa_do(pg_temp.sa('w1'), format(q_mine, c5)), 'true');
  -- staff still book
  foreach who in array array['mgr', 'adm', 'plat'] loop
    perform pg_temp.sa_expect('H ' || who || ' books worker one on client two',
      pg_temp.sa_try(pg_temp.sa(who), format(q_shift, t, c2, e1, 'scheduled')), 'rows:1');
    perform pg_temp.sa_expect('H ' || who || ' adds an open shift',
      pg_temp.sa_try(pg_temp.sa(who), format(q_shift, t, c2, null, 'open')), 'rows:1');
    perform pg_temp.sa_expect('H ' || who || ' gives the open shift to worker one',
      pg_temp.sa_try(pg_temp.sa(who), format('update public.client_shifts set employee_id = %L where id = %L', e1, s_open_c2)), 'rows:1');
  end loop;
  perform pg_temp.sa_expect('H tenant B''s manager books in their own organisation',
    pg_temp.sa_try(pg_temp.sa('mgrb'), format(q_shift, tb, cb, eb, 'scheduled')), 'rows:1');
  perform pg_temp.sa_expect('H the manager-auditor is still stopped by the auditor guard',
    pg_temp.sa_try(pg_temp.sa('mgraud'), format(q_shift, t, c2, e1, 'scheduled')), 'err:42501');
end $$;

-- ---- K: hard-deleting a client ---------------------------------------------------------------------------------------
do $$
declare c4 uuid := pg_temp.sa('c4'); who text;
begin
  foreach who in array array['w1', 'w2', 'coord', 'viewer', 'partner', 'fam', 'cli', 'wb'] loop
    perform pg_temp.sa_expect('K ' || who || ' deletes client four',
      pg_temp.sa_try(pg_temp.sa(who), format('delete from public.clients where id = %L', c4)), 'rows:0');
  end loop;
  foreach who in array array['aud', 'mgraud'] loop
    perform pg_temp.sa_expect('K ' || who || ' deletes client four (the auditor guard)',
      pg_temp.sa_try(pg_temp.sa(who), format('delete from public.clients where id = %L', c4)), 'err:42501');
  end loop;
  foreach who in array array['mgr', 'adm', 'plat'] loop
    perform pg_temp.sa_expect('K ' || who || ' deletes client four',
      pg_temp.sa_try(pg_temp.sa(who), format('delete from public.clients where id = %L', c4)), 'rows:1');
  end loop;
  perform pg_temp.sa_expect('K tenant B''s manager deletes client four',
    pg_temp.sa_try(pg_temp.sa('mgrb'), format('delete from public.clients where id = %L', c4)), 'rows:0');
  -- with no filter the read policy is not applied, so this shows the delete policy's own organisation check
  perform pg_temp.sa_expect('K tenant B''s manager, unfiltered, reaches only tenant B''s client',
    pg_temp.sa_try(pg_temp.sa('mgrb'), 'delete from public.clients'), 'rows:1');
  perform pg_temp.sa_expect('K a worker, unfiltered, reaches no client',
    pg_temp.sa_try(pg_temp.sa('w1'), 'delete from public.clients'), 'rows:0');
  perform pg_temp.sa_expect('K client four is still there', (select count(*)::text from public.clients where id = c4), '1');
end $$;

-- ---- G: catalogue ----------------------------------------------------------------------------------------------------
do $$
declare v_bad text;
begin
  perform pg_temp.sa_expect('G RLS is on',
    (select relrowsecurity::text from pg_class where oid = 'public.client_assignments'::regclass), 'true');
  perform pg_temp.sa_expect('G the permissive policies',
    (select string_agg(policyname || ':' || cmd, ', ' order by policyname) from pg_policies
      where schemaname = 'public' and tablename = 'client_assignments' and permissive = 'PERMISSIVE'),
    'client_assignments_delete:DELETE, client_assignments_insert:INSERT, client_assignments_select:SELECT, client_assignments_update:UPDATE');
  select string_agg(policyname, ', ' order by policyname) into v_bad from pg_policies
   where schemaname = 'public' and tablename = 'client_assignments' and permissive = 'PERMISSIVE' and cmd <> 'SELECT'
     and (coalesce(qual, '') || ' ' || coalesce(with_check, '')) not like '%is_tenant_staff(auth.uid())%';
  perform pg_temp.sa_expect('G every permissive write policy names is_tenant_staff', coalesce(v_bad, '-'), '-');
  select string_agg(policyname, ', ' order by policyname) into v_bad from pg_policies
   where schemaname = 'public' and tablename = 'client_assignments' and cmd = 'UPDATE'
     and (coalesce(qual, '') not like '%is_tenant_staff(auth.uid())%' or coalesce(with_check, '') not like '%is_tenant_staff(auth.uid())%')
     and permissive = 'PERMISSIVE';
  perform pg_temp.sa_expect('G the update policy checks staff on the old row and the new one', coalesce(v_bad, '-'), '-');
  -- entitlement_access_open and entitlement_access_open_delete (SEC6, 20261226060300): read while open or in the
  -- read-only window after the subscription ends, written and deleted only while open.
  perform pg_temp.sa_expect('G the RESTRICTIVE ties are attached',
    (select string_agg(policyname || ':' || cmd, ', ' order by policyname) from pg_policies
      where schemaname = 'public' and tablename = 'client_assignments' and permissive = 'RESTRICTIVE'),
    'auditor_no_delete:DELETE, auditor_no_insert:INSERT, auditor_no_update:UPDATE, entitlement_access_open:ALL, entitlement_access_open_delete:DELETE, same_tenant_refs_insert:INSERT, same_tenant_refs_update:UPDATE');
  perform pg_temp.sa_expect('G the auditor read-only trigger is attached',
    (select count(*)::text from pg_trigger where tgrelid = 'public.client_assignments'::regclass and tgname = 'trg_auditor_read_only' and tgenabled <> 'D'), '1');
  perform pg_temp.sa_expect('G anon holds no write privilege',
    (has_table_privilege('anon', 'public.client_assignments', 'insert') or has_table_privilege('anon', 'public.client_assignments', 'update')
     or has_table_privilege('anon', 'public.client_assignments', 'delete'))::text, 'false');
  perform pg_temp.sa_expect('G no client role may truncate',
    (has_table_privilege('anon', 'public.client_assignments', 'truncate') or has_table_privilege('authenticated', 'public.client_assignments', 'truncate'))::text, 'false');
  perform pg_temp.sa_expect('G client_shifts.worker_no_insert',
    (select format('%s/%s/%s', permissive, cmd, with_check like '%is_tenant_staff(auth.uid())%' and with_check like '%_worker_scope_exempt()%')
       from pg_policies where schemaname = 'public' and tablename = 'client_shifts' and policyname = 'worker_no_insert'),
    'RESTRICTIVE/INSERT/t');
  select string_agg(policyname, ', ' order by policyname) into v_bad from pg_policies
   where schemaname = 'public' and tablename = 'clients' and permissive = 'PERMISSIVE' and cmd in ('DELETE', 'ALL')
     and coalesce(qual, '') not like '%is_tenant_staff(auth.uid())%';
  perform pg_temp.sa_expect('G every permissive delete policy on clients names is_tenant_staff', coalesce(v_bad, '-'), '-');
  perform pg_temp.sa_expect('G no client role may truncate clients',
    (has_table_privilege('anon', 'public.clients', 'truncate') or has_table_privilege('authenticated', 'public.clients', 'truncate'))::text, 'false');
  perform pg_temp.sa_expect('G client_shifts keeps RLS on',
    (select relrowsecurity::text from pg_class where oid = 'public.client_shifts'::regclass), 'true');
  -- Every SECURITY DEFINER function whose source names the table is listed here, with why it keeps SEC1's rule (only
  -- staff, or checked staff paths, write client_assignments). R06's were confirmed against that rule by an independent
  -- read-only review (R06, 25 Dec 2026).
  select string_agg(p.oid::regprocedure::text, ', ' order by p.oid::regprocedure::text) into v_bad
    from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prosecdef and p.prosrc ilike '%client_assignments%'
     and p.oid::regprocedure::text not in (
       'is_my_client(uuid)',
       -- R06, early childhood key worker:
       -- writes only after is_tenant_staff(auth.uid()), with the client and the employee checked in the caller's
       -- organisation and the row stamped with it
       'set_ec_team_member(uuid,uuid,text,text,boolean)',
       -- read only: the caller's own assignment's discipline, or whether it is key worker
       '_ec_member_discipline(uuid)',
       '_ec_is_key_worker(uuid)',
       -- read only: the caller's own team assignments, in the caller's organisation
       'ec_my_children()',
       -- read only: the child's team, for staff, office readers and the child's team, in the caller's organisation
       'ec_child_workspace(uuid)',
       -- read only: whether the named owner is on the child's team, after a staff-or-key-worker check
       'save_ec_goal_part(uuid,uuid,text,uuid,text,text,text)',
       -- read only: the team members to notify, after a staff-or-key-worker check
       'open_ec_team_report(uuid,date,date,text)',
       -- read only, service_role only: the team for a finalised report, called by finalise_ec_team_report after its checks
       '_ec_collate(uuid)',
       -- Q41: read only (a count by employee_id) for the managers' notice when a banning order is recorded; the
       -- function itself admits office staff only and never writes the table
       'record_register_check(text,uuid,text,date,text,date,text[],boolean,text,uuid,text,boolean)');
  perform pg_temp.sa_expect('G no other SECURITY DEFINER function reads or writes the table', coalesce(v_bad, '-'), '-');
  -- and of those, only the listed writers write it, each behind is_tenant_staff
  select string_agg(p.oid::regprocedure::text, ', ' order by p.oid::regprocedure::text) into v_bad
    from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prosecdef
     and p.prosrc ~* '(insert\s+into|update|delete\s+from)\s+(public\.)?client_assignments\M'
     and (p.oid::regprocedure::text not in ('set_ec_team_member(uuid,uuid,text,text,boolean)')
          or p.prosrc not like '%is_tenant_staff(%');
  perform pg_temp.sa_expect('G the only SECURITY DEFINER writer is listed and checks staff', coalesce(v_bad, '-'), '-');
end $$;

do $$
declare r record; fails text := ''; v_n int;
begin
  select count(*) into v_n from sa_res;
  for r in select msg from sa_fail order by msg loop
    fails := fails || coalesce(r.msg || ' ', '[a failure message had a NULL part] ');
  end loop;
  if v_n is null or v_n < 170 then
    fails := fails || coalesce(format('[only %s probes ran] ', coalesce(v_n, 0)), '[client_assignments_write_scope_regression.sql: the probe count message had a NULL part]');
  end if;
  if fails is distinct from '' then
    raise exception 'client assignments write scope regression FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'client assignments write scope regression PASS (% probes: W, O, S, T, R, H, K, G)', v_n;
end $$;

rollback;

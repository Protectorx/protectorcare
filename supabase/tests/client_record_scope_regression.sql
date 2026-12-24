-- 20261224204700_client_record_scope: a worker reads only the clients they care for, and only staff change a client's
-- record. Readers: staff, office readers, auditors, the client's assigned coordinator, a worker assigned or rostered
-- (is_my_client), and the client's own portal login; the same rule guards client_record_for_caller(). Runs in CI against
-- a database built from migrations; everything is rolled back.
--
-- Pins:
--   R  reads: staff, the viewer and the auditor (also one with an employee record, who is no office reader) read the
--      organisation's live clients; the coordinator reads their
--      client; an assigned worker and a rostered worker read theirs, the rostered one not once the shift is given to
--      someone else; a worker with no link, one whose assignment ended, a coordinator whose assignment ended, a viewer
--      who is also an employee, a partner login, a family login and tenant B read none; the client login reads its
--      own record; a soft-deleted client is read by no one through the data API
--   U  updates: only the manager, the company admin and the platform admin change a client; a worker (theirs or not),
--      the coordinator, the viewer, a partner, the client login and tenant B change nothing; the auditor is stopped by
--      the auditor guard; unfiltered, a worker reaches no client and tenant B's manager only tenant B's
--   I  inserts: only staff add a client, and only to their own organisation
--   W  set_firewall_mode: only staff set a client's conflict firewall
--   F  client_record_for_caller: the same readers (assigned and rostered workers included); a worker for a client
--      they do not care for, an ended assignment, another client's or an ended coordinator, a partner and tenant B
--      are refused
--   J  the worker portal's joins (a worker's own shift, its client's name) still work
--   G  catalogue: the insert and update policies need staff, the read policy carries the care-relationship terms,
--      client_record_for_caller checks _can_read_client, the helper is not anon-executable

begin;

create temp table cr_fail (msg text) on commit drop;
create temp table cr_res (probe text) on commit drop;
create temp table cr_ids (k text primary key, v uuid) on commit drop;
create temp table cr_tok (k text primary key, v text) on commit drop;
grant insert, select, update on cr_fail, cr_res, cr_ids, cr_tok to authenticated, anon;

create function pg_temp.cr(k text) returns uuid language sql stable as $f$ select v from cr_ids where cr_ids.k = $1 $f$;
create function pg_temp.cr_t(k text) returns text language sql stable as $f$ select v from cr_tok where cr_tok.k = $1 $f$;

-- run `p_sql` (one value) as `p_uid` (null: anon) and keep its effect: the value as text, or 'err:<sqlstate>'
create function pg_temp.cr_do(p_uid uuid, p_sql text) returns text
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
create function pg_temp.cr_try(p_uid uuid, p_sql text) returns text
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
    raise exception using errcode = 'P0001', message = 'cr_undo', detail = n::text;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_detail = pg_exception_detail;
    if v_state = 'P0001' and v_msg = 'cr_undo' then v := 'rows:' || v_detail; else v := 'err:' || v_state; end if;
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('request.jwt.claims', null, true);
  return coalesce(v, 'err:<null>');
end $f$;

-- run `p_sql` as `p_uid` (null: anon) and undo it: the refusal's message, or 'no error'
create function pg_temp.cr_msg(p_uid uuid, p_sql text) returns text
language plpgsql as $f$
declare v text; v_msg text;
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
    raise exception using errcode = 'P0001', message = 'cr_undo';
  exception when others then
    get stacked diagnostics v_msg = message_text;
    v := case when v_msg = 'cr_undo' then 'no error' else v_msg end;
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('request.jwt.claims', null, true);
  return coalesce(v, '<null>');
end $f$;

-- run `p_sql` as the owner (triggers on, past RLS) and undo it: 'rows:<n>' or 'err:<sqlstate>'
create function pg_temp.cr_owner(p_sql text) returns text
language plpgsql as $f$
declare n bigint; v text; v_state text; v_msg text; v_detail text;
begin
  begin
    execute p_sql;
    get diagnostics n = row_count;
    raise exception using errcode = 'P0001', message = 'cr_undo', detail = n::text;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_detail = pg_exception_detail;
    if v_state = 'P0001' and v_msg = 'cr_undo' then v := 'rows:' || v_detail; else v := 'err:' || v_state; end if;
  end;
  return coalesce(v, 'err:<null>');
end $f$;

create function pg_temp.cr_expect(p_label text, p_got text, p_expected text) returns void
language plpgsql as $f$
begin
  insert into cr_res values (p_label);
  if p_got is distinct from p_expected then
    insert into cr_fail values (coalesce(format('[%s: got %s, expected %s]', p_label, p_got, p_expected),
                                         '[client_record_scope_regression.sql: a probe message had a NULL part]'));
  end if;
end $f$;

-- fixtures, written as the owner with triggers off
do $$
declare t uuid := gen_random_uuid(); tb uuid := gen_random_uuid(); k text; v_today date := current_date;
begin
  set local session_replication_role = replica;
  insert into cr_ids values ('t', t), ('tb', tb);
  foreach k in array array['c1', 'c2', 'c3', 'c4', 'cb', 'e1', 'e2', 'e3', 'eb', 'ev', 'e4', 'eaud', 's2', 's4'] loop insert into cr_ids values (k, gen_random_uuid()); end loop;
  insert into public.tenants (id, name, slug) values
    (t, 'CR Care', 'cr-' || substr(md5(random()::text), 1, 10)), (tb, 'CR Other', 'cs-' || substr(md5(random()::text), 1, 10));
  foreach k in array array['mgr', 'adm', 'plat', 'viewer', 'aud', 'audemp', 'coord', 'coordold', 'w1', 'w2', 'w3', 'w4', 'wended', 'vemp', 'partner', 'fam', 'cli', 'mgrb', 'wb'] loop
    insert into cr_ids values (k, gen_random_uuid());
    insert into auth.users (id, aud, role, email, created_at, updated_at)
    values (pg_temp.cr(k), 'authenticated', 'authenticated', k || '-' || pg_temp.cr(k) || '@cr.test', now(), now());
    insert into public.profiles (id, tenant_id, full_name)
    values (pg_temp.cr(k), case when k in ('mgrb', 'wb') then tb when k in ('fam', 'cli') then null else t end, k)
    on conflict (id) do update set tenant_id = excluded.tenant_id;
  end loop;
  insert into public.user_roles (user_id, role) values
    (pg_temp.cr('mgr'), 'manager'), (pg_temp.cr('adm'), 'company_admin'), (pg_temp.cr('plat'), 'platform_admin'),
    (pg_temp.cr('viewer'), 'viewer'), (pg_temp.cr('aud'), 'auditor'), (pg_temp.cr('audemp'), 'auditor'),
    (pg_temp.cr('coord'), 'employee'), (pg_temp.cr('coordold'), 'employee'), (pg_temp.cr('w1'), 'employee'), (pg_temp.cr('w2'), 'employee'),
    (pg_temp.cr('w3'), 'employee'), (pg_temp.cr('w4'), 'employee'), (pg_temp.cr('wended'), 'employee'), (pg_temp.cr('vemp'), 'viewer'),
    (pg_temp.cr('partner'), 'partner'), (pg_temp.cr('fam'), 'family'), (pg_temp.cr('cli'), 'client'),
    (pg_temp.cr('mgrb'), 'manager'), (pg_temp.cr('wb'), 'employee');
  insert into public.clients (id, tenant_id, name, address) values
    (pg_temp.cr('c1'), t, 'Ava Client', '1 One St'), (pg_temp.cr('c2'), t, 'Bo Client', '2 Two St'),
    (pg_temp.cr('c3'), t, 'Cy Client', '3 Three St'), (pg_temp.cr('c4'), t, 'Gone Client', '4 Four St'),
    (pg_temp.cr('cb'), tb, 'Other Client', '9 Nine St');
  update public.clients set deleted_at = now() where id = pg_temp.cr('c4');
  update public.clients set user_id = pg_temp.cr('cli') where id = pg_temp.cr('c2');
  insert into public.employees (id, tenant_id, full_name, user_id, is_active) values
    (pg_temp.cr('e1'), t, 'Worker One', pg_temp.cr('w1'), true), (pg_temp.cr('e2'), t, 'Worker Two', pg_temp.cr('w2'), true),
    (pg_temp.cr('e3'), t, 'Worker Three', pg_temp.cr('w3'), true), (pg_temp.cr('eb'), tb, 'Worker B', pg_temp.cr('wb'), true),
    (pg_temp.cr('e4'), t, 'Worker Four', pg_temp.cr('w4'), true), (pg_temp.cr('ev'), t, 'Viewer Worker', pg_temp.cr('vemp'), true),
    -- an auditor with an employee record: not an office reader, so only the auditor term lets them read
    (pg_temp.cr('eaud'), t, 'Auditor Employee', pg_temp.cr('audemp'), true);
  -- an ended assignment of client three
  insert into cr_ids values ('eended', gen_random_uuid());
  insert into public.employees (id, tenant_id, full_name, user_id, is_active) values (pg_temp.cr('eended'), t, 'Worker Ended', pg_temp.cr('wended'), true);
  insert into public.client_assignments (tenant_id, client_id, employee_id, is_active) values (t, pg_temp.cr('c3'), pg_temp.cr('eended'), false);
  -- worker one is assigned to client one; worker two rostered on client two; worker three has no client
  insert into public.client_assignments (tenant_id, client_id, employee_id, is_active) values (t, pg_temp.cr('c1'), pg_temp.cr('e1'), true);
  insert into public.client_shifts (id, tenant_id, client_id, employee_id, shift_date, start_time, end_time, status) values
    (pg_temp.cr('s2'), t, pg_temp.cr('c2'), pg_temp.cr('e2'), v_today, '09:00', '11:00', 'scheduled'),
    -- worker four's shift on client three, which the probes move to another worker
    (pg_temp.cr('s4'), t, pg_temp.cr('c3'), pg_temp.cr('e4'), v_today, '13:00', '15:00', 'scheduled');
  insert into public.coordinator_assignments (tenant_id, user_id, client_id, is_active, start_date) values
    (t, pg_temp.cr('coord'), pg_temp.cr('c1'), true, current_date - 30);
  -- a coordinator whose assignment to client two has ended
  insert into public.coordinator_assignments (tenant_id, user_id, client_id, is_active, start_date, end_date, ended_at)
  values (t, pg_temp.cr('coordold'), pg_temp.cr('c2'), false, current_date - 60, current_date - 10, now() - interval '10 days');
  set local session_replication_role = origin;
end $$;

do $$
declare
  t uuid := pg_temp.cr('t'); c1 uuid := pg_temp.cr('c1'); c2 uuid := pg_temp.cr('c2'); c3 uuid := pg_temp.cr('c3'); who text;
  q_names text := 'select coalesce(string_agg(name, '','' order by name), ''-'') from public.clients where tenant_id = %L';
  q_upd text := 'update public.clients set address = ''Changed'' where id = %L';
  q_rec text := 'select (public.client_record_for_caller(%L))->>''name''';
begin
  -- ---- R ----
  perform pg_temp.cr_expect('R (an auditor with an employee record is not an office reader)',
    pg_temp.cr_do(pg_temp.cr('audemp'), 'select public._worker_scope_office_reader()::text'), 'false');
  foreach who in array array['mgr', 'adm', 'plat', 'viewer', 'aud', 'audemp'] loop
    perform pg_temp.cr_expect('R ' || who || ' reads the organisation''s live clients', pg_temp.cr_do(pg_temp.cr(who), format(q_names, t)), 'Ava Client,Bo Client,Cy Client');
  end loop;
  perform pg_temp.cr_expect('R the coordinator reads their client', pg_temp.cr_do(pg_temp.cr('coord'), format(q_names, t)), 'Ava Client');
  perform pg_temp.cr_expect('R an assigned worker reads their client', pg_temp.cr_do(pg_temp.cr('w1'), format(q_names, t)), 'Ava Client');
  perform pg_temp.cr_expect('R a rostered worker reads their client', pg_temp.cr_do(pg_temp.cr('w2'), format(q_names, t)), 'Bo Client');
  foreach who in array array['w3', 'partner', 'fam', 'mgrb', 'wb', 'wended', 'coordold'] loop
    perform pg_temp.cr_expect('R ' || who || ' reads tenant A''s clients', pg_temp.cr_do(pg_temp.cr(who), format(q_names, t)), '-');
  end loop;
  perform pg_temp.cr_expect('R a viewer who also has an employee record is held to a worker''s scope (none here)',
    pg_temp.cr_do(pg_temp.cr('vemp'), format(q_names, t)), '-');
  perform pg_temp.cr_expect('R a worker rostered on client three reads it', pg_temp.cr_do(pg_temp.cr('w4'), format(q_names, t)), 'Cy Client');
  -- the shift moves to another worker: worker four no longer reads client three
  perform pg_temp.cr_expect('R ... and not once the shift is given to someone else',
    pg_temp.cr_owner(format('do $x$ begin update public.client_shifts set employee_id = %L where id = %L; perform set_config(''request.jwt.claims'', json_build_object(''sub'', %L, ''role'', ''authenticated'')::text, true); set local role authenticated; if (select count(*) from public.clients where id = %L) <> 0 then raise exception ''still read''; end if; reset role; end $x$',
      pg_temp.cr('e2'), pg_temp.cr('s4'), pg_temp.cr('w4'), c3)), 'rows:0');
  perform pg_temp.cr_expect('R the client login reads its own record', pg_temp.cr_do(pg_temp.cr('cli'), 'select coalesce(string_agg(name, '',''), ''-'') from public.clients'), 'Bo Client');
  perform pg_temp.cr_expect('R a soft-deleted client is read by no one through the data API (the manager)',
    pg_temp.cr_do(pg_temp.cr('mgr'), format('select count(*)::text from public.clients where id = %L', pg_temp.cr('c4'))), '0');
  perform pg_temp.cr_expect('R anon reads nothing', pg_temp.cr_do(null, format(q_names, t)), 'err:42501');
  -- ---- U ----
  foreach who in array array['mgr', 'adm', 'plat'] loop
    perform pg_temp.cr_expect('U ' || who || ' changes a client', pg_temp.cr_try(pg_temp.cr(who), format(q_upd, c3)), 'rows:1');
  end loop;
  perform pg_temp.cr_expect('U a worker changes a client they do not care for', pg_temp.cr_try(pg_temp.cr('w1'), format(q_upd, c3)), 'rows:0');
  perform pg_temp.cr_expect('U an assigned worker changes their own client', pg_temp.cr_try(pg_temp.cr('w1'), format(q_upd, c1)), 'rows:0');
  perform pg_temp.cr_expect('U a rostered worker changes their own client', pg_temp.cr_try(pg_temp.cr('w2'), format(q_upd, c2)), 'rows:0');
  foreach who in array array['coord', 'viewer', 'partner', 'w3', 'mgrb', 'wb'] loop
    perform pg_temp.cr_expect('U ' || who || ' changes client one', pg_temp.cr_try(pg_temp.cr(who), format(q_upd, c1)), 'rows:0');
  end loop;
  perform pg_temp.cr_expect('U the client login changes its own record', pg_temp.cr_try(pg_temp.cr('cli'), format(q_upd, c2)), 'rows:0');
  perform pg_temp.cr_expect('U the auditor changes a client (the auditor guard)', pg_temp.cr_try(pg_temp.cr('aud'), format(q_upd, c1)), 'err:42501');
  -- inserts: staff only
  perform pg_temp.cr_expect('I the manager adds a client',
    pg_temp.cr_try(pg_temp.cr('mgr'), format('insert into public.clients (tenant_id, name) values (%L, ''New Client'')', t)), 'rows:1');
  perform pg_temp.cr_expect('I the manager adds a client to tenant B',
    pg_temp.cr_try(pg_temp.cr('mgr'), format('insert into public.clients (tenant_id, name) values (%L, ''New Client'')', pg_temp.cr('tb'))), 'err:42501');
  foreach who in array array['w1', 'coord', 'partner', 'viewer'] loop
    perform pg_temp.cr_expect('I ' || who || ' adds a client',
      pg_temp.cr_try(pg_temp.cr(who), format('insert into public.clients (tenant_id, name) values (%L, ''New Client'')', t)), 'err:42501');
  end loop;
  -- the conflict firewall: staff only
  -- the manager's change is kept: the mode, who set it and the audit row
  perform pg_temp.cr_do(pg_temp.cr('mgr'), format('select public.set_firewall_mode(%L, (select (enum_range(null::public.firewall_mode))[2]))', c1));
  perform pg_temp.cr_expect('W the manager sets a client''s conflict firewall (mode, set by, audit row)',
    (select (c.firewall_mode = (enum_range(null::public.firewall_mode))[2])::text || ',' || (c.firewall_mode_set_by = pg_temp.cr('mgr'))::text
            || ',' || (select count(*) from public.audit_logs a where a.entity_id = c1 and a.action = 'firewall_mode_changed')::text
       from public.clients c where c.id = c1), 'true,true,1');
  foreach who in array array['w1', 'coord', 'partner', 'viewer'] loop
    perform pg_temp.cr_expect('W ' || who || ' sets a client''s conflict firewall',
      pg_temp.cr_try(pg_temp.cr(who), format('select public.set_firewall_mode(%L, (select enum_range(null::public.firewall_mode))[1])', c1)), 'err:42501');
    -- refused before the organisation check, so an id that is no client of theirs gives the same answer
    perform pg_temp.cr_expect('W ' || who || ' sets the firewall of an unknown id',
      pg_temp.cr_try(pg_temp.cr(who), format('select public.set_firewall_mode(%L, (select enum_range(null::public.firewall_mode))[1])', gen_random_uuid())), 'err:42501');
  end loop;
  -- with no filter the read policy is not applied, so these show the update policy's own checks
  perform pg_temp.cr_expect('U a worker''s unfiltered update reaches no client', pg_temp.cr_try(pg_temp.cr('w1'), 'update public.clients set address = ''Changed'''), 'rows:0');
  perform pg_temp.cr_expect('U tenant B''s manager, unfiltered, reaches only tenant B''s clients', pg_temp.cr_try(pg_temp.cr('mgrb'), 'update public.clients set address = ''Changed'''), 'rows:1');
  -- the same attempts kept rather than undone (cr_do), by every non-staff persona: afterwards no address has changed
  foreach who in array array['w1', 'w2', 'coord', 'partner', 'viewer', 'cli', 'vemp'] loop
    perform pg_temp.cr_do(pg_temp.cr(who), 'update public.clients set address = ''Changed''');
  end loop;
  perform pg_temp.cr_expect('U nothing changed after kept attempts by every non-staff persona',
    (select string_agg(address, ',' order by name) from public.clients where tenant_id = t), '1 One St,2 Two St,3 Three St,4 Four St');
  -- ---- F ----
  perform pg_temp.cr_expect('F an assigned worker reads their client''s record', pg_temp.cr_do(pg_temp.cr('w1'), format(q_rec, c1)), 'Ava Client');
  perform pg_temp.cr_expect('F a worker is refused a client they do not care for', pg_temp.cr_do(pg_temp.cr('w1'), format(q_rec, c3)), 'err:42501');
  perform pg_temp.cr_expect('F a worker with no client is refused', pg_temp.cr_do(pg_temp.cr('w3'), format(q_rec, c1)), 'err:42501');
  perform pg_temp.cr_expect('F the coordinator reads their client''s record', pg_temp.cr_do(pg_temp.cr('coord'), format(q_rec, c1)), 'Ava Client');
  perform pg_temp.cr_expect('F the coordinator is refused another client', pg_temp.cr_do(pg_temp.cr('coord'), format(q_rec, c2)), 'err:42501');
  perform pg_temp.cr_expect('F a partner login is refused', pg_temp.cr_do(pg_temp.cr('partner'), format(q_rec, c1)), 'err:42501');
  perform pg_temp.cr_expect('F the viewer reads any client''s record', pg_temp.cr_do(pg_temp.cr('viewer'), format(q_rec, c3)), 'Cy Client');
  perform pg_temp.cr_expect('F the manager reads any client''s record', pg_temp.cr_do(pg_temp.cr('mgr'), format(q_rec, c3)), 'Cy Client');
  perform pg_temp.cr_expect('F tenant B''s manager is refused', pg_temp.cr_do(pg_temp.cr('mgrb'), format(q_rec, c1)), 'err:42501');
  perform pg_temp.cr_expect('F a rostered worker reads their client''s record', pg_temp.cr_do(pg_temp.cr('w2'), format(q_rec, c2)), 'Bo Client');
  perform pg_temp.cr_expect('F an auditor with an employee record reads any client''s record', pg_temp.cr_do(pg_temp.cr('audemp'), format(q_rec, c3)), 'Cy Client');
  perform pg_temp.cr_expect('F a worker whose assignment ended is refused', pg_temp.cr_do(pg_temp.cr('wended'), format(q_rec, c3)), 'err:42501');
  perform pg_temp.cr_expect('F a coordinator whose assignment ended is refused', pg_temp.cr_do(pg_temp.cr('coordold'), format(q_rec, c2)), 'err:42501');
  -- ---- J ----
  perform pg_temp.cr_expect('J the rostered worker''s own shift still shows its client''s name',
    pg_temp.cr_do(pg_temp.cr('w2'), format('select c.name from public.client_shifts s join public.clients c on c.id = s.client_id where s.id = %L', pg_temp.cr('s2'))), 'Bo Client');
end $$;

-- ---- G ----
do $$
begin
  perform pg_temp.cr_expect('G the permissive policies on clients, exactly',
    (select string_agg(policyname || ':' || cmd, ',' order by policyname) from pg_policies
      where schemaname = 'public' and tablename = 'clients' and permissive = 'PERMISSIVE'),
    'Client reads own record:SELECT,clients_delete:DELETE,clients_insert:INSERT,clients_select:SELECT,clients_update:UPDATE');
  perform pg_temp.cr_expect('G each write policy needs staff in the check Postgres applies, with no alternative',
    (select coalesce(string_agg(policyname, ','), '-') from pg_policies where schemaname = 'public' and tablename = 'clients'
      and policyname in ('clients_insert', 'clients_update', 'clients_delete')
      and ((cmd in ('INSERT', 'UPDATE') and coalesce(with_check, qual, '') not like '%is_tenant_staff(auth.uid())%')
           or (cmd in ('UPDATE', 'DELETE') and coalesce(qual, '') not like '%is_tenant_staff(auth.uid())%')
           or (coalesce(qual, '') || ' ' || coalesce(with_check, '')) ~* '\mor\M')), '-');
  perform pg_temp.cr_expect('G the read policies: the client''s own record, and the care-relationship rule',
    (select string_agg(policyname || '=' || (qual like '%is_my_client(id)%' and qual like '%_is_client_coordinator(id)%')::text, ',' order by policyname) from pg_policies
      where schemaname = 'public' and tablename = 'clients' and permissive = 'PERMISSIVE' and cmd in ('SELECT', 'ALL')),
    'Client reads own record=false,clients_select=true');
  perform pg_temp.cr_expect('G client_record_for_caller checks _can_read_client',
    (position('_can_read_client' in pg_get_functiondef('public.client_record_for_caller(uuid)'::regprocedure)) > 0)::text, 'true');
  perform pg_temp.cr_expect('G the helper is not anon-executable', has_function_privilege('anon', 'public._can_read_client(uuid)', 'execute')::text, 'false');
end $$;

do $$
declare r record; fails text := ''; v_n int;
begin
  select count(*) into v_n from cr_res;
  for r in select msg from cr_fail order by msg loop
    fails := fails || coalesce(r.msg || ' ', '[a failure message had a NULL part] ');
  end loop;
  if v_n is null or v_n < 60 then
    fails := fails || coalesce(format('[only %s probes ran] ', coalesce(v_n, 0)), '[client_record_scope_regression.sql: the probe count message had a NULL part]');
  end if;
  if fails is distinct from '' then
    raise exception 'client record scope regression FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'client record scope regression PASS (% probes: R, U, I, W, F, J, G)', v_n;
end $$;

rollback;

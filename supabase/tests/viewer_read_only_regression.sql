-- 20261218110000_viewers_read_only_on_worker_tables: an office viewer (no worker role, no employee record) reads the
-- worker-scoped tables organisation-wide but writes none of them; staff, workers (their own rows) and a viewer who is
-- also a manager or a linked worker write as before. Runs in CI against a database built from migrations; everything
-- is rolled back.
--
-- Pins:
--   R  the viewer still reads every shift, incident, availability row and expense of the organisation
--   U  the viewer cannot change a shift or an incident (refused with an error); the manager and a viewer who is also
--      a manager can
--   I  the viewer cannot add availability, an expense or a shift note for a worker; the manager, the viewer-manager
--      and the worker (their own) can; a viewer linked to an employee record (no worker role) adds their own but not
--      another's; a viewer holding the worker role but no record reads no shifts and adds nothing
--   D  the viewer deletes no availability row or incident; the manager deletes availability
--   K  the other ways in: the viewer cannot delete a client (which would cascade into its shifts, allergies and more)
--      or a client contact (which would clear a clinical profile's EPOA), cannot add or change a client, cannot record
--      an allergy through upsert_client_allergy, and cannot cancel (cancel_profile_change) a queued change request it
--      raised earlier; the manager can do each
--   C  every table whose policies use the worker-scope exemption, and clients and client_contacts, carry the three
--      office_reader_no_* policies

begin;

create temp table vr_fail (msg text) on commit drop;
create temp table vr_res (probe text) on commit drop;
create temp table vr_ids (k text primary key, v uuid) on commit drop;
grant insert, select on vr_fail, vr_res, vr_ids to authenticated;

create function pg_temp.vr(k text) returns uuid language sql stable as $f$ select v from vr_ids where vr_ids.k = $1 $f$;

-- rows `p_sql` (a count) returns when run as `p_uid`, or -1 if it errors
create function pg_temp.vr_count(p_uid uuid, p_sql text) returns bigint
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
create function pg_temp.vr_try(p_uid uuid, p_sql text) returns text
language plpgsql as $f$
declare n bigint; v text; v_state text; v_msg text; v_detail text;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  begin
    execute p_sql;
    get diagnostics n = row_count;
    raise exception using errcode = 'P0001', message = 'vr_undo', detail = n::text;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_detail = pg_exception_detail;
    if v_state = 'P0001' and v_msg = 'vr_undo' then v := 'rows:' || v_detail; else v := 'err:' || v_state; end if;
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('request.jwt.claims', null, true);
  return coalesce(v, 'err:<null>');
end $f$;

create function pg_temp.vr_expect(p_label text, p_got text, p_expected text) returns void
language plpgsql as $f$
begin
  insert into vr_res values (p_label);
  if p_got is distinct from p_expected then
    insert into vr_fail values (coalesce(format('[%s: got %s, expected %s]', p_label, p_got, p_expected),
                                         '[viewer_read_only_regression.sql: a probe message had a NULL part]'));
  end if;
end $f$;

-- fixtures, written as the owner with triggers off
do $$
declare
  t uuid := gen_random_uuid(); c uuid := gen_random_uuid(); k text;
begin
  set local session_replication_role = replica;
  insert into vr_ids values ('t', t), ('c', c);
  insert into public.tenants (id, name, slug) values (t, 'VR Care', 'vr-' || substr(md5(random()::text), 1, 10));
  foreach k in array array['mgr', 'w1', 'viewer', 'vmgr', 'vrow', 'vrole'] loop
    insert into vr_ids values (k, gen_random_uuid());
    insert into auth.users (id, aud, role, email, created_at, updated_at)
    values (pg_temp.vr(k), 'authenticated', 'authenticated', k || '-' || pg_temp.vr(k) || '@vr.test', now(), now());
    insert into public.profiles (id, tenant_id, full_name) values (pg_temp.vr(k), t, k)
    on conflict (id) do update set tenant_id = t;
  end loop;
  insert into public.user_roles (user_id, role) values
    (pg_temp.vr('mgr'), 'manager'), (pg_temp.vr('w1'), 'employee'), (pg_temp.vr('viewer'), 'viewer'),
    (pg_temp.vr('vmgr'), 'viewer'), (pg_temp.vr('vmgr'), 'manager'), (pg_temp.vr('vrow'), 'viewer'),
    (pg_temp.vr('vrole'), 'viewer'), (pg_temp.vr('vrole'), 'employee');

  insert into vr_ids values ('e1', gen_random_uuid()), ('e2', gen_random_uuid()), ('s1', gen_random_uuid()),
                            ('s2', gen_random_uuid()), ('inc', gen_random_uuid()), ('av1', gen_random_uuid()),
                            ('ex1', gen_random_uuid()), ('cc', gen_random_uuid()), ('c2', gen_random_uuid()),
                            ('pcr', gen_random_uuid());
  insert into public.employees (id, tenant_id, full_name, user_id) values
    (pg_temp.vr('e1'), t, 'Worker One', pg_temp.vr('w1')), (pg_temp.vr('e2'), t, 'Viewer Worker', pg_temp.vr('vrow'));
  insert into public.clients (id, tenant_id, name) values (c, t, 'Val Client'), (pg_temp.vr('c2'), t, 'Second Client');
  insert into public.client_contacts (id, tenant_id, client_id, name) values (pg_temp.vr('cc'), t, c, 'Eve Attorney');
  -- the second client has a shift and an allergy, so deleting it would cascade into both
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (t, pg_temp.vr('c2'), pg_temp.vr('e1'), '2026-12-22', '09:00', '10:00', 'scheduled');
  insert into public.client_allergies (tenant_id, client_id, allergen) values (t, pg_temp.vr('c2'), 'Latex');
  -- a queued change to worker one's record that the viewer raised (say, while it was an administrator)
  insert into public.profile_change_requests (id, tenant_id, employee_id, field_section, requested_changes, status,
                                              requested_by, effective_at)
  values (pg_temp.vr('pcr'), t, pg_temp.vr('e1'), 'contact', '{"phone": "0400 000 000"}'::jsonb, 'approved',
          pg_temp.vr('viewer'), now() + interval '2 days');
  insert into public.client_shifts (id, tenant_id, client_id, employee_id, shift_date, start_time, end_time, status) values
    (pg_temp.vr('s1'), t, c, pg_temp.vr('e1'), '2026-12-20', '09:00', '10:00', 'scheduled'),
    (pg_temp.vr('s2'), t, c, pg_temp.vr('e2'), '2026-12-21', '09:00', '10:00', 'scheduled');
  insert into public.incidents (id, tenant_id, client_id, description) values (pg_temp.vr('inc'), t, c, 'A fall in the kitchen.');
  insert into public.worker_availability (id, tenant_id, employee_id, day_of_week, start_time, end_time)
  values (pg_temp.vr('av1'), t, pg_temp.vr('e1'), 2, '09:00', '17:00');
  insert into public.expenses (id, tenant_id, employee_id, description) values (pg_temp.vr('ex1'), t, pg_temp.vr('e1'), 'Parking');
  set local session_replication_role = origin;
end $$;

do $$
declare
  t uuid := pg_temp.vr('t'); c uuid := pg_temp.vr('c'); who text;
  q_avail text := 'insert into public.worker_availability (tenant_id, employee_id, day_of_week, start_time, end_time) values (%L, %L, 3, %L, %L)';
  q_exp text := 'insert into public.expenses (tenant_id, employee_id, description, created_by) values (%L, %L, %L, %L)';
  q_note text := 'insert into public.shift_notes (tenant_id, shift_id, employee_id, client_id, content) values (%L, %L, %L, %L, %L)';
begin
  -- R
  perform pg_temp.vr_expect('R viewer reads shifts', pg_temp.vr_count(pg_temp.vr('viewer'),
    format('select count(*) from public.client_shifts where tenant_id = %L', t))::text, '3');
  perform pg_temp.vr_expect('R viewer reads incidents', pg_temp.vr_count(pg_temp.vr('viewer'),
    format('select count(*) from public.incidents where tenant_id = %L', t))::text, '1');
  perform pg_temp.vr_expect('R viewer reads availability', pg_temp.vr_count(pg_temp.vr('viewer'),
    format('select count(*) from public.worker_availability where tenant_id = %L', t))::text, '1');
  perform pg_temp.vr_expect('R viewer reads expenses', pg_temp.vr_count(pg_temp.vr('viewer'),
    format('select count(*) from public.expenses where tenant_id = %L', t))::text, '1');

  -- U
  foreach who in array array['viewer', 'mgr', 'vmgr'] loop
    perform pg_temp.vr_expect('U ' || who || ' changes worker one''s shift',
      pg_temp.vr_try(pg_temp.vr(who), format('update public.client_shifts set notes = %L where id = %L', 'moved', pg_temp.vr('s1'))),
      case who when 'viewer' then 'err:42501' else 'rows:1' end);
    perform pg_temp.vr_expect('U ' || who || ' changes the incident',
      pg_temp.vr_try(pg_temp.vr(who), format('update public.incidents set description = %L where id = %L', 'A fall in the hall.', pg_temp.vr('inc'))),
      case who when 'viewer' then 'err:42501' else 'rows:1' end);
  end loop;

  -- I
  foreach who in array array['viewer', 'mgr', 'vmgr'] loop
    perform pg_temp.vr_expect('I ' || who || ' adds availability for worker one',
      pg_temp.vr_try(pg_temp.vr(who), format(q_avail, t, pg_temp.vr('e1'), '08:00', '12:00')),
      case who when 'viewer' then 'err:42501' else 'rows:1' end);
    perform pg_temp.vr_expect('I ' || who || ' adds an expense for worker one',
      pg_temp.vr_try(pg_temp.vr(who), format(q_exp, t, pg_temp.vr('e1'), 'Tolls', pg_temp.vr(who))),
      case who when 'viewer' then 'err:42501' else 'rows:1' end);
    perform pg_temp.vr_expect('I ' || who || ' adds a note to worker one''s shift',
      pg_temp.vr_try(pg_temp.vr(who), format(q_note, t, pg_temp.vr('s1'), pg_temp.vr('e1'), c, 'Client was well.')),
      case who when 'viewer' then 'err:42501' else 'rows:1' end);
  end loop;
  perform pg_temp.vr_expect('I worker one adds their own availability',
    pg_temp.vr_try(pg_temp.vr('w1'), format(q_avail, t, pg_temp.vr('e1'), '08:00', '12:00')), 'rows:1');
  perform pg_temp.vr_expect('I the viewer linked to an employee record adds their own availability',
    pg_temp.vr_try(pg_temp.vr('vrow'), format(q_avail, t, pg_temp.vr('e2'), '08:00', '12:00')), 'rows:1');
  perform pg_temp.vr_expect('I the viewer linked to an employee record adds availability for worker one',
    pg_temp.vr_try(pg_temp.vr('vrow'), format(q_avail, t, pg_temp.vr('e1'), '08:00', '12:00')), 'err:42501');
  perform pg_temp.vr_expect('I the viewer with the worker role and no record reads shifts', pg_temp.vr_count(pg_temp.vr('vrole'),
    format('select count(*) from public.client_shifts where tenant_id = %L', t))::text, '0');
  perform pg_temp.vr_expect('I the viewer with the worker role and no record adds availability for worker one',
    pg_temp.vr_try(pg_temp.vr('vrole'), format(q_avail, t, pg_temp.vr('e1'), '08:00', '12:00')), 'err:42501');

  -- D
  perform pg_temp.vr_expect('D viewer deletes worker one''s availability',
    pg_temp.vr_try(pg_temp.vr('viewer'), format('delete from public.worker_availability where id = %L', pg_temp.vr('av1'))), 'rows:0');
  perform pg_temp.vr_expect('D viewer deletes the incident',
    pg_temp.vr_try(pg_temp.vr('viewer'), format('delete from public.incidents where id = %L', pg_temp.vr('inc'))), 'rows:0');
  perform pg_temp.vr_expect('D manager deletes worker one''s availability',
    pg_temp.vr_try(pg_temp.vr('mgr'), format('delete from public.worker_availability where id = %L', pg_temp.vr('av1'))), 'rows:1');

  -- K
  perform pg_temp.vr_expect('K viewer deletes the second client (and with it its shift and allergy)',
    pg_temp.vr_try(pg_temp.vr('viewer'), format('delete from public.clients where id = %L', pg_temp.vr('c2'))), 'rows:0');
  perform pg_temp.vr_expect('K manager deletes the second client',
    pg_temp.vr_try(pg_temp.vr('mgr'), format('delete from public.clients where id = %L', pg_temp.vr('c2'))), 'rows:1');
  perform pg_temp.vr_expect('K viewer deletes the client contact',
    pg_temp.vr_try(pg_temp.vr('viewer'), format('delete from public.client_contacts where id = %L', pg_temp.vr('cc'))), 'rows:0');
  perform pg_temp.vr_expect('K manager deletes the client contact',
    pg_temp.vr_try(pg_temp.vr('mgr'), format('delete from public.client_contacts where id = %L', pg_temp.vr('cc'))), 'rows:1');
  foreach who in array array['viewer', 'mgr'] loop
    perform pg_temp.vr_expect('K ' || who || ' adds a client',
      pg_temp.vr_try(pg_temp.vr(who), format('insert into public.clients (tenant_id, name) values (%L, %L)', t, 'New Client')),
      case who when 'viewer' then 'err:42501' else 'rows:1' end);
    -- (since 20261224204700 clients_update needs staff, so the viewer's update reaches no row rather than failing)
    perform pg_temp.vr_expect('K ' || who || ' renames the client',
      pg_temp.vr_try(pg_temp.vr(who), format('update public.clients set name = %L where id = %L', 'Val C.', c)),
      case who when 'viewer' then 'rows:0' else 'rows:1' end);
    perform pg_temp.vr_expect('K ' || who || ' records an allergy through upsert_client_allergy',
      pg_temp.vr_try(pg_temp.vr(who), format('select public.upsert_client_allergy(%L, %L)', c, 'Peanuts')),
      case who when 'viewer' then 'err:42501' else 'rows:1' end);
    perform pg_temp.vr_expect('K ' || who || ' cancels the queued change request the viewer raised',
      pg_temp.vr_try(pg_temp.vr(who), format('select public.cancel_profile_change(%L, %L)', pg_temp.vr('pcr'), 'not needed')),
      case who when 'viewer' then 'err:P0001' else 'rows:1' end);
  end loop;
end $$;

-- C
do $$
declare v_tables int; v_covered int; v_missing text;
begin
  with scoped as (
    select distinct tablename from pg_policies
     where schemaname = 'public' and strpos(coalesce(qual, '') || coalesce(with_check, ''), '_worker_scope_exempt()') > 0
    union select unnest(array['clients', 'client_contacts'])::name),
  guarded as (
    select tablename from pg_policies
     where schemaname = 'public' and permissive = 'RESTRICTIVE'
       and ((policyname = 'office_reader_no_insert' and cmd = 'INSERT')
         or (policyname = 'office_reader_no_update' and cmd = 'UPDATE')
         or (policyname = 'office_reader_no_delete' and cmd = 'DELETE'))
       and strpos(coalesce(qual, '') || coalesce(with_check, ''), '_worker_scope_office_reader()') > 0
     group by tablename having count(*) = 3)
  select (select count(*) from scoped), (select count(*) from scoped join guarded using (tablename)),
         (select string_agg(tablename, ', ') from scoped where tablename not in (select tablename from guarded))
    into v_tables, v_covered, v_missing;
  insert into vr_res values ('C');
  if v_tables is null or v_tables < 36 or v_covered is distinct from v_tables then
    insert into vr_fail values (coalesce(format('[C %s guarded tables, %s carry all three office_reader_no_* policies; missing: %s]',
                                                v_tables, v_covered, coalesce(v_missing, '-')),
                                         '[viewer_read_only_regression.sql: the C message had a NULL part]'));
  end if;
end $$;

do $$
declare r record; fails text := ''; v_n int;
begin
  select count(*) into v_n from vr_res;
  for r in select msg from vr_fail order by msg loop
    fails := fails || coalesce(r.msg || ' ', '[a failure message had a NULL part] ');
  end loop;
  if v_n is null or v_n < 40 then
    fails := fails || coalesce(format('[only %s probes ran] ', coalesce(v_n, 0)), '[viewer_read_only_regression.sql: the probe count message had a NULL part]');
  end if;
  if fails is distinct from '' then
    raise exception 'viewer read only regression FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'viewer read only regression PASS (% probes: R, U, I, D, K, C)', v_n;
end $$;

rollback;

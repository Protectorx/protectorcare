-- 20261223191700_ndis_register_checks: dated manual checks of workers and providers against the NDIS Commission's
-- compliance and enforcement actions, and the recheck reminder. Runs in CI against a database built from migrations;
-- everything is rolled back.
--
-- Personas: tenant A's company_admin, manager (who is also on the payroll), worker (employee role and row), viewer and
-- auditor; tenant B's company_admin; a platform_admin whose organisation is B; a manager with no organisation; anon.
-- Tenant A is the platform organisation (Protector & Care), because provider subcontractors only ever sit there
-- (tg_business_entities_prtcas_only); if the database already has one, the suite uses it as tenant A.
--
-- Pins:
--   R   record_register_check: office staff of the organisation the worker or provider belongs to record (company_admin,
--       manager); a worker, viewer, auditor, another organisation's admin and anon cannot; future dates, dates before the
--       register, next dates out of range, unknown action types, an unknown kind, a worker id given as a provider, an
--       archived worker, a found record without its kind or detail, and nothing found with action types are refused;
--       a late entry may already be due; nobody checks themselves; a correction supersedes one check of the same
--       worker or provider, once; a record found tells the managers and admins (and only them), but a correction of a
--       check that had already found one does not tell them again
--   A   append-only: no client role writes a row directly; the owner cannot update, delete or truncate one (with or
--       without CASCADE), nor clear a live link; a worker with checks cannot be hard deleted
--   D   demo data: a check of a demo worker is demo data, a real worker's is not; "Clear demo data" removes the demo
--       worker with its checks and leaves the real ones
--   S   reads: staff, viewers and auditors of the organisation; not a worker, another organisation or anon
--   M   reminders: each current check due within 7 days or overdue is reminded once, to its own organisation's managers
--       and admins only; not a corrected check, a worker who has left, or a provider who has exited; a correction that
--       keeps the next date of a check already reminded is not reminded again
--   K   catalogue: RLS on, no permissive write policy, the auditor write block; the definer functions are closed to anon
--       and PUBLIC, the internal ones and the sweep to authenticated; the sweep is scheduled

\set ON_ERROR_STOP on
begin;

create temp table rc_ids (k text primary key, v uuid not null) on commit drop;
create temp table rc_fail (msg text not null) on commit drop;
create temp table rc_res (probe text not null) on commit drop;

create function pg_temp.id(p_k text) returns uuid language sql stable as $$ select v from rc_ids where k = p_k $$;

create function pg_temp.rc(p_who text, p_sql text) returns text language plpgsql as $f$
declare v text; n bigint; v_state text; v_msg text;
begin
  if p_who = 'anon' then
    perform set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
    perform set_config('role', 'anon', true);
  else
    perform set_config('request.jwt.claims', json_build_object('sub', pg_temp.id(p_who), 'role', 'authenticated')::text, true);
    perform set_config('role', 'authenticated', true);
  end if;
  begin
    if lower(ltrim(p_sql)) like 'select%' then
      execute p_sql into v;
      v := 'ok:' || coalesce(v, '');
    else
      execute p_sql;
      get diagnostics n = row_count;
      v := 'rows:' || n;
    end if;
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
  insert into rc_res values (p_label);
  if p_got is null or left(p_got, length(p_prefix)) is distinct from p_prefix then
    insert into rc_fail values (coalesce('[' || p_label || ' expected ' || p_prefix || ', got ' || p_got || ']',
                                         '[register_checks_regression.sql:56 failure (message had a NULL part)]'));
  end if;
end $f$;

-- record_register_check(kind, subject, name, checked_on, result, next_due[, types, infringements, details, supersedes])
create function pg_temp.chk(p_kind text, p_subject text, p_checked text default null, p_result text default 'no_record',
                            p_next text default null, p_extra text default '') returns text language sql as $f$
  select format('select public.record_register_check(%L, %L::uuid, %L, %s, %L, %s%s)::text',
                p_kind, pg_temp.id(p_subject), 'Searched ' || p_subject,
                coalesce(quote_literal(p_checked) || '::date', 'current_date'), p_result,
                coalesce(quote_literal(p_next) || '::date', 'current_date + 90'), p_extra);
$f$;

-- ---- fixtures, written as the owner with triggers off ------------------------------------------------------------
do $$
declare k text; ta uuid; tb uuid := gen_random_uuid();
begin
  set local session_replication_role = replica;
  select t.id into ta from public.tenants t where t.is_platform is true limit 1;
  if ta is null then
    ta := gen_random_uuid();
    insert into public.tenants (id, name, slug, is_platform) values (ta, 'RC Platform', 'rc-a-' || substr(md5(random()::text), 1, 10), true);
  end if;
  insert into rc_ids values ('ta', ta), ('tb', tb);
  insert into public.tenants (id, name, slug) values (tb, 'RC Other', 'rc-b-' || substr(md5(random()::text), 1, 10));
  foreach k in array array['admin_a', 'mgr_a', 'worker_a', 'viewer_a', 'auditor_a', 'admin_b', 'plat', 'loner']
  loop
    insert into rc_ids values (k, gen_random_uuid());
    insert into auth.users (id, aud, role, email, created_at, updated_at)
    values (pg_temp.id(k), 'authenticated', 'authenticated', k || '-' || pg_temp.id(k) || '@rc.test', now(), now());
    insert into public.profiles (id, tenant_id, full_name) values (pg_temp.id(k), null, k)
    on conflict (id) do update set tenant_id = null;
  end loop;
  update public.profiles set tenant_id = ta
   where id in (pg_temp.id('admin_a'), pg_temp.id('mgr_a'), pg_temp.id('worker_a'), pg_temp.id('viewer_a'), pg_temp.id('auditor_a'));
  update public.profiles set tenant_id = tb where id in (pg_temp.id('admin_b'), pg_temp.id('plat'));
  insert into public.user_roles (user_id, role) values
    (pg_temp.id('admin_a'), 'company_admin'), (pg_temp.id('mgr_a'), 'manager'), (pg_temp.id('worker_a'), 'employee'),
    (pg_temp.id('viewer_a'), 'viewer'), (pg_temp.id('auditor_a'), 'auditor'), (pg_temp.id('admin_b'), 'company_admin'),
    (pg_temp.id('plat'), 'platform_admin'), (pg_temp.id('loner'), 'manager');

  insert into rc_ids values ('e1', gen_random_uuid()), ('e2', gen_random_uuid()), ('e3', gen_random_uuid()), ('e_gone', gen_random_uuid()),
                            ('e_mgr', gen_random_uuid()), ('e_demo', gen_random_uuid()),
                            ('e_left', gen_random_uuid()), ('e_b', gen_random_uuid()),
                            ('be_a', gen_random_uuid()), ('be_removed', gen_random_uuid()), ('be_b', gen_random_uuid());
  insert into public.employees (id, tenant_id, full_name, user_id, is_active, is_demo_data) values
    (pg_temp.id('e_mgr'), ta, 'Mona Manager', pg_temp.id('mgr_a'), true, false),
    (pg_temp.id('e_demo'), ta, 'Demi Demo', null, true, true);
  insert into public.employees (id, tenant_id, full_name, user_id, is_active, deleted_at) values
    (pg_temp.id('e1'), ta, 'Wendy Worker', pg_temp.id('worker_a'), true, null),
    (pg_temp.id('e2'), ta, 'Olly Other', null, true, null),
    (pg_temp.id('e3'), ta, 'Una Updated', null, true, null),
    (pg_temp.id('e_gone'), ta, 'Gina Gone', null, true, now() - interval '1 day'),
    (pg_temp.id('e_left'), ta, 'Larry Left', null, false, null),  -- has left: inactive, not archived
    (pg_temp.id('e_b'), tb, 'Bob B', null, true, null);
  insert into public.business_entities (id, tenant_id, entity_type, legal_name, trading_name, status) values
    (pg_temp.id('be_a'), ta, 'provider', 'Acme Supports Pty Ltd', 'Acme Supports', 'active'),
    (pg_temp.id('be_removed'), ta, 'provider', 'Former Partner Pty Ltd', null, 'exited'),  -- has exited
    (pg_temp.id('be_b'), tb, 'provider', 'Other Org Pty Ltd', null, 'active');
  set local session_replication_role = origin;
end $$;

-- ---- R: record a check ----------------------------------------------------------------------------------------------
do $$
declare v text; n int;
begin
  v := pg_temp.rc('admin_a', pg_temp.chk('worker', 'e2'));
  perform pg_temp.expect('R1 company_admin records a worker', v, 'ok:');
  if v like 'ok:%' then insert into rc_ids values ('c1', substr(v, 4)::uuid); end if;
  v := pg_temp.rc('mgr_a', pg_temp.chk('provider', 'be_a'));
  perform pg_temp.expect('R2 manager records a provider', v, 'ok:');
  if v like 'ok:%' then insert into rc_ids values ('c2', substr(v, 4)::uuid); end if;
  perform pg_temp.expect('R3 worker refused', pg_temp.rc('worker_a', pg_temp.chk('worker', 'e2')), 'err:42501');
  perform pg_temp.expect('R4 viewer refused', pg_temp.rc('viewer_a', pg_temp.chk('worker', 'e2')), 'err:42501');
  perform pg_temp.expect('R5 auditor refused', pg_temp.rc('auditor_a', pg_temp.chk('worker', 'e2')), 'err:42501');
  perform pg_temp.expect('R6 another organisation''s worker refused', pg_temp.rc('admin_b', pg_temp.chk('worker', 'e2')), 'err:42704');
  perform pg_temp.expect('R6b another organisation''s provider refused', pg_temp.rc('admin_b', pg_temp.chk('provider', 'be_a')), 'err:42704');
  perform pg_temp.expect('R7 anon refused', pg_temp.rc('anon', pg_temp.chk('worker', 'e2')), 'err:42501');
  perform pg_temp.expect('R7b a manager with no organisation refused', pg_temp.rc('loner', pg_temp.chk('worker', 'e2')), 'err:42704');
  perform pg_temp.expect('R7c a platform_admin of another organisation refused', pg_temp.rc('plat', pg_temp.chk('worker', 'e2')), 'err:42704');
  perform pg_temp.expect('R7d nobody checks themselves', pg_temp.rc('mgr_a', pg_temp.chk('worker', 'e_mgr')), 'err:42501');
  perform pg_temp.expect('R7e another manager checks them', pg_temp.rc('admin_a', pg_temp.chk('worker', 'e_mgr')), 'ok:');
  v := pg_temp.rc('admin_a', pg_temp.chk('worker', 'e_demo'));
  perform pg_temp.expect('D1 a demo worker''s check', v, 'ok:');
  select count(*) into n from public.register_checks where employee_id = pg_temp.id('e_demo') and is_demo_data;
  if n <> 1 then insert into rc_fail values (coalesce('[D1b a demo worker''s check is not demo data: ' || n || ']', '[register_checks_regression.sql:140 failure (message had a NULL part)]')); end if;
  perform pg_temp.expect('R8 a future check refused', pg_temp.rc('admin_a', pg_temp.chk('worker', 'e2', (current_date + 2)::text, 'no_record', (current_date + 90)::text)), 'err:22023');
  perform pg_temp.expect('R9 a check before the register began refused', pg_temp.rc('admin_a', pg_temp.chk('worker', 'e2', '2018-06-30', 'no_record', '2018-09-30')), 'err:22023');
  perform pg_temp.expect('R10b next check the same day refused', pg_temp.rc('admin_a', format('select public.record_register_check(''worker'', %L::uuid, ''Olly Other'', current_date, ''no_record'', current_date)::text', pg_temp.id('e2'))), 'err:22023');
  perform pg_temp.expect('R10c next check over a year away refused', pg_temp.rc('admin_a', format('select public.record_register_check(''worker'', %L::uuid, ''Olly Other'', current_date, ''no_record'', current_date + 367)::text', pg_temp.id('e2'))), 'err:22023');
  perform pg_temp.expect('R11 a record found without its kind refused', pg_temp.rc('admin_a', pg_temp.chk('worker', 'e2', null, 'record_found', null, ', ''{}''::text[], true, ''Banned 2026''')), 'err:23514');
  perform pg_temp.expect('R11b a record found without detail refused', pg_temp.rc('admin_a', pg_temp.chk('worker', 'e2', null, 'record_found', null, ', array[''banning_order''], true, null')), 'err:23514');
  perform pg_temp.expect('R13 an unknown action type refused', pg_temp.rc('admin_a', pg_temp.chk('worker', 'e2', null, 'record_found', null, ', array[''warning_letter''], true, ''x''')), 'err:22023');
  perform pg_temp.expect('R14 nothing found with action types refused', pg_temp.rc('admin_a', pg_temp.chk('worker', 'e2', null, 'no_record', null, ', array[''banning_order'']')), 'err:23514');
  perform pg_temp.expect('R14b an unknown result refused', pg_temp.rc('admin_a', pg_temp.chk('worker', 'e2', null, 'maybe')), 'err:22023');
  perform pg_temp.expect('R15 a provider id given as a worker refused', pg_temp.rc('admin_a', pg_temp.chk('worker', 'be_a')), 'err:42704');
  perform pg_temp.expect('R16 an unknown kind refused', pg_temp.rc('admin_a', pg_temp.chk('client', 'e2')), 'err:22023');
  perform pg_temp.expect('R18 an archived worker refused', pg_temp.rc('admin_a', pg_temp.chk('worker', 'e_gone')), 'err:42704');

  -- R12: a record found: kept with its kinds (de-duplicated, ordered), and the managers and admins are told.
  v := pg_temp.rc('admin_a', format('select public.record_register_check(''provider'', %L::uuid, ''  Acme   Supports '', current_date, ''record_found'', current_date + 30, array[''compliance_notice'', ''banning_order'', ''banning_order''], true, ''Banning order 2026, permanent'')::text', pg_temp.id('be_a')));
  perform pg_temp.expect('R12 a record found is recorded', v, 'ok:');
  select count(*) into n from public.register_checks
   where business_entity_id = pg_temp.id('be_a') and result = 'record_found' and searched_name = 'Acme Supports'
     and action_types = array['banning_order', 'compliance_notice'] and recorded_by = pg_temp.id('admin_a');
  if n <> 1 then insert into rc_fail values (coalesce('[R12b the found record is not stored as given: ' || n || ']', '[register_checks_regression.sql:143 failure (message had a NULL part)]')); end if;
  select count(*) into n from public.notifications
   where tenant_id = pg_temp.id('ta') and title like 'NDIS Commission register: a record was found for Acme Supports%'
     and user_id in (pg_temp.id('admin_a'), pg_temp.id('mgr_a'));
  if n <> 2 then insert into rc_fail values (coalesce('[R12c expected the admin and the manager to be told, got ' || n || ']', '[register_checks_regression.sql:147 failure (message had a NULL part)]')); end if;
  select count(*) into n from public.notifications
   where title like 'NDIS Commission register: a record was found for Acme Supports%'
     and user_id in (pg_temp.id('worker_a'), pg_temp.id('viewer_a'), pg_temp.id('auditor_a'), pg_temp.id('admin_b'), pg_temp.id('plat'), pg_temp.id('loner'));
  if n <> 0 then insert into rc_fail values (coalesce('[R12e someone other than the managers and admins was told: ' || n || ']', '[register_checks_regression.sql:152 failure (message had a NULL part)]')); end if;
  -- Correcting the found record (its details) does not warn again.
  perform pg_temp.expect('R12f a found record corrected', pg_temp.rc('admin_a', format('select public.record_register_check(''provider'', %L::uuid, ''Acme Supports'', current_date, ''record_found'', current_date + 30, array[''banning_order''], true, ''Banning order 2026, permanent, all supports'', %L::uuid)::text',
    pg_temp.id('be_a'), (select r.id from public.register_checks r where r.business_entity_id = pg_temp.id('be_a') and r.result = 'record_found'))), 'ok:');
  select count(*) into n from public.notifications where tenant_id = pg_temp.id('ta') and title like 'NDIS Commission register: a record was found for Acme Supports%';
  if n <> 2 then insert into rc_fail values (coalesce('[R12g a correction warned again: ' || n || ' warnings]', '[register_checks_regression.sql:158 failure (message had a NULL part)]')); end if;
  select count(*) into n from public.notifications where title like 'NDIS Commission register: a record was found%' and user_id = pg_temp.id('admin_b');
  if n <> 0 then insert into rc_fail values ('[R12d another organisation was told]'); end if;

  -- R17: corrections
  v := pg_temp.rc('admin_a', pg_temp.chk('worker', 'e2', null, 'no_record', null, format(', ''{}''::text[], true, ''corrected date'', %L::uuid', pg_temp.id('c1'))));
  perform pg_temp.expect('R17 a correction supersedes', v, 'ok:');
  if v like 'ok:%' then insert into rc_ids values ('c1b', substr(v, 4)::uuid); end if;
  perform pg_temp.expect('R17b a check is corrected only once', pg_temp.rc('admin_a', pg_temp.chk('worker', 'e2', null, 'no_record', null, format(', ''{}''::text[], true, null, %L::uuid', pg_temp.id('c1')))), 'err:22023');
  perform pg_temp.expect('R17c a correction of another subject''s check refused', pg_temp.rc('admin_a', pg_temp.chk('worker', 'e1', null, 'no_record', null, format(', ''{}''::text[], true, null, %L::uuid', pg_temp.id('c2')))), 'err:22023');

  -- R20: a check entered late may already be due again.
  v := pg_temp.rc('admin_a', pg_temp.chk('worker', 'e1', (current_date - 200)::text, 'no_record', (current_date - 110)::text));
  perform pg_temp.expect('R20 a late entry, already due, is recorded', v, 'ok:');
  if v like 'ok:%' then insert into rc_ids values ('c_wendy', substr(v, 4)::uuid); end if;
  perform pg_temp.expect('R20b a departed worker''s overdue check', pg_temp.rc('admin_a', pg_temp.chk('worker', 'e_left', (current_date - 200)::text, 'no_record', (current_date - 110)::text)), 'ok:');
  perform pg_temp.expect('R20c a provider''s overdue check', pg_temp.rc('admin_a', pg_temp.chk('provider', 'be_removed', (current_date - 200)::text, 'no_record', (current_date - 110)::text)), 'ok:');
  -- Una's check was entered with the wrong date (10 days ago, so overdue); the correction gives the real one (20 days
  -- ago) and a next check in 70 days. The correction, not the later-dated original, is what counts.
  v := pg_temp.rc('admin_a', pg_temp.chk('worker', 'e3', (current_date - 10)::text, 'no_record', (current_date - 1)::text));
  perform pg_temp.expect('R21 a wrongly dated check', v, 'ok:');
  if v like 'ok:%' then insert into rc_ids values ('c_una', substr(v, 4)::uuid); end if;
  perform pg_temp.expect('R21b its correction', pg_temp.rc('admin_a', pg_temp.chk('worker', 'e3', (current_date - 20)::text, 'no_record', (current_date + 70)::text,
    format(', ''{}''::text[], true, ''real date'', %L::uuid', pg_temp.id('c_una')))), 'ok:');
  perform pg_temp.expect('R20d another organisation records its own', pg_temp.rc('admin_b', pg_temp.chk('worker', 'e_b', (current_date - 200)::text, 'no_record', (current_date - 110)::text)), 'ok:');
end $$;

-- ---- A: append-only -----------------------------------------------------------------------------------------------
do $$
declare v_clear jsonb; v_demo_left int; v_real_left int; v_real_before int;
begin
  perform pg_temp.expect('A1 direct insert refused', pg_temp.rc('admin_a', format(
    'insert into public.register_checks (tenant_id, subject_kind, employee_id, searched_name, checked_on, result, next_check_due, recorded_by) values (%L, ''worker'', %L, ''x y'', current_date, ''no_record'', current_date + 90, %L)',
    pg_temp.id('ta'), pg_temp.id('e2'), pg_temp.id('admin_a'))), 'err:42501');
  perform pg_temp.expect('A2 direct update refused', pg_temp.rc('admin_a', 'update public.register_checks set details = ''x'''), 'err:42501');
  perform pg_temp.expect('A3 direct delete refused', pg_temp.rc('admin_a', 'delete from public.register_checks'), 'err:42501');
  begin
    update public.register_checks set next_check_due = next_check_due + 30 where id = pg_temp.id('c2');
    insert into rc_fail values ('[A4 the owner moved a next check date]');
  exception when others then
    if sqlerrm not like '%append-only%' then insert into rc_fail values (coalesce('[A4 wrong refusal: ' || sqlerrm || ']', '[register_checks_regression.sql:186 failure (message had a NULL part)]')); end if;
  end;
  begin
    delete from public.register_checks where id = pg_temp.id('c2');
    insert into rc_fail values ('[A5 the owner deleted a check]');
  exception when others then
    if sqlerrm not like '%append-only%' then insert into rc_fail values (coalesce('[A5 wrong refusal: ' || sqlerrm || ']', '[register_checks_regression.sql:192 failure (message had a NULL part)]')); end if;
  end;
  begin
    update public.register_checks set supersedes = null where id = pg_temp.id('c1b');
    insert into rc_fail values ('[A6 the owner un-did a correction]');
  exception when others then
    if sqlerrm not like '%append-only%' then insert into rc_fail values (coalesce('[A6 wrong refusal: ' || sqlerrm || ']', '[register_checks_regression.sql:198 failure (message had a NULL part)]')); end if;
  end;
  -- CASCADE, because a plain TRUNCATE is already stopped by the reminders table's foreign key.
  begin
    truncate public.register_checks cascade;
    insert into rc_fail values ('[A7 the owner truncated the checks]');
  exception when others then
    if sqlerrm not like '%append-only%' then insert into rc_fail values (coalesce('[A7 wrong refusal: ' || sqlerrm || ']', '[register_checks_regression.sql:204 failure (message had a NULL part)]')); end if;
  end;
  perform pg_temp.expect('A8 a manager cannot hard delete a worker with checks', pg_temp.rc('mgr_a', format('delete from public.employees where id = %L', pg_temp.id('e2'))), 'err:');
  begin
    delete from public.employees where id = pg_temp.id('e2');
    insert into rc_fail values ('[A8b a worker with checks was hard deleted]');
  exception when others then
    if sqlerrm not like '%cannot be deleted%' then insert into rc_fail values (coalesce('[A8b wrong refusal: ' || sqlerrm || ']', '[register_checks_regression.sql:213 failure (message had a NULL part)]')); end if;
  end;
  -- "Clear demo data" removes the demo worker and its check, and nothing real (rolled back; results kept in variables).
  select count(*) into v_real_before from public.register_checks where tenant_id = pg_temp.id('ta') and not is_demo_data;
  begin
    v_clear := public.clear_demo_data(pg_temp.id('ta'), pg_temp.id('admin_a'));
    select count(*) into v_demo_left from public.register_checks where employee_id = pg_temp.id('e_demo');
    select count(*) into v_real_left from public.register_checks where tenant_id = pg_temp.id('ta') and not is_demo_data;
    raise exception 'rc_undo';
  exception when others then
    if sqlerrm <> 'rc_undo' then v_clear := jsonb_build_object('error', sqlerrm); end if;
  end;
  if v_clear->>'success' is distinct from 'true' or v_demo_left is distinct from 0 or v_real_left is distinct from v_real_before then
    insert into rc_fail values (coalesce('[D2 clearing demo data: ' || v_clear::text || ', demo checks left ' || v_demo_left || ', real ' || v_real_left || ' of ' || v_real_before || ']',
                                         '[register_checks_regression.sql:227 failure (message had a NULL part)]'));
  end if;
  insert into rc_res values ('A4'), ('A5'), ('A6'), ('A7'), ('A8b'), ('D2');
end $$;

-- ---- S: reads -----------------------------------------------------------------------------------------------------
do $$
declare n_a int;
begin
  select count(*) into n_a from public.register_checks where tenant_id = pg_temp.id('ta');
  perform pg_temp.expect('S1 company_admin reads them', pg_temp.rc('admin_a', 'select count(*) from public.register_checks'), 'ok:' || n_a);
  perform pg_temp.expect('S2 manager reads them', pg_temp.rc('mgr_a', 'select count(*) from public.register_checks'), 'ok:' || n_a);
  perform pg_temp.expect('S3 viewer reads them', pg_temp.rc('viewer_a', 'select count(*) from public.register_checks'), 'ok:' || n_a);
  perform pg_temp.expect('S4 auditor reads them', pg_temp.rc('auditor_a', 'select count(*) from public.register_checks'), 'ok:' || n_a);
  perform pg_temp.expect('S5 a worker reads none, not even their own', pg_temp.rc('worker_a', 'select count(*) from public.register_checks'), 'ok:0');
  perform pg_temp.expect('S6 another organisation reads only its own', pg_temp.rc('admin_b', 'select count(*) from public.register_checks'), 'ok:1');
  perform pg_temp.expect('S7 anon reads nothing', pg_temp.rc('anon', 'select count(*) from public.register_checks'), 'err:42501');
  if n_a < 10 then insert into rc_fail values (coalesce('[S0 expected at least 10 checks of tenant A, found ' || n_a || ']', '[register_checks_regression.sql:225 failure (message had a NULL part)]')); end if;
end $$;

-- ---- M: reminders -------------------------------------------------------------------------------------------------
do $$
declare n int; v_sent int;
begin
  perform pg_temp.expect('M0 a client cannot run the sweep', pg_temp.rc('admin_a', 'select public.remind_register_rechecks()::text'), 'err:42501');

  v_sent := public.remind_register_rechecks();
  -- Due now: Wendy (tenant A, overdue) and Bob (tenant B, overdue). Not Olly (corrected check, next in 90 days), not
  -- Una (her overdue check was corrected), not Acme (next in 30 days), not Larry (left), not the former partner (removed).
  select count(*) into n from public.register_check_reminders r join public.register_checks c on c.id = r.check_id
   where c.tenant_id in (pg_temp.id('ta'), pg_temp.id('tb'));
  if n <> 2 then insert into rc_fail values (coalesce('[M1 expected 2 reminders, got ' || n || ']', '[register_checks_regression.sql:241 failure (message had a NULL part)]')); end if;
  select count(*) into n from public.notifications
   where tenant_id = pg_temp.id('ta') and title = 'NDIS Commission register recheck due: Wendy Worker'
     and user_id in (pg_temp.id('admin_a'), pg_temp.id('mgr_a'));
  if n <> 2 then insert into rc_fail values (coalesce('[M2 Wendy''s recheck reached ' || n || ' of tenant A''s 2 managers and admins]', '[register_checks_regression.sql:245 failure (message had a NULL part)]')); end if;
  select count(*) into n from public.notifications where title like 'NDIS Commission register recheck due:%' and user_id = pg_temp.id('admin_b')
     and title <> 'NDIS Commission register recheck due: Bob B';
  if n <> 0 then insert into rc_fail values ('[M3 tenant B was told about tenant A''s worker]'); end if;
  select count(*) into n from public.notifications where title = 'NDIS Commission register recheck due: Bob B' and user_id = pg_temp.id('admin_b');
  if n <> 1 then insert into rc_fail values (coalesce('[M3b tenant B''s admin was not told about Bob: ' || n || ']', '[register_checks_regression.sql:251 failure (message had a NULL part)]')); end if;
  select count(*) into n from public.notifications where title like 'NDIS Commission register recheck due: %'
     and (title like '%Larry%' or title like '%Former Partner%' or title like '%Olly%' or title like '%Acme%' or title like '%Una%');
  if n <> 0 then insert into rc_fail values (coalesce('[M4 reminders went out for checks not due or no longer wanted: ' || n || ']', '[register_checks_regression.sql:254 failure (message had a NULL part)]')); end if;
  select count(*) into n from public.notifications where title = 'NDIS Commission register recheck due: Wendy Worker'
     and user_id in (pg_temp.id('worker_a'), pg_temp.id('viewer_a'), pg_temp.id('auditor_a'), pg_temp.id('plat'), pg_temp.id('loner'));
  if n <> 0 then insert into rc_fail values (coalesce('[M2b someone other than the managers and admins was reminded: ' || n || ']', '[register_checks_regression.sql:258 failure (message had a NULL part)]')); end if;
  -- A correction of Wendy's reminded check that keeps its next date is not reminded again.
  perform pg_temp.expect('M6 a reminded check corrected', pg_temp.rc('admin_a', pg_temp.chk('worker', 'e1', (current_date - 200)::text, 'no_record', (current_date - 110)::text,
    format(', ''{}''::text[], true, ''name spelling'', %L::uuid', pg_temp.id('c_wendy')))), 'ok:');
  -- Once only.
  v_sent := public.remind_register_rechecks();
  if v_sent <> 0 then insert into rc_fail values (coalesce('[M5 the sweep reminded again: ' || v_sent || ']', '[register_checks_regression.sql:265 failure (message had a NULL part)]')); end if;
  insert into rc_res values ('M1'), ('M2'), ('M2b'), ('M3'), ('M4'), ('M5');
end $$;

-- ---- K: catalogue -------------------------------------------------------------------------------------------------
do $$
declare v_txt text; f text;
begin
  select string_agg(c.relname, ', ') into v_txt from pg_class c join pg_namespace s on s.oid = c.relnamespace
   where s.nspname = 'public' and c.relname in ('register_checks', 'register_check_reminders')
     and (not c.relrowsecurity or not exists (select 1 from pg_trigger t where t.tgrelid = c.oid and t.tgname = 'trg_auditor_read_only'));
  if v_txt is not null then insert into rc_fail values (coalesce('[K1 without RLS or the auditor block: ' || v_txt || ']', '[register_checks_regression.sql:268 failure (message had a NULL part)]')); end if;
  select string_agg(tablename || '.' || policyname, ', ') into v_txt from pg_policies
   where schemaname = 'public' and tablename in ('register_checks', 'register_check_reminders')
     and permissive = 'PERMISSIVE' and cmd in ('INSERT', 'UPDATE', 'DELETE', 'ALL');
  if v_txt is not null then insert into rc_fail values (coalesce('[K2 permissive write policies: ' || v_txt || ']', '[register_checks_regression.sql:272 failure (message had a NULL part)]')); end if;
  foreach f in array array['public.record_register_check(text,uuid,text,date,text,date,text[],boolean,text,uuid,text,boolean)',   -- C18 added the register and in-force arguments
                           'public.remind_register_rechecks()', 'public._register_checks_current()']
  loop
    if has_function_privilege('anon', f, 'EXECUTE') then insert into rc_fail values (coalesce('[K3 anon can run ' || f || ']', '[register_checks_regression.sql:276 failure (message had a NULL part)]')); end if;
    if exists (select 1 from aclexplode(coalesce((select proacl from pg_proc where oid = f::regprocedure), acldefault('f', 0::oid)))
                where grantee = 0 and privilege_type = 'EXECUTE') then
      insert into rc_fail values (coalesce('[K3 PUBLIC can run ' || f || ']', '[register_checks_regression.sql:279 failure (message had a NULL part)]'));
    end if;
  end loop;
  foreach f in array array['public.remind_register_rechecks()', 'public._register_checks_current()']
  loop
    if has_function_privilege('authenticated', f, 'EXECUTE') then insert into rc_fail values (coalesce('[K4 authenticated can run ' || f || ']', '[register_checks_regression.sql:284 failure (message had a NULL part)]')); end if;
  end loop;
  if not exists (select 1 from cron.job where jobname = 'register-recheck-reminders' and command like '%remind_register_rechecks%') then
    insert into rc_fail values ('[K5 the reminder sweep is not scheduled]');
  end if;
  insert into rc_res values ('K1'), ('K2'), ('K3'), ('K4'), ('K5');
end $$;

do $$
declare fails text := ''; r record; n int;
begin
  for r in select msg from rc_fail loop
    fails := fails || coalesce(r.msg || ' ', '[register_checks_regression.sql:296 failure (message had a NULL part)]');
  end loop;
  select count(*) into n from rc_res;
  if n < 60 then
    fails := fails || coalesce('[only ' || n || ' probes ran]', '[register_checks_regression.sql:300 failure (message had a NULL part)]');
  end if;
  if fails is distinct from '' then
    raise exception 'register checks regression FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'register checks regression PASS (% probes)', n;
end $$;

rollback;

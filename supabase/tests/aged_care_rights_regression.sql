-- 20261223140400_aged_care_statement_of_rights: the Statement of Rights record (Aged Care Rules 2025 s 155-15) and the
-- organisation's aged care registration categories. Runs in CI against a database built from migrations; everything
-- is rolled back.
--
-- Personas: tenant A's company_admin, manager, worker (employee role and row), viewer and auditor; tenant B's
-- company_admin; a platform_admin; anon. Portal logins (tenant-less, as portal invites leave them): the participant of
-- A's aged care client, a full-access family contact recorded as their guardian (legal nominee), a full-access family
-- contact who is not a nominee, a care-only family contact, and the participant of A's NDIS client.
--
-- Pins:
--   R   record_aged_care_rights: office staff of the client's organisation record (company_admin, manager); a worker,
--       a viewer, an auditor, another organisation's admin and anon cannot; NDIS clients, future dates, dates before
--       the Statement was in force, in-app values, unknown versions, an empty record and an unnamed receiver are
--       refused; a correction supersedes one record of the same client, once
--   A   append-only: no client role inserts, updates or deletes a row directly; the owner cannot update, delete or
--       truncate either (triggers), nor clear a link whose row still exists; a client with records cannot be hard
--       deleted (by a manager through the data API or by the owner); removing a nominee contact clears the link only
--   D   demo data: a record of a demo client is demo data, a real client's is not; "Clear demo data" removes the demo
--       client with its records and leaves the real ones
--   S   reads: staff, the viewer and the auditor see their organisation's records; a worker, another organisation, a
--       portal login and anon do not
--   P   portal: the participant and their recorded guardian acknowledge in the app (once per version, the version in
--       force, never one added ahead of its start); a full-access family contact whose nominee record has ended, an
--       NDIS plan nominee, a care-only contact, an NDIS participant, the contact of an archived client and staff
--       cannot; staff cannot supersede an in-app acknowledgement; what each is shown
--   C   registration categories: a company_admin sets their own organisation's, only once it is declared registered
--       for aged care; unknown categories, a reversed period and other organisations are refused; a manager, worker
--       and viewer cannot; a platform_admin sets any; reads are organisation-wide and no further; no direct writes
--   K   catalogue: RLS on, no permissive write policy, the auditor write block on all three tables; the definer
--       functions are closed to anon and PUBLIC, the internal ones to authenticated too

\set ON_ERROR_STOP on
begin;

create temp table acr_ids (k text primary key, v uuid not null) on commit drop;
create temp table acr_fail (msg text not null) on commit drop;
create temp table acr_res (probe text not null) on commit drop;
grant select on acr_ids to authenticated, anon;

create function pg_temp.id(p_k text) returns uuid language sql stable as $$ select v from acr_ids where k = p_k $$;

-- Runs one statement as a login (or anon), keeping its effects. A SELECT returns 'ok:<first column>', anything else
-- 'rows:<n>'; a failure 'err:<sqlstate>:<message>'.
create function pg_temp.acr(p_who text, p_sql text) returns text language plpgsql as $f$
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

-- Records a failure unless the probe's result starts with the expected prefix.
create function pg_temp.expect(p_label text, p_got text, p_prefix text) returns void language plpgsql as $f$
begin
  insert into acr_res values (p_label);
  if p_got is null or left(p_got, length(p_prefix)) is distinct from p_prefix then
    insert into acr_fail values (coalesce('[' || p_label || ' expected ' || p_prefix || ', got ' || p_got || ']',
                                          '[aged_care_rights_regression.sql:58 failure (message had a NULL part)]'));
  end if;
end $f$;

-- A call to record_aged_care_rights for a client, with the usual "copy given and explained, signed by the person".
create function pg_temp.rec(p_client text, p_given_on text default null, p_extra text default '') returns text language sql as $f$
  select format('select public.record_aged_care_rights(%L::uuid, %s, true, ''printed'', true, ''in_person'', ''signed'', ''self''%s)::text',
                pg_temp.id(p_client), coalesce(quote_literal(p_given_on) || '::date', 'current_date'), p_extra);
$f$;

-- ---- fixtures, written as the owner with triggers off ------------------------------------------------------------
do $$
declare k text; ta uuid := gen_random_uuid(); tb uuid := gen_random_uuid();
begin
  set local session_replication_role = replica;
  insert into acr_ids values ('ta', ta), ('tb', tb);
  insert into public.tenants (id, name, slug) values
    (ta, 'ACR Home Care', 'acr-a-' || substr(md5(random()::text), 1, 10)),
    (tb, 'ACR Other', 'acr-b-' || substr(md5(random()::text), 1, 10));
  foreach k in array array['admin_a', 'mgr_a', 'worker_a', 'viewer_a', 'auditor_a', 'admin_b', 'plat',
                            'pu', 'fam_nom', 'fam_full', 'fam_care', 'fam_ndis', 'pn']
  loop
    insert into acr_ids values (k, gen_random_uuid());
    insert into auth.users (id, aud, role, email, created_at, updated_at)
    values (pg_temp.id(k), 'authenticated', 'authenticated', k || '-' || pg_temp.id(k) || '@acr.test', now(), now());
    insert into public.profiles (id, tenant_id, full_name) values (pg_temp.id(k), null, k)
    on conflict (id) do update set tenant_id = null;
  end loop;
  update public.profiles set tenant_id = ta
   where id in (pg_temp.id('admin_a'), pg_temp.id('mgr_a'), pg_temp.id('worker_a'), pg_temp.id('viewer_a'), pg_temp.id('auditor_a'));
  update public.profiles set tenant_id = tb where id in (pg_temp.id('admin_b'), pg_temp.id('plat'));
  insert into public.user_roles (user_id, role) values
    (pg_temp.id('admin_a'), 'company_admin'), (pg_temp.id('mgr_a'), 'manager'), (pg_temp.id('worker_a'), 'employee'),
    (pg_temp.id('viewer_a'), 'viewer'), (pg_temp.id('auditor_a'), 'auditor'), (pg_temp.id('admin_b'), 'company_admin'),
    (pg_temp.id('plat'), 'platform_admin');
  insert into public.employees (tenant_id, full_name, user_id) values (ta, 'ACR Worker', pg_temp.id('worker_a'));

  insert into acr_ids values ('ca', gen_random_uuid()), ('cn', gen_random_uuid()), ('cb', gen_random_uuid()), ('ca2', gen_random_uuid()),
                            ('cd', gen_random_uuid());
  insert into public.clients (id, tenant_id, name, segment, status, is_demo_data) values
    (pg_temp.id('cd'), ta, 'Dora Demo', 'aged_care', 'active', true);
  insert into public.clients (id, tenant_id, name, segment, status, user_id) values
    (pg_temp.id('ca'), ta, 'Alma Aged', 'aged_care', 'active', pg_temp.id('pu')),
    (pg_temp.id('ca2'), ta, 'Bert Aged', 'aged_care', 'active', null),
    (pg_temp.id('cn'), ta, 'Nora Ndis', 'ndis', 'active', pg_temp.id('pn')),
    (pg_temp.id('cb'), tb, 'Other Aged', 'aged_care', 'active', null);

  insert into acr_ids values ('f_nom', gen_random_uuid()), ('f_full', gen_random_uuid()), ('f_care', gen_random_uuid()), ('nom', gen_random_uuid()),
                            ('f_ndis', gen_random_uuid());
  insert into public.family_portal_users (id, tenant_id, client_id, name, email, relationship, user_id, is_active, access_scope, access_scope_set_at)
  values (pg_temp.id('f_nom'), ta, pg_temp.id('ca'), 'Gail Guardian', 'gail@acr.test', 'Daughter', pg_temp.id('fam_nom'), true, 'full', now()),
         (pg_temp.id('f_full'), ta, pg_temp.id('ca'), 'Fred Full', 'fred@acr.test', 'Son', pg_temp.id('fam_full'), true, 'full', now()),
         (pg_temp.id('f_care'), ta, pg_temp.id('ca'), 'Cara Care', 'cara@acr.test', 'Niece', pg_temp.id('fam_care'), true, 'care', now()),
         (pg_temp.id('f_ndis'), ta, pg_temp.id('ca'), 'Nell Nominee', 'nell@acr.test', 'Sister', pg_temp.id('fam_ndis'), true, 'full', now());
  insert into public.participant_legal_nominees (id, tenant_id, client_id, family_id, nominee_type, legal_name, evidence_note, marked_by)
  values (pg_temp.id('nom'), ta, pg_temp.id('ca'), pg_temp.id('f_nom'), 'guardian', 'Gail Margaret Guardian', 'Guardianship order seen', pg_temp.id('admin_a'));
  -- Fred was recorded as guardian once; it has ended. Nell is an NDIS plan nominee, which is not an aged care role.
  insert into public.participant_legal_nominees (tenant_id, client_id, family_id, nominee_type, legal_name, evidence_note, marked_by, ended_at, ended_by, end_reason)
  values (ta, pg_temp.id('ca'), pg_temp.id('f_full'), 'guardian', 'Fred Full', 'Order seen', pg_temp.id('admin_a'), now() - interval '1 day', pg_temp.id('admin_a'), 'Order revoked');
  insert into public.participant_legal_nominees (tenant_id, client_id, family_id, nominee_type, legal_name, evidence_note, marked_by)
  values (ta, pg_temp.id('ca'), pg_temp.id('f_ndis'), 'ndis_plan_nominee', 'Nell Nominee', 'NDIA letter', pg_temp.id('admin_a'));
  -- A version added ahead of its start must not be shown, acknowledged or picked by default.
  insert into public.aged_care_rights_statement_versions (version, title, in_force_from, source_url, source_note)
  values ('aca2099-test', 'Future test version', date '2099-01-01', 'https://example.test', 'test only');
  -- SET LOCAL lasts to the end of the transaction: triggers back on for everything below.
  set local session_replication_role = origin;
end $$;

-- ---- R: staff record it -------------------------------------------------------------------------------------------
do $$
declare v text; r1 uuid; r2 uuid; n int;
begin
  v := pg_temp.acr('admin_a', pg_temp.rec('ca', '2026-12-01'));
  perform pg_temp.expect('R1 company_admin records', v, 'ok:');
  if v like 'ok:%' then insert into acr_ids values ('r1', substr(v, 4)::uuid); end if;
  perform pg_temp.expect('R2 manager records', pg_temp.acr('mgr_a', pg_temp.rec('ca2', '2026-12-02')), 'ok:');
  perform pg_temp.expect('R3 worker refused', pg_temp.acr('worker_a', pg_temp.rec('ca')), 'err:42501');
  perform pg_temp.expect('R4 viewer refused', pg_temp.acr('viewer_a', pg_temp.rec('ca')), 'err:42501');
  perform pg_temp.expect('R5 auditor refused', pg_temp.acr('auditor_a', pg_temp.rec('ca')), 'err:42501');
  perform pg_temp.expect('R6 another organisation refused', pg_temp.acr('admin_b', pg_temp.rec('ca')), 'err:42704');
  perform pg_temp.expect('R7 NDIS client refused', pg_temp.acr('admin_a', pg_temp.rec('cn')), 'err:22023');
  perform pg_temp.expect('R8 future date refused', pg_temp.acr('admin_a', pg_temp.rec('ca', (current_date + 2)::text)), 'err:22023');
  perform pg_temp.expect('R9 date before the Statement refused', pg_temp.acr('admin_a', pg_temp.rec('ca', '2025-10-31')), 'err:22023');
  perform pg_temp.expect('R10 in-app acknowledgement refused',
    pg_temp.acr('admin_a', format('select public.record_aged_care_rights(%L::uuid, current_date, true, ''printed'', true, ''in_person'', ''in_app'', ''self'')::text', pg_temp.id('ca'))), 'err:22023');
  perform pg_temp.expect('R10b in-app copy refused',
    pg_temp.acr('admin_a', format('select public.record_aged_care_rights(%L::uuid, current_date, true, ''in_app'', true, ''in_person'', ''signed'', ''self'')::text', pg_temp.id('ca'))), 'err:22023');
  perform pg_temp.expect('R11 nothing given and nothing explained refused',
    pg_temp.acr('admin_a', format('select public.record_aged_care_rights(%L::uuid, current_date, false, null, false, null, ''none'', ''self'')::text', pg_temp.id('ca'))), 'err:23514');
  perform pg_temp.expect('R12 a supporter without a name refused',
    pg_temp.acr('admin_a', format('select public.record_aged_care_rights(%L::uuid, current_date, true, ''printed'', true, ''phone'', ''verbal'', ''supporter'')::text', pg_temp.id('ca'))), 'err:23514');
  v := pg_temp.acr('admin_a', format('select public.record_aged_care_rights(%L::uuid, current_date, false, null, true, ''phone'', ''verbal'', ''supporter'', ''  Sam   Supporter '', ''Friend'')::text', pg_temp.id('ca')));
  perform pg_temp.expect('R12b a supporter with a name accepted', v, 'ok:');
  if v like 'ok:%' then insert into acr_ids values ('r12b', substr(v, 4)::uuid); end if;
  select count(*) into n from public.aged_care_rights_records where client_id = pg_temp.id('ca') and received_by_name = 'Sam Supporter';
  if n <> 1 then insert into acr_fail values (coalesce('[R12c the receiver''s name was not tidied: ' || n || ' rows]', '[aged_care_rights_regression.sql:150 failure (message had a NULL part)]')); end if;
  v := pg_temp.acr('admin_a', pg_temp.rec('ca', '2026-12-01', format(', null, null, null, ''corrected the format'', %L::uuid', pg_temp.id('r1'))));
  perform pg_temp.expect('R13 a correction supersedes', v, 'ok:');
  if v like 'ok:%' then insert into acr_ids values ('r13', substr(v, 4)::uuid); end if;
  perform pg_temp.expect('R13b a record is corrected only once', pg_temp.acr('admin_a', pg_temp.rec('ca', '2026-12-01', format(', null, null, null, null, %L::uuid', pg_temp.id('r1')))), 'err:22023');
  -- (a record nobody has corrected yet, so only the same-client rule can refuse it)
  perform pg_temp.expect('R14 a correction of another client''s record refused', pg_temp.acr('admin_a', pg_temp.rec('ca2', '2026-12-01', format(', null, null, null, null, %L::uuid', pg_temp.id('r12b')))), 'err:22023');
  perform pg_temp.expect('R15 an unknown version refused', pg_temp.acr('admin_a', pg_temp.rec('ca', null, ', null, null, null, null, null, ''no-such-version''')), 'err:22023');
  perform pg_temp.expect('R16 anon cannot run it', pg_temp.acr('anon', pg_temp.rec('ca')), 'err:42501');
  perform pg_temp.expect('R19 another organisation records its own client', pg_temp.acr('admin_b', pg_temp.rec('cb')), 'ok:');
  perform pg_temp.expect('D1 a demo client''s record', pg_temp.acr('admin_a', pg_temp.rec('cd')), 'ok:');
  select count(*) into n from public.aged_care_rights_records where client_id = pg_temp.id('cd') and is_demo_data;
  if n <> 1 then insert into acr_fail values (coalesce('[D1b a demo client''s record is not demo data: ' || n || ']', '[aged_care_rights_regression.sql:175 failure (message had a NULL part)]')); end if;
  select count(*) into n from public.aged_care_rights_records where id = pg_temp.id('r1') and not is_demo_data;
  if n <> 1 then insert into acr_fail values ('[D1c a real client''s record is marked as demo data]'); end if;
  -- No version named: the one in force on the day, never the future one.
  select count(*) into n from public.aged_care_rights_records where id = pg_temp.id('r1') and statement_version = 'aca2024-s23';
  if n <> 1 then insert into acr_fail values ('[R20 a record without a named version did not take the one in force]'); end if;
  perform pg_temp.expect('R21 a version not yet in force refused', pg_temp.acr('admin_a', pg_temp.rec('ca', null, ', null, null, null, null, null, ''aca2099-test''')), 'err:22023');
  -- The row says who entered it, from the staff path.
  select count(*) into n from public.aged_care_rights_records
   where id = pg_temp.id('r1') and recorded_by = pg_temp.id('admin_a') and source = 'staff' and tenant_id = pg_temp.id('ta');
  if n <> 1 then insert into acr_fail values ('[R17 the record does not name its staff author and organisation]'); end if;
end $$;

-- ---- A: append-only -----------------------------------------------------------------------------------------------
do $$
declare n int; v_clear jsonb; v_demo_left int; v_real_left int; v_real_before int;
begin
  select count(*) into v_real_before from public.aged_care_rights_records where tenant_id = pg_temp.id('ta') and not is_demo_data;
  perform pg_temp.expect('A1 direct insert refused', pg_temp.acr('admin_a', format(
    'insert into public.aged_care_rights_records (tenant_id, client_id, statement_version, given_on, copy_given, copy_format, explained, explained_how, acknowledgement, received_by, source, recorded_by) values (%L, %L, ''aca2024-s23'', current_date, true, ''printed'', true, ''in_person'', ''signed'', ''self'', ''staff'', %L)',
    pg_temp.id('ta'), pg_temp.id('ca'), pg_temp.id('admin_a'))), 'err:42501');
  perform pg_temp.expect('A2 direct update refused', pg_temp.acr('admin_a', 'update public.aged_care_rights_records set notes = ''x'''), 'err:42501');
  perform pg_temp.expect('A3 direct delete refused', pg_temp.acr('admin_a', 'delete from public.aged_care_rights_records'), 'err:42501');
  perform pg_temp.expect('A3b portal login cannot insert', pg_temp.acr('pu', format(
    'insert into public.aged_care_rights_records (tenant_id, client_id, statement_version, given_on, copy_given, copy_format, explained, explained_how, acknowledgement, received_by, source, recorded_by) values (%L, %L, ''aca2024-s23'', current_date, true, ''in_app'', false, null, ''in_app'', ''self'', ''portal'', %L)',
    pg_temp.id('ta'), pg_temp.id('ca'), pg_temp.id('pu'))), 'err:42501');

  -- The owner (the service role's path) cannot rewrite or remove evidence either.
  begin
    update public.aged_care_rights_records set given_on = '2026-11-15' where id = pg_temp.id('r1');
    insert into acr_fail values ('[A4 the owner rewrote a record]');
  exception when others then
    if sqlerrm not like '%append-only%' then insert into acr_fail values (coalesce('[A4 wrong refusal: ' || sqlerrm || ']', '[aged_care_rights_regression.sql:186 failure (message had a NULL part)]')); end if;
  end;
  begin
    delete from public.aged_care_rights_records where id = pg_temp.id('r1');
    insert into acr_fail values ('[A5 the owner deleted a record]');
  exception when others then
    if sqlerrm not like '%append-only%' then insert into acr_fail values (coalesce('[A5 wrong refusal: ' || sqlerrm || ']', '[aged_care_rights_regression.sql:192 failure (message had a NULL part)]')); end if;
  end;
  insert into acr_res values ('A4'), ('A5');

  -- A client with records cannot be hard deleted: not by a manager through the data API, not by the owner.
  perform pg_temp.expect('A6 a manager cannot hard delete a client with records', pg_temp.acr('mgr_a', format('delete from public.clients where id = %L', pg_temp.id('ca2'))), 'err:P0001:aged_care_rights_records is append-only');
  begin
    delete from public.clients where id = pg_temp.id('ca2');
    insert into acr_fail values ('[A6b the owner hard deleted a client and its records]');
  exception when others then
    if sqlerrm not like '%cannot be deleted%' then insert into acr_fail values (coalesce('[A6b wrong refusal: ' || sqlerrm || ']', '[aged_care_rights_regression.sql:214 failure (message had a NULL part)]')); end if;
  end;
  insert into acr_res values ('A6b');
  -- "Clear demo data" removes the demo client and its record, and nothing real (rolled back; results kept in variables).
  begin
    v_clear := public.clear_demo_data(pg_temp.id('ta'), pg_temp.id('admin_a'));
    select count(*) into v_demo_left from public.aged_care_rights_records where client_id = pg_temp.id('cd');
    select count(*) into v_real_left from public.aged_care_rights_records where tenant_id = pg_temp.id('ta') and not is_demo_data;
    raise exception 'acr_undo';
  exception when others then
    if sqlerrm <> 'acr_undo' then v_clear := jsonb_build_object('error', sqlerrm); end if;
  end;
  insert into acr_res values ('D2');
  if v_clear->>'success' is distinct from 'true' or v_demo_left is distinct from 0 or v_real_left is distinct from v_real_before then
    insert into acr_fail values (coalesce('[D2 clearing demo data: ' || v_clear::text || ', demo records left ' || v_demo_left || ', real ' || v_real_left || ' of ' || v_real_before || ']',
                                          '[aged_care_rights_regression.sql:229 failure (message had a NULL part)]'));
  end if;
  -- A link may be cleared only once the row it points at is gone.
  begin
    update public.aged_care_rights_records set supersedes = null where id = pg_temp.id('r13');
    insert into acr_fail values ('[A8 the owner un-did a correction by clearing supersedes]');
  exception when others then
    if sqlerrm not like '%append-only%' then insert into acr_fail values (coalesce('[A8 wrong refusal: ' || sqlerrm || ']', '[aged_care_rights_regression.sql:220 failure (message had a NULL part)]')); end if;
  end;
  begin
    truncate public.aged_care_rights_records;
    insert into acr_fail values ('[A9 the owner truncated the records]');
  exception when others then
    if sqlerrm not like '%append-only%' then insert into acr_fail values (coalesce('[A9 wrong refusal: ' || sqlerrm || ']', '[aged_care_rights_regression.sql:226 failure (message had a NULL part)]')); end if;
  end;
  insert into acr_res values ('A8'), ('A9');
end $$;

-- ---- S: who reads the records --------------------------------------------------------------------------------------
do $$
declare n_all int;
begin
  select count(*) into n_all from public.aged_care_rights_records where tenant_id = pg_temp.id('ta');
  perform pg_temp.expect('S1 company_admin reads them all', pg_temp.acr('admin_a', 'select count(*) from public.aged_care_rights_records'), 'ok:' || n_all);
  perform pg_temp.expect('S2 manager reads them all', pg_temp.acr('mgr_a', 'select count(*) from public.aged_care_rights_records'), 'ok:' || n_all);
  perform pg_temp.expect('S3 viewer reads them all', pg_temp.acr('viewer_a', 'select count(*) from public.aged_care_rights_records'), 'ok:' || n_all);
  perform pg_temp.expect('S4 auditor reads them all', pg_temp.acr('auditor_a', 'select count(*) from public.aged_care_rights_records'), 'ok:' || n_all);
  perform pg_temp.expect('S5 a worker reads none', pg_temp.acr('worker_a', 'select count(*) from public.aged_care_rights_records'), 'ok:0');
  perform pg_temp.expect('S6 another organisation reads only its own', pg_temp.acr('admin_b', 'select count(*) from public.aged_care_rights_records'), 'ok:1');
  perform pg_temp.expect('S6b and none of A''s', pg_temp.acr('admin_b', format('select count(*) from public.aged_care_rights_records where tenant_id = %L', pg_temp.id('ta'))), 'ok:0');
  perform pg_temp.expect('S7 the participant reads none directly', pg_temp.acr('pu', 'select count(*) from public.aged_care_rights_records'), 'ok:0');
  perform pg_temp.expect('S8 anon reads nothing', pg_temp.acr('anon', 'select count(*) from public.aged_care_rights_records'), 'err:42501');
  if n_all < 5 then insert into acr_fail values (coalesce('[S0 expected at least 5 records of tenant A, found ' || n_all || ']', '[aged_care_rights_regression.sql:225 failure (message had a NULL part)]')); end if;
end $$;

-- ---- P: the portal ------------------------------------------------------------------------------------------------
do $$
declare v text; n int; v_p14 text; v_p14b text; v_a7 text;
begin
  v := pg_temp.acr('pu', 'select public.mportal_rights()::text');
  perform pg_temp.expect('P1 participant reads it', v, 'ok:');
  if v not like '%"can_acknowledge": true%' or v not like '%"applies": true%' or v not like '%"allowed": true%' or v not like '%"version": "aca2024-s23"%' then
    insert into acr_fail values (coalesce('[P1b participant view wrong: ' || v || ']', '[aged_care_rights_regression.sql:234 failure (message had a NULL part)]'));
  end if;
  if v not like '%"source": "staff"%' then insert into acr_fail values ('[P1c the participant does not see the staff records]'); end if;
  perform pg_temp.expect('P2 an older version refused', pg_temp.acr('pu', 'select public.mportal_acknowledge_rights(''aca2019-old'', true)::text'), 'err:P0001:statement_changed');
  perform pg_temp.expect('P3 no confirmation refused', pg_temp.acr('pu', 'select public.mportal_acknowledge_rights(''aca2024-s23'', false)::text'), 'err:P0001:confirm_required');
  perform pg_temp.expect('P4 participant acknowledges', pg_temp.acr('pu', 'select public.mportal_acknowledge_rights(''aca2024-s23'', true)->>''status'''), 'ok:acknowledged');
  perform pg_temp.expect('P5 a second tap records nothing new', pg_temp.acr('pu', 'select public.mportal_acknowledge_rights(''aca2024-s23'', true)->>''status'''), 'ok:already_acknowledged');
  select count(*) into n from public.aged_care_rights_records
   where client_id = pg_temp.id('ca') and source = 'portal' and recorded_by = pg_temp.id('pu') and received_by = 'self'
     and copy_format = 'in_app' and acknowledgement = 'in_app' and not explained and received_by_name is null
     and given_on = (now() at time zone public.tenant_tz(pg_temp.id('ta')))::date;
  if n <> 1 then insert into acr_fail values (coalesce('[P5b expected 1 in-app record of the participant, found ' || n || ']', '[aged_care_rights_regression.sql:247 failure (message had a NULL part)]')); end if;
  perform pg_temp.expect('P2b a version not yet in force refused', pg_temp.acr('pu', 'select public.mportal_acknowledge_rights(''aca2099-test'', true)::text'), 'err:P0001:statement_changed');
  -- Staff record alongside the person's own acknowledgement, never over it.
  perform pg_temp.expect('P16 staff cannot supersede an in-app acknowledgement', pg_temp.acr('admin_a', pg_temp.rec('ca', null, format(', null, null, null, null, %L::uuid',
    (select r.id from public.aged_care_rights_records r where r.recorded_by = pg_temp.id('pu') and r.source = 'portal')))), 'err:22023');
  v := pg_temp.acr('pu', 'select public.mportal_rights()::text');
  if v not like '%"acknowledged_by_me": true%' or v not like '%"can_acknowledge": false%' then
    insert into acr_fail values (coalesce('[P5c after acknowledging, the view is wrong: ' || v || ']', '[aged_care_rights_regression.sql:250 failure (message had a NULL part)]'));
  end if;

  v := pg_temp.acr('fam_nom', 'select public.mportal_rights()::text');
  if v not like '%"can_acknowledge": true%' or v not like '%"role": "nominee"%' then
    insert into acr_fail values (coalesce('[P6 the guardian cannot acknowledge: ' || v || ']', '[aged_care_rights_regression.sql:255 failure (message had a NULL part)]'));
  end if;
  perform pg_temp.expect('P6b guardian acknowledges', pg_temp.acr('fam_nom', 'select public.mportal_acknowledge_rights(''aca2024-s23'', true)->>''status'''), 'ok:acknowledged');
  select count(*) into n from public.aged_care_rights_records
   where client_id = pg_temp.id('ca') and source = 'portal' and recorded_by = pg_temp.id('fam_nom') and received_by = 'legal_decision_maker'
     and received_by_name = 'Gail Margaret Guardian' and relationship = 'guardian'
     and family_contact_id = pg_temp.id('f_nom') and nominee_id = pg_temp.id('nom');
  if n <> 1 then insert into acr_fail values (coalesce('[P6c expected 1 in-app record by the guardian, found ' || n || ']', '[aged_care_rights_regression.sql:262 failure (message had a NULL part)]')); end if;

  v := pg_temp.acr('fam_full', 'select public.mportal_rights()::text');
  if v not like '%"allowed": true%' or v not like '%"can_acknowledge": false%' then
    insert into acr_fail values (coalesce('[P7 full-access family view wrong: ' || v || ']', '[aged_care_rights_regression.sql:266 failure (message had a NULL part)]'));
  end if;
  perform pg_temp.expect('P7b full-access family whose guardianship ended refused', pg_temp.acr('fam_full', 'select public.mportal_acknowledge_rights(''aca2024-s23'', true)::text'), 'err:P0001:participant_only');
  v := pg_temp.acr('fam_ndis', 'select public.mportal_rights()::text');
  if v not like '%"can_acknowledge": false%' or v not like '%"signer": null%' then
    insert into acr_fail values (coalesce('[P12 an NDIS plan nominee may acknowledge aged care rights: ' || v || ']', '[aged_care_rights_regression.sql:300 failure (message had a NULL part)]'));
  end if;
  perform pg_temp.expect('P12b NDIS plan nominee refused', pg_temp.acr('fam_ndis', 'select public.mportal_acknowledge_rights(''aca2024-s23'', true)::text'), 'err:P0001:participant_only');
  v := pg_temp.acr('fam_care', 'select public.mportal_rights()::text');
  if v not like '%"allowed": false%' or v like '%records%' or v like '%Gail%' then
    insert into acr_fail values (coalesce('[P8 care-only family sees what was recorded: ' || v || ']', '[aged_care_rights_regression.sql:271 failure (message had a NULL part)]'));
  end if;
  perform pg_temp.expect('P8b care-only family refused', pg_temp.acr('fam_care', 'select public.mportal_acknowledge_rights(''aca2024-s23'', true)::text'), 'err:P0001:participant_only');
  v := pg_temp.acr('pn', 'select public.mportal_rights()::text');
  if v not like '%"applies": false%' or v not like '%"can_acknowledge": false%' then
    insert into acr_fail values (coalesce('[P9 NDIS participant view wrong: ' || v || ']', '[aged_care_rights_regression.sql:276 failure (message had a NULL part)]'));
  end if;
  perform pg_temp.expect('P9b NDIS participant refused', pg_temp.acr('pn', 'select public.mportal_acknowledge_rights(''aca2024-s23'', true)::text'), 'err:P0001:not_aged_care');
  perform pg_temp.expect('P10 staff are not portal users', pg_temp.acr('admin_a', 'select public.mportal_acknowledge_rights(''aca2024-s23'', true)::text'), 'err:P0001:not_a_portal_user');
  perform pg_temp.expect('P11 anon cannot read it', pg_temp.acr('anon', 'select public.mportal_rights()::text'), 'err:42501');

  -- An archived client's family can no longer read or acknowledge. The archive is rolled back, and so would be any row
  -- written inside the block, so the results leave it in variables. (Archiving does not revoke the family link: only
  -- the functions' own check refuses.)
  begin
    update public.clients set deleted_at = now() where id = pg_temp.id('ca');
    v_p14 := pg_temp.acr('fam_nom', 'select public.mportal_acknowledge_rights(''aca2024-s23'', true)::text');
    v_p14b := pg_temp.acr('fam_nom', 'select public.mportal_rights()::text');
    raise exception 'acr_undo';
  exception when others then
    if sqlerrm <> 'acr_undo' then v_p14 := 'archive failed: ' || sqlerrm; end if;
  end;
  perform pg_temp.expect('P14 archived client: no acknowledgement', v_p14, 'err:P0001:not_a_portal_user');
  perform pg_temp.expect('P14b archived client: nothing to read', v_p14b, 'err:P0001:not_a_portal_user');

  -- Removing the nominee contact clears both links on the record and nothing else (rolled back; result kept in n).
  -- Deleting the contact cascades to its nominee row, so two ON DELETE SET NULL actions reach the record. Here, unlike
  -- in the app, the record was written in this same transaction, so Postgres re-checks nominee_id when family_contact_id
  -- is cleared; if that runs before the nominee's own SET NULL, the check finds the nominee gone and fails. The order
  -- follows the internal trigger names, which carry OIDs, so it can differ between two builds of the same migrations.
  -- So the nominee row goes first, then the contact: the same end state in an order that does not depend on OIDs.
  begin
    delete from public.participant_legal_nominees where family_id = pg_temp.id('f_nom');
    delete from public.family_portal_users where id = pg_temp.id('f_nom');
    select count(*) into n from public.aged_care_rights_records
     where recorded_by = pg_temp.id('fam_nom') and family_contact_id is null and nominee_id is null
       and received_by_name = 'Gail Margaret Guardian';
    raise exception 'acr_undo';
  exception when others then
    if sqlerrm <> 'acr_undo' then n := -1; v_a7 := sqlerrm; end if;
  end;
  if n is distinct from 1 then
    insert into acr_fail values (coalesce('[A7 removing the contact did not just clear the link: ' || n || ' ' || coalesce(v_a7, '') || ']', '[aged_care_rights_regression.sql:340 failure (message had a NULL part)]'));
  end if;
  insert into acr_res values ('A7');
end $$;

-- ---- C: registration categories -----------------------------------------------------------------------------------
do $$
declare v text;
begin
  perform pg_temp.expect('C1 refused before the organisation is declared registered',
    pg_temp.acr('admin_a', 'select public.set_aged_care_registration_categories(array[''residential_care''])::text'), 'err:22023');
  insert into public.tenant_registrations (tenant_id, program, status, registration_number)
  values (pg_temp.id('ta'), 'aged_care', 'registered', 'ACR-TEST-1')
  on conflict (tenant_id, program) do update set status = 'registered', registration_number = excluded.registration_number;
  perform pg_temp.expect('C2 company_admin sets them',
    pg_temp.acr('admin_a', 'select public.set_aged_care_registration_categories(array[''residential_care'', ''home_and_community'', ''home_and_community''], ''2025-11-01'', ''2028-10-31'')::text'), 'ok:');
  select categories::text into v from public.tenant_aged_care_registration where tenant_id = pg_temp.id('ta');
  if v is distinct from '{home_and_community,residential_care}' then
    insert into acr_fail values (coalesce('[C2b stored categories are not de-duplicated in order: ' || v || ']', '[aged_care_rights_regression.sql:308 failure (message had a NULL part)]'));
  end if;
  perform pg_temp.expect('C3 an unknown category refused', pg_temp.acr('admin_a', 'select public.set_aged_care_registration_categories(array[''approved_provider''])::text'), 'err:22023');
  perform pg_temp.expect('C3b a NULL category refused', pg_temp.acr('admin_a', 'select public.set_aged_care_registration_categories(array[null::text])::text'), 'err:22023');
  perform pg_temp.expect('C3c a NULL list refused', pg_temp.acr('admin_a', 'select public.set_aged_care_registration_categories(null)::text'), 'err:22023');
  perform pg_temp.expect('C4 a period ending before it starts refused', pg_temp.acr('admin_a', 'select public.set_aged_care_registration_categories(array[''residential_care''], ''2026-01-01'', ''2025-12-31'')::text'), 'err:22023');
  perform pg_temp.expect('C5 manager refused', pg_temp.acr('mgr_a', 'select public.set_aged_care_registration_categories(array[''residential_care''])::text'), 'err:42501');
  perform pg_temp.expect('C6 viewer refused', pg_temp.acr('viewer_a', 'select public.set_aged_care_registration_categories(array[''residential_care''])::text'), 'err:42501');
  perform pg_temp.expect('C6b worker refused', pg_temp.acr('worker_a', 'select public.set_aged_care_registration_categories(array[''residential_care''])::text'), 'err:42501');
  perform pg_temp.expect('C6c auditor refused', pg_temp.acr('auditor_a', 'select public.set_aged_care_registration_categories(array[''residential_care''])::text'), 'err:42501');
  perform pg_temp.expect('C7 company_admin of B cannot set A''s', pg_temp.acr('admin_b',
    format('select public.set_aged_care_registration_categories(array[''residential_care''], null, null, %L::uuid)::text', pg_temp.id('ta'))), 'err:42501');
  perform pg_temp.expect('C8 B is not registered for aged care', pg_temp.acr('admin_b', 'select public.set_aged_care_registration_categories(array[''residential_care''])::text'), 'err:22023');
  perform pg_temp.expect('C9 platform_admin sets A''s', pg_temp.acr('plat',
    format('select public.set_aged_care_registration_categories(array[''nursing_and_transition'', ''personal_and_care_support''], null, null, %L::uuid)::text', pg_temp.id('ta'))), 'ok:');
  select categories::text into v from public.tenant_aged_care_registration where tenant_id = pg_temp.id('ta');
  if v is distinct from '{personal_and_care_support,nursing_and_transition}' then
    insert into acr_fail values (coalesce('[C9b the platform admin''s change did not replace the set: ' || v || ']', '[aged_care_rights_regression.sql:325 failure (message had a NULL part)]'));
  end if;
  perform pg_temp.expect('C10 a worker reads their organisation''s', pg_temp.acr('worker_a', 'select count(*) from public.tenant_aged_care_registration'), 'ok:1');
  perform pg_temp.expect('C10b another organisation reads none', pg_temp.acr('admin_b', 'select count(*) from public.tenant_aged_care_registration'), 'ok:0');
  perform pg_temp.expect('C10c a portal login reads none', pg_temp.acr('pu', 'select count(*) from public.tenant_aged_care_registration'), 'ok:0');
  perform pg_temp.expect('C10d platform_admin reads it', pg_temp.acr('plat', format('select count(*) from public.tenant_aged_care_registration where tenant_id = %L', pg_temp.id('ta'))), 'ok:1');
  perform pg_temp.expect('C10e anon reads nothing', pg_temp.acr('anon', 'select count(*) from public.tenant_aged_care_registration'), 'err:42501');
  perform pg_temp.expect('C11 direct update refused', pg_temp.acr('admin_a', 'update public.tenant_aged_care_registration set categories = ''{}'''), 'err:42501');
  perform pg_temp.expect('C11b direct insert refused', pg_temp.acr('admin_b', format('insert into public.tenant_aged_care_registration (tenant_id, categories) values (%L, ''{residential_care}'')', pg_temp.id('tb'))), 'err:42501');
  perform pg_temp.expect('C11c direct delete refused', pg_temp.acr('admin_a', 'delete from public.tenant_aged_care_registration'), 'err:42501');
  perform pg_temp.expect('C12 anon cannot run it', pg_temp.acr('anon', 'select public.set_aged_care_registration_categories(array[''residential_care''])::text'), 'err:42501');
  perform pg_temp.expect('C13 a version row cannot be added by a client', pg_temp.acr('admin_a',
    'insert into public.aged_care_rights_statement_versions (version, title, in_force_from, source_url, source_note) values (''x-test'', ''x'', current_date, ''x'', ''x'')'), 'err:42501');
end $$;

-- ---- K: catalogue -------------------------------------------------------------------------------------------------
do $$
declare v_txt text; f text;
begin
  select string_agg(c.relname, ', ') into v_txt from pg_class c join pg_namespace s on s.oid = c.relnamespace
   where s.nspname = 'public' and c.relname in ('aged_care_rights_records', 'aged_care_rights_statement_versions', 'tenant_aged_care_registration')
     and (not c.relrowsecurity
          or not exists (select 1 from pg_trigger t where t.tgrelid = c.oid and t.tgname = 'trg_auditor_read_only'));
  if v_txt is not null then insert into acr_fail values (coalesce('[K1 without RLS or the auditor block: ' || v_txt || ']', '[aged_care_rights_regression.sql:348 failure (message had a NULL part)]')); end if;
  select string_agg(tablename || '.' || policyname, ', ') into v_txt from pg_policies
   where schemaname = 'public' and tablename in ('aged_care_rights_records', 'aged_care_rights_statement_versions', 'tenant_aged_care_registration')
     and permissive = 'PERMISSIVE' and cmd in ('INSERT', 'UPDATE', 'DELETE', 'ALL');
  if v_txt is not null then insert into acr_fail values (coalesce('[K2 permissive write policies: ' || v_txt || ']', '[aged_care_rights_regression.sql:352 failure (message had a NULL part)]')); end if;
  foreach f in array array['public.record_aged_care_rights(uuid,date,boolean,text,boolean,text,text,text,text,text,text,text,uuid,text)',
                           'public.mportal_rights()', 'public.mportal_acknowledge_rights(text,boolean)',
                           'public.set_aged_care_registration_categories(text[],date,date,uuid)',
                           'public._aged_care_rights_current(uuid)', 'public._mportal_rights_signer(text,uuid)',
                           'public._aged_care_rights_version_on(date)']
  loop
    if has_function_privilege('anon', f, 'EXECUTE') then insert into acr_fail values (coalesce('[K3 anon can run ' || f || ']', '[aged_care_rights_regression.sql:358 failure (message had a NULL part)]')); end if;
    if exists (select 1 from aclexplode(coalesce((select proacl from pg_proc where oid = f::regprocedure), acldefault('f', 0::oid)))
                where grantee = 0 and privilege_type = 'EXECUTE') then
      insert into acr_fail values (coalesce('[K3 PUBLIC can run ' || f || ']', '[aged_care_rights_regression.sql:361 failure (message had a NULL part)]'));
    end if;
  end loop;
  foreach f in array array['public._aged_care_rights_current(uuid)', 'public._mportal_rights_signer(text,uuid)',
                           'public._aged_care_rights_version_on(date)']
  loop
    if has_function_privilege('authenticated', f, 'EXECUTE') then insert into acr_fail values (coalesce('[K4 authenticated can run ' || f || ']', '[aged_care_rights_regression.sql:366 failure (message had a NULL part)]')); end if;
  end loop;
  insert into acr_res values ('K1'), ('K2'), ('K3'), ('K4');
end $$;

do $$
declare fails text := ''; r record; n int;
begin
  for r in select msg from acr_fail loop
    fails := fails || coalesce(r.msg || ' ', '[aged_care_rights_regression.sql:374 failure (message had a NULL part)]');
  end loop;
  select count(*) into n from acr_res;
  if n < 80 then
    fails := fails || coalesce('[only ' || n || ' probes ran]', '[aged_care_rights_regression.sql:378 failure (message had a NULL part)]');
  end if;
  if fails is distinct from '' then
    raise exception 'aged care rights regression FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'aged care rights regression PASS (% probes)', n;
end $$;

rollback;

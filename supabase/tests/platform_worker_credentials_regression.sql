-- C19 (20261225003300): workers' credentials and how they were checked, shown from 1 January 2027 (NDIS Provider
-- Registration Rules s 13D(6)(d)-(f)).
--
-- Probes:
--   G   only the verify functions record a check: a worker (or staff) can't write one directly, on insert or update;
--       a change to what was checked clears it (a new document, a new expiry, bringing back a removed qualification,
--       sending a document back for review); other changes keep it; clearing is allowed and clears all three fields;
--       server-side writes are not refused
--   V   the verify functions: staff of the organisation record how they checked it; an unknown method, the worker,
--       a staff member's own credential, an expired credential, auditors and other organisations are refused; a call
--       without the method is refused; the old signatures are gone; a check of something that changed after the screen
--       read it is refused; a staff member can't record their own clearance; an aged care check is recorded as one
--   D   the display: the clearance (cleared, on record but not confirmed, expired, not cleared without detail), each
--       credential's status, and the
--       checker's date, name (never an email) and method only on a checked one; the newest current check of a
--       document type; who may see it (as C18's display)
--   M   the migration's clean-up: every check from before the guard (no method) is cleared with an audit entry holding
--       what it was; checks made through the verify functions stand; running it again clears nothing more
--   K   grants: anon can't run the functions; clients can't run the helpers; the guard is on both tables

\set ON_ERROR_STOP on

begin;

create temp table cr_ids (k text primary key, v uuid not null) on commit drop;
create temp table cr_fail (msg text not null) on commit drop;
create temp table cr_res (probe text not null) on commit drop;

create function pg_temp.id(p_k text) returns uuid language sql stable as $$ select v from cr_ids where k = p_k $$;

-- Run SQL as a signed-in user; 'ok:<value>', 'rows:<n>' or 'err:<sqlstate>:<message>'.
create function pg_temp.as_user(p_who text, p_sql text) returns text language plpgsql as $f$
declare v text; n bigint; v_state text; v_msg text;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', pg_temp.id(p_who), 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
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
  insert into cr_res values (p_label);
  if p_got is null or left(p_got, length(p_prefix)) is distinct from p_prefix then
    insert into cr_fail values (coalesce('[' || p_label || ' expected ' || p_prefix || ', got ' || p_got || ']',
                                         '[platform_worker_credentials_regression.sql:expect failure (message had a NULL part)]'));
  end if;
end $f$;

-- A plain check, recorded as a probe.
create function pg_temp.check(p_label text, p_ok boolean, p_detail text default '') returns void language plpgsql as $f$
begin
  insert into cr_res values (p_label);
  if p_ok is not true then
    insert into cr_fail values (coalesce('[' || p_label || ' ' || p_detail || ']',
                                         '[platform_worker_credentials_regression.sql:check failure (message had a NULL part)]'));
  end if;
end $f$;

-- ---- fixtures, written as the owner with triggers off ------------------------------------------------------------
do $$
declare k text; t uuid := gen_random_uuid(); o uuid := gen_random_uuid();
begin
  set local session_replication_role = replica;
  insert into cr_ids values ('t', t), ('o', o);
  insert into public.tenants (id, name, slug) values
    (t, 'CR Provider', 'cr-' || substr(md5(random()::text), 1, 10)),
    (o, 'CR Elsewhere', 'cr-o-' || substr(md5(random()::text), 1, 10));
  foreach k in array array['admin', 'mgr', 'mgr_noname', 'wu', 'w2u', 'part', 'fam', 'coord', 'coord_other', 'other_part',
                           'admin_o', 'auditor', 'auditor_mgr']
  loop
    insert into cr_ids values (k, gen_random_uuid());
    insert into auth.users (id, aud, role, email, created_at, updated_at)
    values (pg_temp.id(k), 'authenticated', 'authenticated', k || '-' || pg_temp.id(k) || '@cr.test', now(), now());
    insert into public.profiles (id, tenant_id, full_name)
    values (pg_temp.id(k), case when k = 'admin_o' then o else t end,
            case k when 'mgr' then 'Mia Manager' when 'mgr_noname' then ' ' else k end)
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  end loop;
  insert into public.user_roles (user_id, role) values
    (pg_temp.id('admin'), 'company_admin'), (pg_temp.id('mgr'), 'manager'), (pg_temp.id('mgr_noname'), 'manager'),
    (pg_temp.id('wu'), 'employee'), (pg_temp.id('w2u'), 'employee'), (pg_temp.id('part'), 'client'),
    (pg_temp.id('other_part'), 'client'), (pg_temp.id('coord'), 'employee'), (pg_temp.id('coord_other'), 'employee'),
    (pg_temp.id('admin_o'), 'company_admin'), (pg_temp.id('auditor'), 'auditor'),
    (pg_temp.id('auditor_mgr'), 'auditor'), (pg_temp.id('auditor_mgr'), 'manager');   -- an auditor who also holds a staff role
  foreach k in array array['w', 'w2', 'w_none', 'w_mgr', 'w_exp', 'w_bf', 'w_rec', 'c', 'c2']
  loop
    insert into cr_ids values (k, gen_random_uuid());
  end loop;
  insert into public.employees (id, tenant_id, full_name, is_active, user_id) values
    (pg_temp.id('w'), t, 'Wren Worker', true, pg_temp.id('wu')),
    (pg_temp.id('w2'), t, 'Wade Waiting', true, pg_temp.id('w2u')),
    (pg_temp.id('w_none'), t, 'Nell None', true, null),
    (pg_temp.id('w_mgr'), t, 'Mia Manager', true, pg_temp.id('mgr')),
    (pg_temp.id('w_exp'), t, 'Eve Expired', true, null),
    (pg_temp.id('w_bf'), t, 'Bo Backfilled', true, null),
    (pg_temp.id('w_rec'), t, 'Rae Recorded', true, null);
  insert into public.clients (id, tenant_id, name, segment, status, user_id) values
    (pg_temp.id('c'), t, 'Pat Participant', 'ndis', 'active', pg_temp.id('part')),
    (pg_temp.id('c2'), t, 'Quinn Other', 'ndis', 'active', pg_temp.id('other_part'));
  insert into public.family_portal_users (tenant_id, client_id, email, name, user_id, is_active, approval_status)
  values (t, pg_temp.id('c'), 'fam@cr.test', 'Fay Family', pg_temp.id('fam'), true, 'approved');
  insert into public.coordinator_designations (tenant_id, user_id) values (t, pg_temp.id('coord')), (t, pg_temp.id('coord_other'));
  insert into public.coordinator_assignments (tenant_id, user_id, client_id, is_active, start_date) values
    (t, pg_temp.id('coord'), pg_temp.id('c'), true, current_date - 30),
    (t, pg_temp.id('coord_other'), pg_temp.id('c2'), true, current_date - 30);

  -- clearances
  insert into public.screening_records (tenant_id, employee_id, state, expiry_date, verified_at, verified_by, source) values
    (t, pg_temp.id('w'), 'cleared', current_date + 1000, now() - interval '10 days', pg_temp.id('mgr'), 'ndiswsd_portal'),
    (t, pg_temp.id('w2'), 'in_process_s14', null, now() - interval '2 days', pg_temp.id('mgr'), 'ndiswsd_portal'),
    (t, pg_temp.id('w_exp'), 'cleared', current_date - 5, now() - interval '900 days', pg_temp.id('mgr'), 'ndiswsd_portal'),
    (t, pg_temp.id('w_bf'), 'cleared', current_date + 600, now() - interval '20 days', null, 'backfill:document_compliance'),
    (t, pg_temp.id('w_mgr'), 'cleared', current_date + 500, now() - interval '4 days', pg_temp.id('mgr'), 'ndiswsd_portal');

  -- qualifications
  foreach k in array array['q_first', 'q_cpr', 'q_mh', 'q_scr', 'q_del', 'q_g', 'q_clear', 'q_own', 'q_exp', 'q_w2',
                           'q_srv', 'q_none1', 'q_rm', 'q_forged', 'q_audited', 'q_seen']
  loop
    insert into cr_ids values (k, gen_random_uuid());
  end loop;
  insert into public.employee_qualifications (id, tenant_id, employee_id, qualification_type, expiry_date, deleted_at,
                                              verified_by, verified_at, verification_method, document_url) values
    (pg_temp.id('q_first'), t, pg_temp.id('w'), 'first_aid', current_date + 400, null,
     pg_temp.id('mgr'), now() - interval '3 days', 'sighted_original', null),
    (pg_temp.id('q_cpr'), t, pg_temp.id('w'), 'cpr', current_date + 300, null, null, null, null, null),
    (pg_temp.id('q_mh'), t, pg_temp.id('w'), 'manual_handling', current_date - 10, null,
     pg_temp.id('mgr'), now() - interval '400 days', 'sighted_original', null),
    (pg_temp.id('q_scr'), t, pg_temp.id('w'), 'ndis_worker_screening', current_date + 1000, null, null, null, null, null),
    (pg_temp.id('q_del'), t, pg_temp.id('w'), 'dementia_training', current_date + 100, now(), null, null, null, null),
    (pg_temp.id('q_g'), t, pg_temp.id('w'), 'medication_management', current_date + 500, null,
     pg_temp.id('mgr'), now() - interval '1 day', 'issuer_register', t || '/' || pg_temp.id('w') || '/old.pdf'),
    (pg_temp.id('q_clear'), t, pg_temp.id('w'), 'aged_care_quality_standards', current_date + 300, null,
     pg_temp.id('mgr'), now() - interval '1 day', 'sighted_original', null),
    (pg_temp.id('q_own'), t, pg_temp.id('w_mgr'), 'first_aid', current_date + 400, null, null, null, null, null),
    (pg_temp.id('q_exp'), t, pg_temp.id('w2'), 'cpr', current_date - 1, null, null, null, null, null),
    (pg_temp.id('q_w2'), t, pg_temp.id('w2'), 'first_aid', current_date + 200, null, null, null, null, null),
    (pg_temp.id('q_srv'), t, pg_temp.id('w_none'), 'cpr', current_date + 100, null, null, null, null, null),
    (pg_temp.id('q_none1'), t, pg_temp.id('w_none'), 'first_aid', current_date + 100, null,
     pg_temp.id('admin'), now() - interval '7 days', null, null),                       -- checked before methods were recorded
    (pg_temp.id('q_rm'), t, pg_temp.id('w'), 'asthma_first_aid', current_date + 300, null,
     pg_temp.id('mgr'), now() - interval '2 days', 'sighted_original', null),
    (pg_temp.id('q_forged'), t, pg_temp.id('w2'), 'anaphylaxis_management', current_date + 300, null,
     pg_temp.id('mgr'), now() - interval '9 days', null, null),
    (pg_temp.id('q_audited'), t, pg_temp.id('w2'), 'identifying_children_at_risk', current_date + 300, null,
     pg_temp.id('mgr'), now() - interval '9 days', 'issuer_register', null),
    (pg_temp.id('q_seen'), t, pg_temp.id('w2'), 'mandatory_reporter', current_date + 300, null, null, null, null, null);
  update public.employee_qualifications set updated_at = now() - interval '1 day' where id = pg_temp.id('q_seen');

  -- compliance documents
  foreach k in array array['d_cert', 'd_lic', 'd_ahpra_old', 'd_ahpra_new', 'd_police', 'd_tamper', 'd_own', 'd_exp',
                           'd_pending', 'd_mh_old', 'd_mh_new', 'd_forged', 'd_audited', 'd_review', 'd_seen', 'd_nomethod']
  loop
    insert into cr_ids values (k, gen_random_uuid());
  end loop;
  insert into public.document_compliance (id, tenant_id, employee_id, document_type, document_name, status, expiry_date,
                                          verified_by, verified_at, verification_method, created_at) values
    (pg_temp.id('d_cert'), t, pg_temp.id('w'), 'cert_iii', 'Cert III', 'pending_review', null, null, null, null, now()),
    (pg_temp.id('d_lic'), t, pg_temp.id('w'), 'drivers_licence', 'Licence', 'valid', current_date + 900,
     pg_temp.id('mgr'), now(), 'sighted_original', now()),
    (pg_temp.id('d_ahpra_old'), t, pg_temp.id('w'), 'ahpra_registration', 'AHPRA 2025', 'valid', current_date - 5,
     pg_temp.id('mgr'), now() - interval '400 days', 'issuer_register', now() - interval '400 days'),
    (pg_temp.id('d_ahpra_new'), t, pg_temp.id('w'), 'ahpra_registration', 'AHPRA 2026', 'valid', current_date + 700,
     null, null, null, now()),
    (pg_temp.id('d_police'), t, pg_temp.id('w'), 'police_check', 'Police check', 'valid', current_date + 200,
     pg_temp.id('mgr_noname'), now() - interval '5 days', 'issuer_confirmed', now()),
    (pg_temp.id('d_tamper'), t, pg_temp.id('w'), 'working_with_children', 'WWCC', 'valid', current_date + 300,
     pg_temp.id('mgr'), now() - interval '5 days', 'issuer_register', now()),
    (pg_temp.id('d_own'), t, pg_temp.id('w_mgr'), 'first_aid_cpr', 'First aid', 'pending_review', current_date + 300,
     null, null, null, now()),
    (pg_temp.id('d_exp'), t, pg_temp.id('w2'), 'first_aid_cpr', 'First aid', 'valid', current_date - 3, null, null, null, now()),
    (pg_temp.id('d_pending'), t, pg_temp.id('w'), 'first_aid_cpr', 'First aid', 'pending_review', current_date + 300,
     pg_temp.id('mgr'), now() - interval '2 days', 'sighted_original', now()),
    (pg_temp.id('d_mh_old'), t, pg_temp.id('w'), 'manual_handling', 'Manual handling 2026', 'valid', current_date + 100,
     pg_temp.id('mgr'), now() - interval '30 days', 'sighted_original', now() - interval '30 days'),
    (pg_temp.id('d_mh_new'), t, pg_temp.id('w'), 'manual_handling', 'Manual handling 2027', 'valid', current_date + 800,
     null, null, null, now()),
    (pg_temp.id('d_forged'), t, pg_temp.id('w2'), 'cert_iv', 'Cert IV', 'valid', null,
     pg_temp.id('mgr'), now() - interval '9 days', null, now()),
    (pg_temp.id('d_audited'), t, pg_temp.id('w2'), 'ahpra_registration', 'AHPRA', 'valid', current_date + 300,
     pg_temp.id('mgr'), now() - interval '9 days', 'issuer_register', now()),
    (pg_temp.id('d_review'), t, pg_temp.id('w'), 'cert_iv', 'Cert IV', 'valid', null,
     pg_temp.id('mgr'), now() - interval '9 days', 'sighted_original', now()),
    (pg_temp.id('d_seen'), t, pg_temp.id('w2'), 'cert_iii', 'Cert III', 'valid', current_date + 300, null, null, null, now()),
    (pg_temp.id('d_nomethod'), t, pg_temp.id('w_none'), 'police_check', 'Police check', 'valid', current_date + 200,
     pg_temp.id('mgr'), now() - interval '6 days', null, now());                        -- checked before methods were recorded
  update public.document_compliance set updated_at = now() - interval '1 day' where id = pg_temp.id('d_seen');

  -- visits
  foreach k in array array['s', 's_none', 's_w2', 's_exp', 's_bf', 's_mgr', 's_rec', 's_offer', 's_empty']
  loop
    insert into cr_ids values (k, gen_random_uuid());
  end loop;
  insert into public.client_shifts (id, tenant_id, client_id, employee_id, shift_date, start_time, end_time, status) values
    (pg_temp.id('s'), t, pg_temp.id('c'), pg_temp.id('w'), current_date + 5, '09:00', '10:00', 'scheduled'),
    (pg_temp.id('s_none'), t, pg_temp.id('c'), pg_temp.id('w_none'), current_date + 6, '09:00', '10:00', 'scheduled'),
    (pg_temp.id('s_w2'), t, pg_temp.id('c'), pg_temp.id('w2'), current_date + 7, '09:00', '10:00', 'scheduled'),
    (pg_temp.id('s_exp'), t, pg_temp.id('c'), pg_temp.id('w_exp'), current_date + 8, '09:00', '10:00', 'scheduled'),
    (pg_temp.id('s_bf'), t, pg_temp.id('c'), pg_temp.id('w_bf'), current_date + 11, '09:00', '10:00', 'scheduled'),
    (pg_temp.id('s_mgr'), t, pg_temp.id('c'), pg_temp.id('w_mgr'), current_date + 12, '09:00', '10:00', 'scheduled'),
    (pg_temp.id('s_rec'), t, pg_temp.id('c'), pg_temp.id('w_rec'), current_date + 13, '09:00', '10:00', 'scheduled'),
    (pg_temp.id('s_offer'), t, pg_temp.id('c'), null, current_date + 9, '09:00', '10:00', 'scheduled'),
    (pg_temp.id('s_empty'), t, pg_temp.id('c'), null, current_date + 10, '09:00', '10:00', 'scheduled');
  insert into public.shift_offers (tenant_id, shift_id, offered_to_employee_id, status, offered_at)
  values (t, pg_temp.id('s_offer'), pg_temp.id('w'), 'pending', now());
  set local session_replication_role = origin;
end $$;

-- ---- G: only the verify functions record a check --------------------------------------------------------------------
do $$
declare t uuid := pg_temp.id('t'); w uuid := pg_temp.id('w'); r record;
begin
  perform pg_temp.expect('G1 a worker can''t mark their own qualification checked',
    pg_temp.as_user('wu', format('update public.employee_qualifications set verified_at = now(), verified_by = %L where id = %L',
                                 pg_temp.id('mgr'), pg_temp.id('q_cpr'))), 'err:42501:staff record a credential check');
  perform pg_temp.expect('G2 a worker can''t add their own qualification as checked',
    pg_temp.as_user('wu', format('insert into public.employee_qualifications (tenant_id, employee_id, qualification_type, expiry_date, created_by, verified_at, verified_by) '
                                 'values (%L, %L, ''mental_health_first_aid'', current_date + 100, %L, now(), %L)',
                                 t, w, pg_temp.id('wu'), pg_temp.id('mgr'))), 'err:42501:staff record a credential check');
  perform pg_temp.expect('G3 a worker can''t mark their own document checked',
    pg_temp.as_user('wu', format('update public.document_compliance set verified_at = now(), verified_by = %L where id = %L',
                                 pg_temp.id('mgr'), pg_temp.id('d_ahpra_new'))), 'err:42501:staff record a credential check');
  perform pg_temp.expect('G4 staff can''t write a check directly either',
    pg_temp.as_user('admin', format('update public.employee_qualifications set verified_at = now(), verified_by = %L where id = %L',
                                    pg_temp.id('admin'), pg_temp.id('q_cpr'))), 'err:42501:staff record a credential check');
  perform pg_temp.expect('G4b nor change how a check was made',
    pg_temp.as_user('wu', format('update public.employee_qualifications set verification_method = ''issuer_register'' where id = %L',
                                 pg_temp.id('q_first'))), 'err:42501:staff record a credential check');
  perform pg_temp.expect('G4c nor add a document as checked',
    pg_temp.as_user('wu', format('insert into public.document_compliance (tenant_id, employee_id, document_type, document_name, status, verified_at, verified_by) '
                                 'values (%L, %L, ''cert_iv'', ''Cert IV'', ''valid'', now(), %L)', t, w, pg_temp.id('mgr'))),
    'err:42501:staff record a credential check');
  perform pg_temp.expect('G5 a worker can still add their own qualification, unchecked',
    pg_temp.as_user('wu', format('insert into public.employee_qualifications (tenant_id, employee_id, qualification_type, expiry_date, created_by) '
                                 'values (%L, %L, ''palliative_care'', current_date + 100, %L)', t, w, pg_temp.id('wu'))), 'rows:1');

  -- G6 a new document clears the check (the worker replaces it on a checked qualification)
  perform pg_temp.expect('G6 a worker replaces the document of a checked qualification',
    pg_temp.as_user('wu', format('select public.set_qualification_document_url(%L, %L)', pg_temp.id('q_g'), t || '/' || w || '/new.pdf')), 'ok:');
  select * into r from public.employee_qualifications where id = pg_temp.id('q_g');
  perform pg_temp.check('G6b the new document is not checked', r.verified_at is null and r.verified_by is null and r.verification_method is null,
                        coalesce(r.verified_at::text, 'null') || ' ' || coalesce(r.verification_method, 'null'));
  -- G7 a new expiry clears the check
  perform pg_temp.expect('G7 a worker moves the expiry of a checked document',
    pg_temp.as_user('wu', format('update public.document_compliance set expiry_date = current_date + 900 where id = %L', pg_temp.id('d_tamper'))), 'rows:1');
  select * into r from public.document_compliance where id = pg_temp.id('d_tamper');
  perform pg_temp.check('G7b the new expiry is not checked', r.verified_at is null and r.verified_by is null and r.verification_method is null);
  -- G8 a change to something else keeps it
  perform pg_temp.expect('G8 staff add a note to a checked qualification',
    pg_temp.as_user('admin', format('update public.employee_qualifications set notes = ''seen'' where id = %L', pg_temp.id('q_first'))), 'rows:1');
  perform pg_temp.check('G8b the note keeps the check',
    (select verified_by = pg_temp.id('mgr') and verification_method = 'sighted_original' from public.employee_qualifications where id = pg_temp.id('q_first')));
  update public.document_compliance set reminder_sent_at = now(), status = 'valid' where id = pg_temp.id('d_police');
  perform pg_temp.check('G8c a reminder keeps a document''s check',
    (select verified_by = pg_temp.id('mgr_noname') and verification_method = 'issuer_confirmed' from public.document_compliance where id = pg_temp.id('d_police')));
  -- G9 clearing is allowed, and clears all three
  perform pg_temp.expect('G9 a worker clears a check',
    pg_temp.as_user('wu', format('update public.employee_qualifications set verified_at = null where id = %L', pg_temp.id('q_clear'))), 'rows:1');
  select * into r from public.employee_qualifications where id = pg_temp.id('q_clear');
  perform pg_temp.check('G9b nothing of the check is left', r.verified_by is null and r.verification_method is null);
  -- G11 a qualification staff removed comes back unchecked
  perform pg_temp.expect('G11 staff remove a checked qualification',
    pg_temp.as_user('admin', format('select public.delete_employee_qualification(%L)', pg_temp.id('q_rm'))), 'ok:');
  perform pg_temp.expect('G11b the worker brings it back',
    pg_temp.as_user('wu', format('update public.employee_qualifications set deleted_at = null where id = %L', pg_temp.id('q_rm'))), 'rows:1');
  select * into r from public.employee_qualifications where id = pg_temp.id('q_rm');
  perform pg_temp.check('G11c it is back unchecked', r.deleted_at is null and r.verified_at is null and r.verified_by is null and r.verification_method is null);
  -- G12 a checked document the worker sends back for review is not checked any more
  perform pg_temp.expect('G12 a worker sends a checked document back for review',
    pg_temp.as_user('wu', format('update public.document_compliance set status = ''pending_review'' where id = %L', pg_temp.id('d_review'))), 'rows:1');
  perform pg_temp.check('G12b its check is cleared',
    (select verified_at is null and verified_by is null and verification_method is null from public.document_compliance where id = pg_temp.id('d_review')));
  -- G10 a server-side write (no signed-in user) is not refused
  update public.employee_qualifications set verified_at = now() - interval '1 day', verified_by = pg_temp.id('mgr'),
         verification_method = 'issuer_confirmed' where id = pg_temp.id('q_srv');
  perform pg_temp.check('G10 a server-side check is kept',
    (select verified_by = pg_temp.id('mgr') from public.employee_qualifications where id = pg_temp.id('q_srv')));
end $$;

-- ---- V: recording a check -------------------------------------------------------------------------------------------
do $$
declare r record;
begin
  perform pg_temp.expect('V1 a manager checks a qualification on the issuer''s register',
    pg_temp.as_user('mgr', format('select public.verify_employee_qualification(%L, ''issuer_register'')', pg_temp.id('q_w2'))), 'ok:');
  select * into r from public.employee_qualifications where id = pg_temp.id('q_w2');
  perform pg_temp.check('V1b who, when and how are recorded',
    r.verified_by = pg_temp.id('mgr') and r.verified_at is not null and r.verification_method = 'issuer_register');
  perform pg_temp.check('V1c and audited with the method',
    exists (select 1 from public.audit_logs a where a.entity_id = pg_temp.id('q_w2') and a.action = 'qualification_verified'
              and a.user_id = pg_temp.id('mgr') and a.new_data ->> 'method' = 'issuer_register'));
  perform pg_temp.expect('V1d after a check, a direct write to the same row is still refused',
    pg_temp.as_user('w2u', format('update public.employee_qualifications set verification_method = ''issuer_confirmed'' where id = %L', pg_temp.id('q_w2'))),
    'err:42501:staff record a credential check');
  perform pg_temp.expect('V2 an unknown method is refused',
    pg_temp.as_user('mgr', format('select public.verify_employee_qualification(%L, ''guessed'')', pg_temp.id('q_cpr'))), 'err:22023:invalid_method');
  perform pg_temp.expect('V3 the worker can''t check their own',
    pg_temp.as_user('wu', format('select public.verify_employee_qualification(%L, ''sighted_original'')', pg_temp.id('q_cpr'))), 'err:42501:not allowed');
  perform pg_temp.expect('V4 a staff member can''t check their own credential',
    pg_temp.as_user('mgr', format('select public.verify_employee_qualification(%L, ''sighted_original'')', pg_temp.id('q_own'))), 'err:42501:own_credential');
  perform pg_temp.expect('V5 an expired qualification is renewed, not checked',
    pg_temp.as_user('mgr', format('select public.verify_employee_qualification(%L, ''sighted_original'')', pg_temp.id('q_exp'))), 'err:22023:credential_expired');
  perform pg_temp.expect('V6 an auditor can''t check',
    pg_temp.as_user('auditor', format('select public.verify_employee_qualification(%L, ''sighted_original'')', pg_temp.id('q_cpr'))), 'err:42501:not allowed');
  perform pg_temp.expect('V6b nor an auditor who also holds a staff role',
    pg_temp.as_user('auditor_mgr', format('select public.verify_employee_qualification(%L, ''sighted_original'')', pg_temp.id('q_cpr'))), 'err:42501:not allowed');
  perform pg_temp.expect('V6c nor for a document',
    pg_temp.as_user('auditor_mgr', format('select public.verify_document_compliance(%L, ''sighted_original'')', pg_temp.id('d_ahpra_new'))), 'err:42501:not allowed');
  perform pg_temp.expect('V7 another organisation''s staff can''t check',
    pg_temp.as_user('admin_o', format('select public.verify_employee_qualification(%L, ''sighted_original'')', pg_temp.id('q_cpr'))), 'err:42501:not allowed');
  perform pg_temp.expect('V8 an admin checks a document awaiting review',
    pg_temp.as_user('admin', format('select (public.verify_document_compliance(%L, ''sighted_original''))->>''status''', pg_temp.id('d_cert'))), 'ok:valid');
  select * into r from public.document_compliance where id = pg_temp.id('d_cert');
  perform pg_temp.check('V8b the document is valid and checked',
    r.status = 'valid' and r.verified_by = pg_temp.id('admin') and r.verification_method = 'sighted_original');
  perform pg_temp.check('V8c and audited with the method',
    exists (select 1 from public.audit_logs a where a.entity_id = pg_temp.id('d_cert') and a.action = 'document_verified'
              and a.new_data ->> 'method' = 'sighted_original'));
  perform pg_temp.expect('V9 a staff member can''t check their own document',
    pg_temp.as_user('mgr', format('select public.verify_document_compliance(%L, ''sighted_original'')', pg_temp.id('d_own'))), 'err:42501:own_credential');
  perform pg_temp.expect('V10 an expired document is renewed, not checked',
    pg_temp.as_user('mgr', format('select public.verify_document_compliance(%L, ''sighted_original'')', pg_temp.id('d_exp'))), 'err:22023:credential_expired');
  perform pg_temp.expect('V10b an unknown method is refused for a document',
    pg_temp.as_user('mgr', format('select public.verify_document_compliance(%L, ''guessed'')', pg_temp.id('d_ahpra_new'))), 'err:22023:invalid_method');
  perform pg_temp.expect('V10c the worker can''t check their own document',
    pg_temp.as_user('wu', format('select public.verify_document_compliance(%L, ''sighted_original'')', pg_temp.id('d_ahpra_new'))), 'err:42501:not allowed');
  perform pg_temp.expect('V11 a call without how it was checked is refused',
    pg_temp.as_user('admin', format('select public.verify_employee_qualification(%L)', pg_temp.id('q_cpr'))), 'err:22023:invalid_method');
  perform pg_temp.expect('V11b and for a document',
    pg_temp.as_user('admin', format('select public.verify_document_compliance(%L)', pg_temp.id('d_ahpra_new'))), 'err:22023:invalid_method');
  perform pg_temp.expect('V13 a staff member can''t record their own clearance',
    pg_temp.as_user('mgr', format('select public.record_screening_verification(%L, ''in_process_s14'')', pg_temp.id('w_mgr'))), 'err:42501:own_credential');
  perform pg_temp.expect('V13b but records another worker''s',
    pg_temp.as_user('mgr', format('select (public.record_screening_verification(%L, ''in_process_s14'') is not null)::text', pg_temp.id('w_rec'))), 'ok:true');
  perform pg_temp.expect('V14 an aged care check is recorded as one',
    pg_temp.as_user('mgr', format('select (public.record_screening_verification(%L, ''cleared'', ''NPC-1'', null, current_date + 700, _source => ''aged_care_check'') is not null)::text', pg_temp.id('w_rec'))), 'ok:true');
  perform pg_temp.check('V14b with its source',
    (select source = 'aged_care_check' and state = 'cleared' from public.screening_records where employee_id = pg_temp.id('w_rec')));
  perform pg_temp.expect('V14c an unknown source is refused',
    pg_temp.as_user('mgr', format('select public.record_screening_verification(%L, ''in_process_s14'', _source => ''guessed'')', pg_temp.id('w_rec'))), 'err:22023:unknown screening source');
  perform pg_temp.expect('V15 a check of a qualification that changed after the screen read it is refused',
    pg_temp.as_user('mgr', format('select public.verify_employee_qualification(%L, ''sighted_original'', %L::timestamptz)', pg_temp.id('q_seen'), now() - interval '2 days')),
    'err:40001:credential_changed');
  perform pg_temp.expect('V15b one unchanged since is checked',
    pg_temp.as_user('mgr', format('select public.verify_employee_qualification(%L, ''sighted_original'', %L::timestamptz)', pg_temp.id('q_seen'),
                                  (select updated_at from public.employee_qualifications where id = pg_temp.id('q_seen')))), 'ok:');
  perform pg_temp.expect('V15c a worker changes a document''s expiry while staff have it open',
    pg_temp.as_user('w2u', format('update public.document_compliance set expiry_date = current_date + 999 where id = %L', pg_temp.id('d_seen'))), 'rows:1');
  perform pg_temp.expect('V15d so the check from the screen''s copy is refused',
    pg_temp.as_user('mgr', format('select public.verify_document_compliance(%L, ''sighted_original'', %L::timestamptz)', pg_temp.id('d_seen'), now() - interval '1 day')),
    'err:40001:credential_changed');
  perform pg_temp.check('V12 the old one-argument functions are gone',
    to_regprocedure('public.verify_employee_qualification(uuid)') is null and to_regprocedure('public.verify_document_compliance(uuid)') is null
    and to_regprocedure('public.verify_employee_qualification(uuid, text)') is null and to_regprocedure('public.verify_document_compliance(uuid, text)') is null
    and to_regprocedure('public.record_screening_verification(uuid, text, text, text, date, text, text, text)') is null);
end $$;

-- ---- D: what the participant sees -------------------------------------------------------------------------------
create function pg_temp.seen(p_who text, p_shift text) returns text language sql as $f$
  select pg_temp.as_user(p_who, format('select string_agg(kind || '':'' || code || ''='' || status, '','' order by kind, code) from public.worker_credentials(%L::uuid)', pg_temp.id(p_shift)));
$f$;
create function pg_temp.line(p_shift text, p_code text, p_kind text default null) returns text language sql as $f$
  select pg_temp.as_user('part', format('select string_agg(concat_ws(''|'', status, coalesce(checked_on::text, ''-''), coalesce(checked_by, ''-''), coalesce(method, ''-''), coalesce(expires_on::text, ''-'')), '';'') '
                                        'from public.worker_credentials(%L::uuid) where code = %L and (%L::text is null or kind = %L)',
                                        pg_temp.id(p_shift), p_code, p_kind, p_kind));
$f$;

do $$
declare tz text := public.tenant_tz(pg_temp.id('t'));
        wren constant text := 'ok:clearance:ndis_worker_screening=cleared,document:ahpra_registration=not_verified,document:cert_iii=verified,'
                              'document:cert_iv=not_verified,document:first_aid_cpr=not_verified,document:manual_handling=verified,'
                              'document:police_check=verified,document:working_with_children=not_verified,'
                              'qualification:aged_care_quality_standards=not_verified,qualification:asthma_first_aid=not_verified,'
                              'qualification:cpr=not_verified,'
                              'qualification:first_aid=verified,qualification:manual_handling=expired,'
                              'qualification:medication_management=not_verified,qualification:palliative_care=not_verified';
        v_state text;
begin
  perform pg_temp.expect('D1 the participant sees the clearance and each credential''s status', pg_temp.seen('part', 's'), wren);
  perform pg_temp.expect('D2 a checked credential: when, by whom, how, and its expiry', pg_temp.line('s', 'first_aid'),
    'ok:verified|' || ((now() - interval '3 days') at time zone tz)::date || '|Mia Manager|sighted_original|' || (current_date + 400));
  perform pg_temp.expect('D3 one not checked has no checker', pg_temp.line('s', 'cpr'), 'ok:not_verified|-|-|-|' || (current_date + 300));
  perform pg_temp.expect('D4 the clearance: when and by whom it was confirmed on the screening database', pg_temp.line('s', 'ndis_worker_screening'),
    'ok:cleared|' || ((now() - interval '10 days') at time zone tz)::date || '|Mia Manager|screening_database|' || (current_date + 1000));
  perform pg_temp.expect('D5 a checker with no name is a staff member, never their email', pg_temp.line('s', 'police_check'),
    'ok:verified|' || ((now() - interval '5 days') at time zone tz)::date || '|A staff member|issuer_confirmed|' || (current_date + 200));
  perform pg_temp.expect('D6 an expired credential shows no check', pg_temp.line('s', 'manual_handling', 'qualification'), 'ok:expired|-|-|-|' || (current_date - 10));
  perform pg_temp.expect('D7 an expired check doesn''t stand for a newer document of the type', pg_temp.line('s', 'ahpra_registration'),
    'ok:not_verified|-|-|-|' || (current_date + 700));
  perform pg_temp.expect('D7b a document checked just now', pg_temp.line('s', 'cert_iii'),
    'ok:verified|' || (now() at time zone tz)::date || '|admin|sighted_original|-');
  perform pg_temp.expect('D8 their family see it', pg_temp.seen('fam', 's'), wren);
  perform pg_temp.expect('D9 their assigned coordinator sees it', pg_temp.seen('coord', 's'), wren);
  perform pg_temp.expect('D10 office staff see it', pg_temp.seen('admin', 's'), wren);
  perform pg_temp.expect('D11 another participant is refused', pg_temp.seen('other_part', 's'), 'err:42501');
  perform pg_temp.expect('D12 a coordinator of another client is refused', pg_temp.seen('coord_other', 's'), 'err:42501');
  perform pg_temp.expect('D13 a worker is refused', pg_temp.seen('wu', 's'), 'err:42501');
  perform pg_temp.expect('D14 another organisation''s staff are refused', pg_temp.seen('admin_o', 's'), 'err:42501');
  perform pg_temp.expect('D15 an auditor is refused', pg_temp.seen('auditor', 's'), 'err:42501');
  perform pg_temp.expect('D15b an auditor who also holds a staff role is refused', pg_temp.seen('auditor_mgr', 's'), 'err:42501');
  perform pg_temp.expect('D16 while being offered, the worker it is offered to', pg_temp.seen('part', 's_offer'), wren);
  perform pg_temp.expect('D17 no worker, nothing', pg_temp.seen('part', 's_empty'), 'ok:');
  perform pg_temp.expect('D18 an application in process is not cleared, without detail', pg_temp.line('s_w2', 'ndis_worker_screening'), 'ok:not_cleared|-|-|-|-');
  perform pg_temp.expect('D19 no screening record is not cleared', pg_temp.line('s_none', 'ndis_worker_screening'), 'ok:not_cleared|-|-|-|-');
  perform pg_temp.expect('D20 a lapsed clearance is expired, with its expiry only', pg_temp.line('s_exp', 'ndis_worker_screening'),
    'ok:expired|-|-|-|' || (current_date - 5));
  perform pg_temp.expect('D21 a check with no method recorded is not shown as checked', pg_temp.line('s_none', 'first_aid'),
    'ok:not_verified|-|-|-|' || (current_date + 100));
  perform pg_temp.expect('D22 the worker with nothing else: the clearance and their credentials', pg_temp.seen('part', 's_none'),
    'ok:clearance:ndis_worker_screening=not_cleared,document:police_check=not_verified,qualification:cpr=verified,qualification:first_aid=not_verified');
  perform pg_temp.expect('D7c a document marked checked while still awaiting review is not checked', pg_temp.line('s', 'first_aid_cpr'),
    'ok:not_verified|-|-|-|' || (current_date + 300));
  perform pg_temp.expect('D7d a current checked document stands over a newer unchecked one', pg_temp.line('s', 'manual_handling', 'document'),
    'ok:verified|' || ((now() - interval '30 days') at time zone tz)::date || '|Mia Manager|sighted_original|' || (current_date + 100));
  perform pg_temp.expect('D24 a clearance imported from a document is on record, not confirmed', pg_temp.line('s_bf', 'ndis_worker_screening'),
    'ok:unconfirmed|-|-|-|' || (current_date + 600));
  perform pg_temp.expect('D25 a clearance the worker recorded themself is not confirmed', pg_temp.line('s_mgr', 'ndis_worker_screening'),
    'ok:unconfirmed|-|-|-|' || (current_date + 500));
  perform pg_temp.expect('D26 an aged care check is on record, not confirmed on the NDIS database', pg_temp.line('s_rec', 'ndis_worker_screening'),
    'ok:unconfirmed|-|-|-|' || (current_date + 700));
  -- D23 anon cannot run it
  insert into cr_res values ('D23');
  perform set_config('role', 'anon', true);
  begin
    perform 1 from public.worker_credentials(pg_temp.id('s'));
    insert into cr_fail values ('[D23 anon ran worker_credentials]');
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate;
    if v_state <> '42501' then insert into cr_fail values (coalesce('[D23 anon refused with ' || v_state || ']', '[D23]')); end if;
  end;
  perform set_config('role', 'postgres', true);
  reset role;
end $$;

-- ---- M: the migration's clean-up of checks from before the guard ------------------------------------------------------
do $$
declare v jsonb;
begin
  v := public._clear_unguarded_credential_checks();
  perform pg_temp.check('M1 it says how many it cleared', (v ->> 'qualifications')::int >= 2 and (v ->> 'documents')::int >= 1, coalesce(v::text, 'null'));
  perform pg_temp.check('M2 a check with no method is cleared',
    (select verified_at is null and verified_by is null from public.employee_qualifications where id = pg_temp.id('q_forged')));
  perform pg_temp.check('M3 with an audit entry holding what it was',
    exists (select 1 from public.audit_logs a where a.action = 'qualification_check_cleared' and a.entity_id = pg_temp.id('q_forged')
              and a.old_data ->> 'verified_by' = pg_temp.id('mgr')::text and a.old_data ? 'verified_at' and a.user_id is null));
  perform pg_temp.check('M4 a check made through a verify function stands',
    (select verified_by = pg_temp.id('mgr') and verification_method = 'issuer_register' from public.employee_qualifications where id = pg_temp.id('q_audited')));
  perform pg_temp.check('M5 a document check with no method is cleared',
    (select verified_at is null and verified_by is null from public.document_compliance where id = pg_temp.id('d_forged')));
  perform pg_temp.check('M6 with an audit entry',
    exists (select 1 from public.audit_logs a where a.action = 'document_check_cleared' and a.entity_id = pg_temp.id('d_forged')
              and a.old_data ->> 'verified_by' = pg_temp.id('mgr')::text));
  perform pg_temp.check('M7 a document check made through a verify function stands',
    (select verified_by = pg_temp.id('mgr') from public.document_compliance where id = pg_temp.id('d_audited')));
  perform pg_temp.check('M8 the checks this suite made through the verify functions stand',
    (select verification_method = 'issuer_register' from public.employee_qualifications where id = pg_temp.id('q_w2'))
    and (select verification_method = 'sighted_original' from public.document_compliance where id = pg_temp.id('d_cert')));
  v := public._clear_unguarded_credential_checks();
  perform pg_temp.check('M9 running it again clears nothing more', v = '{"qualifications": 0, "documents": 0}'::jsonb, coalesce(v::text, 'null'));
  perform pg_temp.check('M10 no client or service role can run it',
    not has_function_privilege('authenticated', 'public._clear_unguarded_credential_checks()', 'execute')
    and not has_function_privilege('service_role', 'public._clear_unguarded_credential_checks()', 'execute'));
end $$;

-- ---- K: grants ------------------------------------------------------------------------------------------------------
do $$
begin
  perform pg_temp.check('K1 anon can''t run the verify, recording or display functions',
    not has_function_privilege('anon', 'public.record_screening_verification(uuid, text, text, text, date, text, text, text, text)', 'execute') and
    not has_function_privilege('anon', 'public.verify_employee_qualification(uuid, text, timestamptz)', 'execute')
    and not has_function_privilege('anon', 'public.verify_document_compliance(uuid, text, timestamptz)', 'execute')
    and not has_function_privilege('anon', 'public.worker_credentials(uuid)', 'execute'));
  perform pg_temp.check('K2 signed-in users can''t run the helpers',
    not has_function_privilege('authenticated', 'public._credential_checker_name(uuid)', 'execute')
    and not has_function_privilege('authenticated', 'public._credential_document_types()', 'execute')
    and not has_function_privilege('authenticated', 'public.tg_credential_verification_guard()', 'execute'));
  perform pg_temp.check('K3 the guard is on both tables, enabled',
    (select count(*) from pg_trigger where tgname = 'trg_credential_verification_guard' and tgenabled = 'O'
        and tgrelid in ('public.employee_qualifications'::regclass, 'public.document_compliance'::regclass)) = 2);
end $$;

-- ---- result ---------------------------------------------------------------------------------------------------------
do $$
declare fails text := ''; r record; n int;
begin
  for r in select msg from cr_fail loop
    fails := fails || coalesce(r.msg || ' ', '[platform_worker_credentials_regression.sql: failure (message had a NULL part)]');
  end loop;
  select count(*) into n from cr_res;
  if n < 96 then
    fails := fails || coalesce('[only ' || n || ' probes ran]', '[platform_worker_credentials_regression.sql: probe count (message had a NULL part)]');
  end if;
  if fails is distinct from '' then
    raise exception 'platform worker credentials regression FAILED: %', coalesce(fails, '[platform_worker_credentials_regression.sql: NULL failure list]');
  end if;
  raise notice 'platform worker credentials regression PASS (% probes)', n;
end $$;

rollback;

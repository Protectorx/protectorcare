-- 20261224000600_qualification_checks_follow_the_file: a manager's check (verified_by / verified_at) is of one file.
-- Runs in CI against a database built from migrations; everything is rolled back. Fixture names start with 'wup-' /
-- 'WUP' so they are recognisable.
--
-- Pins:
--   V  verify_employee_qualification(_qualification_id, _document_url): refused with 'certificate_changed' (errcode
--      P0001) when the qualification names another file than the one the manager's page showed (a stale file, or none
--      where there is one, or one where there is none), with nothing ticked or logged; ticks the file it names, and the
--      qualification_verified entry records that file (with the expiry and AI read, as before); a qualification with
--      no file is still ticked with none; staff of another organisation and the worker themself are refused 'not
--      allowed', with a stale file too (the refusal says nothing about the file); a deleted qualification is not
--      ticked ('not allowed'), with its own file too; the one-argument version is gone; security definer, its
--      search_path, executable by authenticated and not anon. (That the tick holds the row against a concurrent upload,
--      and is refused once the upload lands, is pinned with two sessions in backend/tests/api/worker_uploads.rs.)
--   S  set_qualification_document_url, on the caller's own qualification (a worker with a web login): a new file
--      clears the manager's check and the AI read, writes worker_qualification_document_uploaded (the old file, check
--      and AI read; the new file, via 'web') and tells the organisation's managers (not another organisation's) in the
--      phone upload's words, all four of them ("a" / "a new" by whether there was a file before, '' counting as none;
--      "its check was cleared" by whether it was checked); the same file again changes nothing (no entry, no
--      notification, the check and AI read kept); removing the file clears the check too, and is worded by whether it
--      was checked; a manager who is also the employee is treated as the employee; staff replacing another employee's
--      file keep the check, with no entry and no notification (the owner's question, README); a login whose employee
--      record was deleted, or that moved to another organisation, is no longer that employee (refused, nothing
--      changed, nobody told). (The self branch's row lock against a concurrent tick: backend/tests/api/worker_uploads.rs.)
--   G  a client's own write (the data API) never sets the tick, the AI read, the file or the deletion: a worker's
--      PATCH of verified_by / verified_at, ai_read / ai_read_at, document_url or deleted_at (soft-deleting the current
--      row, un-deleting an older checked one) is refused 42501 'employee_qualifications: <column> is set by the platform
--      only', as is an INSERT that carries any of them (a qualification that is already checked, or one with a file),
--      and staff's own PATCH of verified_*; nothing changes; the worker still edits the rest of their own row (notes),
--      the service role (the Rust service) still writes them, and a login of another organisation in verified_by is
--      still refused by the person guard first (the guard runs after trg_person_refs_guard and trg_storage_path_guard);
--      on a checked row a client's UPDATE of what the check vouches for (qualification_type, expiry_date,
--      qualification_number, issue_date, issuing_state, employee_id) is refused 42501 '<column> of a checked
--      qualification is set by the platform only', the worker's (a type swap to a checked police check) and staff's
--      (moving it to another employee) alike, while an unchecked row's details stay the worker's to edit; and
--      worker_qualification_document_uploaded is one of audit_server_only_actions()
--   P  worker_mobile_set_qualification_document_url (the Supabase edge function's phone upload, service role only): a
--      new file clears the check and the AI read, writes the entry (the worker's login, via 'worker_mobile') and tells
--      the managers in the same words; the same file again changes nothing; not executable by anon or authenticated

\set ON_ERROR_STOP on
begin;

-- Runs one statement as an authenticated login and answers 'ok' or 'err:<sqlstate>:<message>'. What the statement
-- did stays (a refusal undoes only its own statement).
create function pg_temp.qcf_as(p_uid uuid, p_sql text) returns text
language plpgsql as $f$
declare
  v_out text;
  v_state text;
  v_msg text;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  begin
    execute p_sql;
    v_out := 'ok';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
    v_out := 'err:' || v_state || ':' || v_msg;
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('request.jwt.claims', null, true);
  return coalesce(v_out, 'err:<null>');
end $f$;

do $$
declare
  v_tag text := substr(md5(random()::text), 1, 8);
  v_ta uuid; v_tb uuid;
  v_mgr uuid := gen_random_uuid(); v_wrk uuid := gen_random_uuid(); v_mgr_b uuid := gen_random_uuid();
  v_e uuid; v_e_mgr uuid;
  v_qv uuid; v_qn uuid; v_qs uuid; v_qf uuid; v_qt uuid; v_qm uuid;
  v_old text; v_new text; v_path text; v_path2 text;
  v_r text; v_s text; v_n int; v_m int; v_j jsonb; v_k jsonb; v_u uuid;
  v_read jsonb := '{"expiry_date": "2028-01-01", "number": "FA-1"}';
  v_verify text := 'select public.verify_employee_qualification(%L, %L)';
  v_set text := 'select public.set_qualification_document_url(%L, %L)';
  v_oid oid;
  v_told text;
  v_tok text := 'wup-qcf-tok-' || md5(random()::text);
  v_wrk2 uuid := gen_random_uuid(); v_e2 uuid; v_q2 uuid; v_qd uuid; v_qo uuid; v_qg uuid; v_qp uuid;
  v_col text; v_stmt text; v_refused text := 'err:42501:employee_qualifications: %s is set by the platform only';
  v_refused_checked text := 'err:42501:employee_qualifications: %s of a checked qualification is set by the platform only';
  v_qk uuid; v_ql uuid;
  fails text := '';
begin
  insert into public.tenants (name, slug, plan) values ('WUP QCF A', 'wup-qcf-a-' || v_tag, 'business') returning id into v_ta;
  insert into public.tenants (name, slug, plan) values ('WUP QCF B', 'wup-qcf-b-' || v_tag, 'business') returning id into v_tb;
  insert into auth.users (id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, aud, role)
  values (v_mgr, 'wup-qcf-mgr-' || v_tag || '@example.test', 'x', now(), '{}'::jsonb, '{}'::jsonb, 'authenticated', 'authenticated'),
         (v_wrk, 'wup-qcf-wrk-' || v_tag || '@example.test', 'x', now(), '{}'::jsonb, '{}'::jsonb, 'authenticated', 'authenticated'),
         (v_mgr_b, 'wup-qcf-mgrb-' || v_tag || '@example.test', 'x', now(), '{}'::jsonb, '{}'::jsonb, 'authenticated', 'authenticated');
  insert into public.profiles (id, tenant_id, full_name)
  values (v_mgr, v_ta, 'WUP Grace'), (v_wrk, v_ta, 'WUP Alice'), (v_mgr_b, v_tb, 'WUP Brook')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role) values (v_mgr, 'manager'), (v_mgr_b, 'manager') on conflict do nothing;
  insert into public.employees (tenant_id, full_name, email, is_active, user_id)
  values (v_ta, 'WUP Alice', 'wup-qcf-alice-' || v_tag || '@example.test', true, v_wrk) returning id into v_e;
  insert into public.employees (tenant_id, full_name, email, is_active, user_id)
  values (v_ta, 'WUP Grace', 'wup-qcf-grace-' || v_tag || '@example.test', true, v_mgr) returning id into v_e_mgr;

  -- ---- V: verify_employee_qualification ticks the file the manager saw -----------------------------------------------
  -- the page showed v_old; the phone has since replaced it with v_new (and it was read)
  insert into public.employee_qualifications (tenant_id, employee_id, qualification_type, expiry_date, ai_read, ai_read_at)
  values (v_ta, v_e, 'first_aid', current_date + 300, v_read, now()) returning id into v_qv;
  v_old := v_ta || '/' || v_e || '/' || v_qv || '/1-old.pdf';
  v_new := v_ta || '/' || v_e || '/' || v_qv || '/2-new.pdf';
  update public.employee_qualifications set document_url = v_new where id = v_qv;

  v_r := pg_temp.qcf_as(v_mgr, format(v_verify, v_qv, v_old));
  if v_r is distinct from 'err:P0001:certificate_changed' then
    fails := fails || coalesce('[V1 a tick for the replaced file: ' || v_r || '] ', '[qcf V1 stale failure (message had a NULL part)]');
  end if;
  v_r := pg_temp.qcf_as(v_mgr, format(v_verify, v_qv, null));
  if v_r is distinct from 'err:P0001:certificate_changed' then
    fails := fails || coalesce('[V1 a tick for no file where there is one: ' || v_r || '] ', '[qcf V1 none failure (message had a NULL part)]');
  end if;
  select count(*) into v_n from public.employee_qualifications where id = v_qv and (verified_by is not null or verified_at is not null);
  select count(*) into v_m from public.audit_logs where entity_id = v_qv and action = 'qualification_verified';
  if v_n is distinct from 0 or v_m is distinct from 0 then
    fails := fails || coalesce(format('[V1 a refused tick left %s ticked rows and %s entries] ', v_n, v_m), '[qcf V1 nothing failure (message had a NULL part)]');
  end if;

  -- staff of another organisation, and the worker themself: refused, saying nothing about the file
  v_r := pg_temp.qcf_as(v_mgr_b, format(v_verify, v_qv, v_new));
  if v_r is distinct from 'err:P0001:not allowed' then
    fails := fails || coalesce('[V2 manager of B ticks A''s certificate: ' || v_r || '] ', '[qcf V2 b failure (message had a NULL part)]');
  end if;
  v_r := pg_temp.qcf_as(v_mgr_b, format(v_verify, v_qv, v_old));
  if v_r is distinct from 'err:P0001:not allowed' then
    fails := fails || coalesce('[V2 manager of B with a stale file: ' || v_r || '] ', '[qcf V2 b stale failure (message had a NULL part)]');
  end if;
  v_r := pg_temp.qcf_as(v_wrk, format(v_verify, v_qv, v_new));
  if v_r is distinct from 'err:P0001:not allowed' then
    fails := fails || coalesce('[V2 the worker ticks their own: ' || v_r || '] ', '[qcf V2 worker failure (message had a NULL part)]');
  end if;
  if exists (select 1 from public.employee_qualifications where id = v_qv and verified_at is not null) then
    fails := fails || coalesce('[V2 a refused tick ticked] ', '[qcf V2 row failure (message had a NULL part)]');
  end if;

  -- the file the page showed is the file the qualification names: ticked, and the entry records the file
  v_r := pg_temp.qcf_as(v_mgr, format(v_verify, v_qv, v_new));
  if v_r is distinct from 'ok' then
    fails := fails || coalesce('[V3 the tick for the current file: ' || v_r || '] ', '[qcf V3 call failure (message had a NULL part)]');
  end if;
  select verified_by into v_u from public.employee_qualifications where id = v_qv and verified_at is not null;
  if v_u is distinct from v_mgr then
    fails := fails || coalesce('[V3 verified_by ' || coalesce(v_u::text, 'null') || '] ', '[qcf V3 row failure (message had a NULL part)]');
  end if;
  select count(*), max(new_data::text)::jsonb, max(user_id::text)::uuid into v_n, v_j, v_u
    from public.audit_logs
   where entity_id = v_qv and action = 'qualification_verified' and entity_type = 'employee_qualification' and tenant_id = v_ta;
  if v_n is distinct from 1 or v_u is distinct from v_mgr
     or v_j is distinct from jsonb_build_object('expiry_date', current_date + 300, 'ai_read', v_read, 'document_url', v_new) then
    fails := fails || coalesce(format('[V3 the entry: %s rows, user %s, %s] ', v_n, v_u, v_j), '[qcf V3 entry failure (message had a NULL part)]');
  end if;

  -- a qualification with no file is still ticked with none, and not with a file it does not name
  insert into public.employee_qualifications (tenant_id, employee_id, qualification_type, expiry_date)
  values (v_ta, v_e, 'police_check', current_date + 300) returning id into v_qn;
  v_r := pg_temp.qcf_as(v_mgr, format(v_verify, v_qn, v_old));
  if v_r is distinct from 'err:P0001:certificate_changed' then
    fails := fails || coalesce('[V4 a tick for a file where there is none: ' || v_r || '] ', '[qcf V4 file failure (message had a NULL part)]');
  end if;
  v_r := pg_temp.qcf_as(v_mgr, format(v_verify, v_qn, null));
  select count(*) into v_n from public.audit_logs where entity_id = v_qn and action = 'qualification_verified'
     and new_data ? 'document_url' and new_data -> 'document_url' = 'null'::jsonb;
  if v_r is distinct from 'ok' or v_n is distinct from 1
     or not exists (select 1 from public.employee_qualifications where id = v_qn and verified_by = v_mgr) then
    fails := fails || coalesce(format('[V4 no file, ticked with none: %s, %s entries] ', v_r, v_n), '[qcf V4 none failure (message had a NULL part)]');
  end if;

  -- a deleted qualification is not ticked, not even with its own file: nothing ticked, nothing logged
  insert into public.employee_qualifications (tenant_id, employee_id, qualification_type, expiry_date, document_url, deleted_at)
  values (v_ta, v_e, 'police_check', current_date + 100, v_ta || '/' || v_e || '/gone/1-police.pdf', now()) returning id into v_qd;
  v_r := pg_temp.qcf_as(v_mgr, format(v_verify, v_qd, v_ta || '/' || v_e || '/gone/1-police.pdf'));
  if v_r is distinct from 'err:P0001:not allowed'
     or exists (select 1 from public.employee_qualifications where id = v_qd and (verified_by is not null or verified_at is not null))
     or exists (select 1 from public.audit_logs where entity_id = v_qd) then
    fails := fails || coalesce('[V6 a deleted qualification ticked: ' || v_r || '] ', '[qcf V6 failure (message had a NULL part)]');
  end if;

  -- the catalogue: one version, two arguments, definer, search_path, grants (the lock: worker_uploads.rs)
  if to_regprocedure('public.verify_employee_qualification(uuid)') is not null then
    fails := fails || coalesce('[V5 the one-argument verify_employee_qualification(uuid) is still there] ', '[qcf V5 old failure (message had a NULL part)]');
  end if;
  v_oid := to_regprocedure('public.verify_employee_qualification(uuid, text)');
  if v_oid is null then
    fails := fails || coalesce('[V5 verify_employee_qualification(uuid, text) is missing] ', '[qcf V5 new failure (message had a NULL part)]');
  else
    select format('definer %s, config %s, anon %s, authenticated %s', p.prosecdef, array_to_string(p.proconfig, ';'),
                  has_function_privilege('anon', p.oid, 'execute'), has_function_privilege('authenticated', p.oid, 'execute'))
      into v_s from pg_proc p where p.oid = v_oid;
    if v_s is distinct from 'definer t, config search_path=public, pg_catalog, anon f, authenticated t' then
      fails := fails || coalesce('[V5 ' || v_s || '] ', '[qcf V5 shape failure (message had a NULL part)]');
    end if;
  end if;

  -- ---- S: set_qualification_document_url on the caller's own qualification -----------------------------------------
  -- a screening a manager checked and that was read, replaced by the worker through a web login
  insert into public.employee_qualifications (tenant_id, employee_id, qualification_type, expiry_date, ai_read, ai_read_at, verified_by, verified_at)
  values (v_ta, v_e, 'ndis_worker_screening', current_date + 300, v_read, now(), v_mgr, now()) returning id into v_qs;
  v_path := v_ta || '/' || v_e || '/' || v_qs || '/1-screening.pdf';
  v_path2 := v_ta || '/' || v_e || '/' || v_qs || '/2-screening.pdf';
  update public.employee_qualifications set document_url = v_path where id = v_qs;

  v_r := pg_temp.qcf_as(v_wrk, format(v_set, v_qs, v_path2));
  if v_r is distinct from 'ok' then
    fails := fails || coalesce('[S1 the worker''s web upload: ' || v_r || '] ', '[qcf S1 call failure (message had a NULL part)]');
  end if;
  select format('%s|%s|%s|%s|%s', document_url, verified_by, verified_at, ai_read, ai_read_at) into v_s
    from public.employee_qualifications where id = v_qs;
  if v_s is distinct from v_path2 || '||||' then
    fails := fails || coalesce('[S1 the new file kept the old file''s check or AI read (file|verified_by|verified_at|ai_read|ai_read_at): ' || v_s || '] ', '[qcf S1 row failure (message had a NULL part)]');
  end if;
  select count(*), max(old_data::text)::jsonb, max(new_data::text)::jsonb, max(user_id::text)::uuid into v_n, v_j, v_k, v_u
    from public.audit_logs
   where entity_id = v_qs and action = 'worker_qualification_document_uploaded' and entity_type = 'employee_qualification'
     and tenant_id = v_ta;
  if v_n is distinct from 1 or v_u is distinct from v_wrk
     or v_j ->> 'document_url' is distinct from v_path or v_j ->> 'verified_by' is distinct from v_mgr::text
     or v_j -> 'verified_at' is null or v_j -> 'verified_at' = 'null'::jsonb or v_j -> 'ai_read' is distinct from v_read
     or v_k is distinct from jsonb_build_object('document_url', v_path2, 'verification_cleared', true, 'ai_read_cleared', true, 'via', 'web') then
    fails := fails || coalesce(format('[S2 the entry: %s rows, user %s, old %s, new %s] ', v_n, v_u, v_j, v_k), '[qcf S2 failure (message had a NULL part)]');
  end if;
  v_told := 'Certificate uploaded|WUP Alice uploaded a new ndis worker screening — its check was cleared; tick it off when checked.|info|/hr/employees/' || v_e;
  select string_agg(concat_ws('|', title, message, type, link), ' / ' order by created_at, message) into v_s
    from public.notifications where user_id = v_mgr and link = '/hr/employees/' || v_e;
  if v_s is distinct from v_told then
    fails := fails || coalesce('[S3 the managers are told: ' || coalesce(v_s, 'nothing') || '] ', '[qcf S3 failure (message had a NULL part)]');
  end if;
  if exists (select 1 from public.notifications where user_id = v_mgr_b) then
    fails := fails || coalesce('[S3 another organisation''s manager was told] ', '[qcf S3 b failure (message had a NULL part)]');
  end if;

  -- the same file again changes nothing: checked and read since, they stay; no entry, no notification
  update public.employee_qualifications set verified_by = v_mgr, verified_at = now(), ai_read = v_read, ai_read_at = now() where id = v_qs;
  select count(*) into v_n from public.audit_logs where entity_id = v_qs;
  select count(*) into v_m from public.notifications where link = '/hr/employees/' || v_e;
  v_r := pg_temp.qcf_as(v_wrk, format(v_set, v_qs, v_path2));
  if v_r is distinct from 'ok'
     or not exists (select 1 from public.employee_qualifications where id = v_qs and document_url = v_path2 and verified_by = v_mgr
                      and verified_at is not null and ai_read = v_read and ai_read_at is not null)
     or (select count(*) from public.audit_logs where entity_id = v_qs) is distinct from v_n::bigint
     or (select count(*) from public.notifications where link = '/hr/employees/' || v_e) is distinct from v_m::bigint then
    fails := fails || coalesce('[S4 the same file again changed something: ' || v_r || '] ', '[qcf S4 failure (message had a NULL part)]');
  end if;

  -- removing the file clears the check too, with an entry and a notification
  v_r := pg_temp.qcf_as(v_wrk, format(v_set, v_qs, null));
  select count(*), max(new_data::text)::jsonb into v_n, v_k from public.audit_logs
   where entity_id = v_qs and action = 'worker_qualification_document_uploaded' and old_data ->> 'document_url' = v_path2;
  select string_agg(concat_ws('|', title, message), ' / ') into v_s from public.notifications
   where user_id = v_mgr and link = '/hr/employees/' || v_e and title = 'Certificate removed';
  if v_r is distinct from 'ok'
     or not exists (select 1 from public.employee_qualifications where id = v_qs and document_url is null and verified_by is null
                      and verified_at is null and ai_read is null and ai_read_at is null)
     or v_n is distinct from 1
     or v_k is distinct from jsonb_build_object('document_url', null, 'verification_cleared', true, 'ai_read_cleared', true, 'via', 'web')
     or v_s is distinct from 'Certificate removed|WUP Alice removed the file of their ndis worker screening — its check was cleared.' then
    fails := fails || coalesce(format('[S5 removal: %s, %s entries, %s, %s] ', v_r, v_n, v_k, v_s), '[qcf S5 failure (message had a NULL part)]');
  end if;

  -- the first file of an unchecked qualification, as the phone words it
  insert into public.employee_qualifications (tenant_id, employee_id, qualification_type, expiry_date)
  values (v_ta, v_e, 'cpr', current_date + 300) returning id into v_qt;
  v_r := pg_temp.qcf_as(v_wrk, format(v_set, v_qt, v_ta || '/' || v_e || '/' || v_qt || '/1-cpr.pdf'));
  select max(new_data::text)::jsonb into v_k from public.audit_logs where entity_id = v_qt and action = 'worker_qualification_document_uploaded';
  select string_agg(message, ' / ') into v_s from public.notifications
   where user_id = v_mgr and link = '/hr/employees/' || v_e and message like '% cpr %';
  if v_r is distinct from 'ok'
     or v_k is distinct from jsonb_build_object('document_url', v_ta || '/' || v_e || '/' || v_qt || '/1-cpr.pdf',
                                                'verification_cleared', false, 'ai_read_cleared', false, 'via', 'web')
     or v_s is distinct from 'WUP Alice uploaded a cpr — tick it off when checked.' then
    fails := fails || coalesce(format('[S6 a first file: %s, %s, %s] ', v_r, v_k, v_s), '[qcf S6 failure (message had a NULL part)]');
  end if;

  -- a manager who is also the employee, replacing their own checked file: treated as the employee
  insert into public.employee_qualifications (tenant_id, employee_id, qualification_type, expiry_date, verified_by, verified_at)
  values (v_ta, v_e_mgr, 'first_aid', current_date + 300, v_mgr, now()) returning id into v_qm;
  update public.employee_qualifications set document_url = v_ta || '/' || v_e_mgr || '/' || v_qm || '/1-own.pdf' where id = v_qm;
  v_r := pg_temp.qcf_as(v_mgr, format(v_set, v_qm, v_ta || '/' || v_e_mgr || '/' || v_qm || '/2-own.pdf'));
  if v_r is distinct from 'ok'
     or not exists (select 1 from public.employee_qualifications where id = v_qm and verified_at is null and verified_by is null)
     or not exists (select 1 from public.audit_logs where entity_id = v_qm and action = 'worker_qualification_document_uploaded'
                      and user_id = v_mgr and new_data ->> 'via' = 'web') then
    fails := fails || coalesce('[S7 a manager replacing their own checked file kept the check: ' || v_r || '] ', '[qcf S7 failure (message had a NULL part)]');
  end if;

  -- staff replacing an employee's file keep the check (the owner's question): no entry, no notification
  insert into public.employee_qualifications (tenant_id, employee_id, qualification_type, expiry_date, ai_read, ai_read_at, verified_by, verified_at)
  values (v_ta, v_e, 'manual_handling', current_date + 300, v_read, now(), v_mgr, now()) returning id into v_qf;
  update public.employee_qualifications set document_url = v_ta || '/' || v_e || '/' || v_qf || '/1-mh.pdf' where id = v_qf;
  select count(*) into v_m from public.notifications where link = '/hr/employees/' || v_e;
  v_r := pg_temp.qcf_as(v_mgr, format(v_set, v_qf, v_ta || '/' || v_e || '/' || v_qf || '/2-mh.pdf'));
  if v_r is distinct from 'ok'
     or not exists (select 1 from public.employee_qualifications where id = v_qf and document_url = v_ta || '/' || v_e || '/' || v_qf || '/2-mh.pdf'
                      and verified_by = v_mgr and verified_at is not null and ai_read = v_read)
     or exists (select 1 from public.audit_logs where entity_id = v_qf and action = 'worker_qualification_document_uploaded')
     or (select count(*) from public.notifications where link = '/hr/employees/' || v_e) is distinct from v_m::bigint then
    fails := fails || coalesce('[S8 staff replacing an employee''s file: ' || v_r || '] ', '[qcf S8 failure (message had a NULL part)]');
  end if;

  -- the other wordings: a file before and no check ("a new", nothing cleared); the removal of an unchecked file; a
  -- check and no file before ("a", the check cleared); '' as the file before counts as none
  insert into public.employee_qualifications (tenant_id, employee_id, qualification_type, expiry_date, document_url)
  values (v_ta, v_e, 'medication_management', current_date + 300, v_ta || '/' || v_e || '/mm/1-mm.pdf') returning id into v_qo;
  v_r := pg_temp.qcf_as(v_wrk, format(v_set, v_qo, v_ta || '/' || v_e || '/mm/2-mm.pdf'));
  select string_agg(message, ' / ') into v_s from public.notifications
   where user_id = v_mgr and link = '/hr/employees/' || v_e and message like '% medication management %';
  select max(new_data::text)::jsonb into v_k from public.audit_logs where entity_id = v_qo and action = 'worker_qualification_document_uploaded';
  if v_r is distinct from 'ok' or v_s is distinct from 'WUP Alice uploaded a new medication management — tick it off when checked.'
     or v_k ->> 'verification_cleared' is distinct from 'false' then
    fails := fails || coalesce(format('[S9 a new file, no check: %s, %s, %s] ', v_r, v_s, v_k), '[qcf S9 failure (message had a NULL part)]');
  end if;
  v_r := pg_temp.qcf_as(v_wrk, format(v_set, v_qo, null));
  select string_agg(concat_ws('|', title, message), ' / ') into v_s from public.notifications
   where user_id = v_mgr and link = '/hr/employees/' || v_e and title = 'Certificate removed' and message like '% medication management%';
  if v_r is distinct from 'ok' or v_s is distinct from 'Certificate removed|WUP Alice removed the file of their medication management.' then
    fails := fails || coalesce(format('[S11 removing an unchecked file: %s, %s] ', v_r, v_s), '[qcf S11 failure (message had a NULL part)]');
  end if;
  insert into public.employee_qualifications (tenant_id, employee_id, qualification_type, expiry_date, verified_by, verified_at)
  values (v_ta, v_e, 'dementia_training', current_date + 300, v_mgr, now()) returning id into v_qo;
  v_r := pg_temp.qcf_as(v_wrk, format(v_set, v_qo, v_ta || '/' || v_e || '/dt/1-dt.pdf'));
  select string_agg(message, ' / ') into v_s from public.notifications
   where user_id = v_mgr and link = '/hr/employees/' || v_e and message like '% dementia training %';
  if v_r is distinct from 'ok' or v_s is distinct from 'WUP Alice uploaded a dementia training — its check was cleared; tick it off when checked.'
     or not exists (select 1 from public.employee_qualifications where id = v_qo and verified_by is null and verified_at is null) then
    fails := fails || coalesce(format('[S10 a checked qualification''s first file: %s, %s] ', v_r, v_s), '[qcf S10 failure (message had a NULL part)]');
  end if;
  insert into public.employee_qualifications (tenant_id, employee_id, qualification_type, expiry_date, document_url)
  values (v_ta, v_e, 'asthma_first_aid', current_date + 300, '') returning id into v_qo;
  v_r := pg_temp.qcf_as(v_wrk, format(v_set, v_qo, v_ta || '/' || v_e || '/af/1-af.pdf'));
  select string_agg(message, ' / ') into v_s from public.notifications
   where user_id = v_mgr and link = '/hr/employees/' || v_e and message like '% asthma first aid %';
  if v_r is distinct from 'ok' or v_s is distinct from 'WUP Alice uploaded a asthma first aid — tick it off when checked.' then
    fails := fails || coalesce(format('[S12 an empty file name as the file before: %s, %s] ', v_r, v_s), '[qcf S12 failure (message had a NULL part)]');
  end if;

  -- a login whose employee record was deleted is no longer that employee; nor one that moved to another organisation
  insert into auth.users (id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, aud, role)
  values (v_wrk2, 'wup-qcf-wrk2-' || v_tag || '@example.test', 'x', now(), '{}'::jsonb, '{}'::jsonb, 'authenticated', 'authenticated');
  insert into public.profiles (id, tenant_id, full_name) values (v_wrk2, v_ta, 'WUP Kim')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.employees (tenant_id, full_name, email, is_active, user_id)
  values (v_ta, 'WUP Kim', 'wup-qcf-kim-' || v_tag || '@example.test', true, v_wrk2) returning id into v_e2;
  insert into public.employee_qualifications (tenant_id, employee_id, qualification_type, expiry_date, document_url, verified_by, verified_at)
  values (v_ta, v_e2, 'first_aid', current_date + 300, v_ta || '/' || v_e2 || '/fa/1-fa.pdf', v_mgr, now()) returning id into v_q2;
  update public.employees set deleted_at = now(), is_active = false where id = v_e2;
  v_r := pg_temp.qcf_as(v_wrk2, format(v_set, v_q2, v_ta || '/' || v_e2 || '/fa/2-fa.pdf'));
  if v_r is distinct from 'err:P0001:Not authorised to set document for this qualification'
     or not exists (select 1 from public.employee_qualifications where id = v_q2 and document_url = v_ta || '/' || v_e2 || '/fa/1-fa.pdf'
                      and verified_by = v_mgr)
     or exists (select 1 from public.audit_logs where entity_id = v_q2)
     or exists (select 1 from public.notifications where link = '/hr/employees/' || v_e2) then
    fails := fails || coalesce('[S13 a login whose employee record was deleted set its file: ' || v_r || '] ', '[qcf S13 deleted failure (message had a NULL part)]');
  end if;
  update public.employees set deleted_at = null, is_active = true where id = v_e2;
  update public.profiles set tenant_id = v_tb where id = v_wrk2;
  v_r := pg_temp.qcf_as(v_wrk2, format(v_set, v_q2, v_ta || '/' || v_e2 || '/fa/2-fa.pdf'));
  if v_r is distinct from 'err:P0001:Not authorised to set document for this qualification'
     or exists (select 1 from public.audit_logs where entity_id = v_q2) then
    fails := fails || coalesce('[S13 a login that moved to another organisation set its old file: ' || v_r || '] ', '[qcf S13 moved failure (message had a NULL part)]');
  end if;

  -- ---- G: a client's own write never sets the tick, the AI read, the file or the deletion ---------------------------
  insert into public.employee_qualifications (tenant_id, employee_id, qualification_type, expiry_date, document_url, ai_read, ai_read_at)
  values (v_ta, v_e, 'wwcc_nsw', current_date + 300, v_ta || '/' || v_e || '/wc/1-wc.pdf', v_read, now()) returning id into v_qg;
  for v_col, v_stmt in select * from (values
      ('verified_by', format('update public.employee_qualifications set verified_by = %L, verified_at = now() where id = %L', v_mgr, v_qg)),
      ('verified_at', format('update public.employee_qualifications set verified_at = now() where id = %L', v_qg)),
      ('ai_read', format('update public.employee_qualifications set ai_read = %L where id = %L', '{"expiry_date": "2040-01-01"}', v_qg)),
      ('ai_read_at', format('update public.employee_qualifications set ai_read_at = null where id = %L', v_qg)),
      ('document_url', format('update public.employee_qualifications set document_url = %L where id = %L', v_ta || '/' || v_e || '/wc/2-wc.pdf', v_qg)),
      ('deleted_at', format('update public.employee_qualifications set deleted_at = now() where id = %L', v_qg)),
      ('verified_by', format('insert into public.employee_qualifications (tenant_id, employee_id, qualification_type, expiry_date, created_by, verified_by, verified_at) values (%L, %L, %L, current_date + 300, %L, %L, now())', v_ta, v_e, 'child_protection', v_wrk, v_mgr)),
      ('verified_at', format('insert into public.employee_qualifications (tenant_id, employee_id, qualification_type, expiry_date, created_by, verified_at) values (%L, %L, %L, current_date + 300, %L, now())', v_ta, v_e, 'child_protection', v_wrk)),
      ('document_url', format('insert into public.employee_qualifications (tenant_id, employee_id, qualification_type, expiry_date, created_by, document_url) values (%L, %L, %L, current_date + 300, %L, %L)', v_ta, v_e, 'child_protection', v_wrk, v_ta || '/' || v_e || '/cp/1-cp.pdf'))
    ) x(col, stmt) loop
    v_r := pg_temp.qcf_as(v_wrk, v_stmt);
    if v_r is distinct from format(v_refused, v_col) then
      fails := fails || coalesce(format('[G1 the worker''s own %s: %s] ', left(v_stmt, 70), v_r), '[qcf G1 failure (message had a NULL part)]');
    end if;
  end loop;
  if not exists (select 1 from public.employee_qualifications where id = v_qg and verified_by is null and verified_at is null
                   and ai_read = v_read and ai_read_at is not null and document_url = v_ta || '/' || v_e || '/wc/1-wc.pdf' and deleted_at is null)
     or exists (select 1 from public.employee_qualifications where employee_id = v_e and qualification_type = 'child_protection') then
    fails := fails || coalesce('[G1 a refused write changed the row] ', '[qcf G1 row failure (message had a NULL part)]');
  end if;
  -- an older checked row of the same type, soft-deleted: the worker cannot bring it back
  insert into public.employee_qualifications (tenant_id, employee_id, qualification_type, expiry_date, document_url, verified_by, verified_at, deleted_at)
  values (v_ta, v_e, 'wwcc_nsw', current_date - 10, v_ta || '/' || v_e || '/wc/0-wc.pdf', v_mgr, now() - interval '1 year', now() - interval '1 day') returning id into v_qp;
  v_r := pg_temp.qcf_as(v_wrk, format('update public.employee_qualifications set deleted_at = null where id = %L', v_qp));
  if v_r is distinct from format(v_refused, 'deleted_at')
     or not exists (select 1 from public.employee_qualifications where id = v_qp and deleted_at is not null) then
    fails := fails || coalesce('[G2 the worker un-deleted an older checked row: ' || v_r || '] ', '[qcf G2 failure (message had a NULL part)]');
  end if;
  -- staff's own PATCH of the tick: refused too (the tick is verify_employee_qualification, with its file and entry)
  v_r := pg_temp.qcf_as(v_mgr, format('update public.employee_qualifications set verified_by = %L, verified_at = now() where id = %L', v_mgr, v_qg));
  if v_r is distinct from format(v_refused, 'verified_by')
     or exists (select 1 from public.employee_qualifications where id = v_qg and verified_at is not null) then
    fails := fails || coalesce('[G3 staff ticked by hand: ' || v_r || '] ', '[qcf G3 failure (message had a NULL part)]');
  end if;
  -- another organisation's login in verified_by: the person guard refuses it first, in its own words
  v_r := pg_temp.qcf_as(v_mgr, format('update public.employee_qualifications set verified_by = %L where id = %L', v_mgr_b, v_qg));
  if v_r is distinct from 'err:42501:employee_qualifications.verified_by names a login outside the row''s tenant' then
    fails := fails || coalesce('[G4 the person guard no longer refuses first: ' || v_r || '] ', '[qcf G4 failure (message had a NULL part)]');
  end if;
  -- the rest of the worker's own row is still theirs; the service role (the Rust service) still writes the tick and file
  v_r := pg_temp.qcf_as(v_wrk, format('update public.employee_qualifications set notes = %L where id = %L', 'WUP renewed', v_qg));
  if v_r is distinct from 'ok' or not exists (select 1 from public.employee_qualifications where id = v_qg and notes = 'WUP renewed') then
    fails := fails || coalesce('[G5 the worker''s own notes: ' || v_r || '] ', '[qcf G5 notes failure (message had a NULL part)]');
  end if;
  perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
  perform set_config('role', 'service_role', true);
  update public.employee_qualifications set verified_by = v_mgr, verified_at = now(), document_url = v_ta || '/' || v_e || '/wc/3-wc.pdf' where id = v_qg;
  get diagnostics v_n = row_count;
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('request.jwt.claims', null, true);
  if v_n is distinct from 1 then
    fails := fails || coalesce(format('[G5 the service role''s write: %s rows] ', v_n), '[qcf G5 service failure (message had a NULL part)]');
  end if;
  select string_agg(tgname, ',' order by tgname) into v_r from pg_trigger
   where tgrelid = 'public.employee_qualifications'::regclass and not tgisinternal
     and tgname in ('trg_person_refs_guard', 'trg_storage_path_guard', 'trg_tick_and_file_guard');
  if v_r is distinct from 'trg_person_refs_guard,trg_storage_path_guard,trg_tick_and_file_guard' then
    fails := fails || coalesce('[G6 the guards and their order: ' || v_r || '] ', '[qcf G6 failure (message had a NULL part)]');
  end if;

  -- a checked qualification's details are what the check vouches for: the worker cannot turn a checked palliative care into
  -- a checked ECT diploma, or move its expiry, and staff cannot move it to another employee; an unchecked row's
  -- details stay the worker's to edit
  insert into public.employee_qualifications (tenant_id, employee_id, qualification_type, expiry_date, verified_by, verified_at)
  values (v_ta, v_e, 'palliative_care', current_date + 300, v_mgr, now()) returning id into v_qk;
  for v_col, v_u, v_stmt in select * from (values
      ('qualification_type', v_wrk, format('update public.employee_qualifications set qualification_type = %L, expiry_date = %L where id = %L', 'ect_diploma', '2099-01-01', v_qk)),
      ('expiry_date', v_wrk, format('update public.employee_qualifications set expiry_date = %L where id = %L', '2099-01-01', v_qk)),
      ('qualification_number', v_wrk, format('update public.employee_qualifications set qualification_number = %L where id = %L', 'WUP-2', v_qk)),
      ('issue_date', v_wrk, format('update public.employee_qualifications set issue_date = %L where id = %L', '2020-01-01', v_qk)),
      ('issuing_state', v_wrk, format('update public.employee_qualifications set issuing_state = %L where id = %L', 'VIC', v_qk)),
      ('employee_id', v_mgr, format('update public.employee_qualifications set employee_id = %L where id = %L', v_e_mgr, v_qk)),
      ('expiry_date', v_mgr, format('update public.employee_qualifications set expiry_date = %L where id = %L', '2099-01-01', v_qk))
    ) x(col, who, stmt) loop
    v_r := pg_temp.qcf_as(v_u, v_stmt);
    if v_r is distinct from format(v_refused_checked, v_col) then
      fails := fails || coalesce(format('[G7 a checked row''s %s: %s] ', left(v_stmt, 80), v_r), '[qcf G7 failure (message had a NULL part)]');
    end if;
  end loop;
  if not exists (select 1 from public.employee_qualifications where id = v_qk and employee_id = v_e and qualification_type = 'palliative_care'
                   and expiry_date = current_date + 300 and qualification_number is null and issue_date is null
                   and issuing_state is null and verified_by = v_mgr) then
    fails := fails || coalesce('[G7 a refused write changed the checked row] ', '[qcf G7 row failure (message had a NULL part)]');
  end if;
  insert into public.employee_qualifications (tenant_id, employee_id, qualification_type, expiry_date)
  values (v_ta, v_e, 'aged_care_quality_standards', current_date + 300) returning id into v_ql;
  v_r := pg_temp.qcf_as(v_wrk, format('update public.employee_qualifications set expiry_date = %L, qualification_number = %L where id = %L', '2030-06-30', 'WUP-MH', v_ql));
  if v_r is distinct from 'ok' or not exists (select 1 from public.employee_qualifications where id = v_ql and expiry_date = '2030-06-30') then
    fails := fails || coalesce('[G8 the worker''s own unchecked row: ' || v_r || '] ', '[qcf G8 failure (message had a NULL part)]');
  end if;
  -- the phone upload's audit action is the server's: a client cannot write it for itself
  if not ('worker_qualification_document_uploaded' = any (public.audit_server_only_actions())) then
    fails := fails || coalesce('[G9 worker_qualification_document_uploaded is not server-only] ', '[qcf G9 failure (message had a NULL part)]');
  end if;

  -- ---- P: the Supabase edge function's phone upload ------------------------------------------------------------
  insert into public.worker_mobile_sessions (tenant_id, employee_id, session_token_hash)
  values (v_ta, v_e, encode(digest(v_tok, 'sha256'), 'hex'));
  insert into public.employee_qualifications (tenant_id, employee_id, qualification_type, expiry_date, document_url, ai_read, ai_read_at, verified_by, verified_at)
  values (v_ta, v_e, 'mandatory_reporter', current_date + 300, v_ta || '/' || v_e || '/mr/1-mr.pdf', v_read, now(), v_mgr, now()) returning id into v_qp;
  perform public.worker_mobile_set_qualification_document_url(v_tok, v_qp, v_ta || '/' || v_e || '/mr/2-mr.pdf');
  select count(*), max(old_data::text)::jsonb, max(new_data::text)::jsonb, max(user_id::text)::uuid into v_n, v_j, v_k, v_u
    from public.audit_logs where entity_id = v_qp and action = 'worker_qualification_document_uploaded';
  select string_agg(message, ' / ') into v_s from public.notifications
   where user_id = v_mgr and link = '/hr/employees/' || v_e and message like '% mandatory reporter %';
  if not exists (select 1 from public.employee_qualifications where id = v_qp and document_url = v_ta || '/' || v_e || '/mr/2-mr.pdf'
                   and verified_by is null and verified_at is null and ai_read is null and ai_read_at is null)
     or v_n is distinct from 1 or v_u is distinct from v_wrk or v_j ->> 'verified_by' is distinct from v_mgr::text
     or v_k is distinct from jsonb_build_object('document_url', v_ta || '/' || v_e || '/mr/2-mr.pdf', 'verification_cleared', true,
                                                'ai_read_cleared', true, 'via', 'worker_mobile')
     or v_s is distinct from 'WUP Alice uploaded a new mandatory reporter — its check was cleared; tick it off when checked.' then
    fails := fails || coalesce(format('[P1 the edge function''s upload: %s entries, %s, %s, %s] ', v_n, v_u, v_k, v_s), '[qcf P1 failure (message had a NULL part)]');
  end if;
  update public.employee_qualifications set verified_by = v_mgr, verified_at = now() where id = v_qp;
  perform public.worker_mobile_set_qualification_document_url(v_tok, v_qp, v_ta || '/' || v_e || '/mr/2-mr.pdf');
  if not exists (select 1 from public.employee_qualifications where id = v_qp and verified_by = v_mgr)
     or (select count(*) from public.audit_logs where entity_id = v_qp) is distinct from 1::bigint then
    fails := fails || coalesce('[P2 the same file again changed something] ', '[qcf P2 failure (message had a NULL part)]');
  end if;
  v_oid := to_regprocedure('public.worker_mobile_set_qualification_document_url(text, uuid, text)');
  if has_function_privilege('anon', v_oid, 'execute') or has_function_privilege('authenticated', v_oid, 'execute')
     or not has_function_privilege('service_role', v_oid, 'execute') then
    fails := fails || coalesce('[P3 worker_mobile_set_qualification_document_url''s grants] ', '[qcf P3 failure (message had a NULL part)]');
  end if;

  if fails is distinct from '' then
    raise exception 'qualification checks follow the file regression failed: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'qualification checks follow the file regression: all checks passed';
end $$;

rollback;

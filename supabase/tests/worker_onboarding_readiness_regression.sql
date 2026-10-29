-- Worker welcome → onboarding → first-shift readiness (20260930030000): TFN declarations, readiness,
-- onboarding submission from the phone, the manager's decision, phone contact details, a worker
-- adding a qualification, and the server-side recruitment hand-over.

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_emp uuid; v_wu uuid; v_mgr uuid; v_tok text; v_j jsonb; v_s text; v_n int; v_n2 int; v_q uuid;
  v_app uuid; v_app2 uuid; v_other uuid; v_bytes bytea; v_cu uuid; v_ce uuid; v_ctok text; v_ts timestamptz;
  fails text := '';
begin
  insert into public.tenants (name, slug, plan) values ('Harbour Care', 'wo-' || substr(md5(random()::text),1,8), 'business') returning id into v_t;
  v_wu := gen_random_uuid(); v_mgr := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  values (v_wu, 'wow-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'),
         (v_mgr, 'wom-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated');
  insert into public.profiles (id, tenant_id, full_name) values (v_wu, v_t, 'Alice Johnson'), (v_mgr, v_t, 'David Nguyen')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role) values (v_mgr, 'manager') on conflict do nothing;
  insert into public.employees (tenant_id, full_name, email, is_active, user_id)
  values (v_t, 'Alice Johnson', 'alice-wo@example.test', true, v_wu) returning id into v_emp;
  select session_token into v_tok from public.worker_mobile_issue_session(v_emp, '{}'::jsonb);

  -- T1: TFN check digit
  if not coalesce(public._tfn_valid('123 456 782'), false) or not coalesce(public._tfn_valid('876543210'), false) or coalesce(public._tfn_valid('123456789'), true)
     or coalesce(public._tfn_valid('111111111'), true) or coalesce(public._tfn_valid('12345'), true) then
    fails := fails || coalesce('[T1 check digit] ', '[worker_onboarding_readiness_regression.sql:29 failure (message had a NULL part)]');
  end if;

  -- R1: a brand-new worker is not ready; tax, bank, emergency, approval all outstanding
  v_j := public.worker_mobile_get_readiness(v_tok);
  select count(*) into v_n from jsonb_array_elements(v_j->'items') i
   where i->>'key' in ('tax', 'bank', 'emergency', 'approval', 'details') and not (i->>'done')::boolean;
  if coalesce((v_j->>'ready')::boolean, true) or v_n <> 5 then fails := fails || coalesce('[R1 ' || v_j::text || '] ', '[worker_onboarding_readiness_regression.sql:36 failure (message had a NULL part)]'); end if;

  -- T2: an invalid TFN is refused; a foreign resident can't claim the threshold
  begin
    perform public.worker_mobile_submit_tax_declaration(v_tok, '123456789', 'provided', 'resident', true, false, 'Alice Johnson');
    fails := fails || coalesce('[T2 bad TFN accepted] ', '[worker_onboarding_readiness_regression.sql:41 failure (message had a NULL part)]');
  exception when others then if sqlerrm not like '%invalid_tfn%' then fails := fails || coalesce('[T2 ' || sqlerrm || '] ', '[worker_onboarding_readiness_regression.sql:42 failure (message had a NULL part)]'); end if; end;
  begin
    perform public.worker_mobile_submit_tax_declaration(v_tok, '', 'not_provided', 'foreign', true, false, 'Alice Johnson');
    fails := fails || coalesce('[T3 foreign threshold accepted] ', '[worker_onboarding_readiness_regression.sql:45 failure (message had a NULL part)]');
  exception when others then if sqlerrm not like '%threshold_residents_only%' then fails := fails || coalesce('[T3 ' || sqlerrm || '] ', '[worker_onboarding_readiness_regression.sql:46 failure (message had a NULL part)]'); end if; end;

  -- T4: stored encrypted, shown masked; a new declaration supersedes the old one
  v_j := public.worker_mobile_submit_tax_declaration(v_tok, '123 456 782', 'provided', 'resident', true, true, 'Alice Johnson');
  if v_j->>'tfn_mask' is distinct from '••• ••• 782' or (v_j->>'has_study_loan')::boolean is not true then fails := fails || coalesce('[T4 ' || v_j::text || '] ', '[worker_onboarding_readiness_regression.sql:50 failure (message had a NULL part)]'); end if;
  select tfn_enc into v_bytes from public.employee_tax_declarations where employee_id = v_emp and superseded_at is null;
  if v_bytes is null or position('123456782' in encode(v_bytes, 'escape')) > 0 then fails := fails || coalesce('[T5 TFN not encrypted] ', '[worker_onboarding_readiness_regression.sql:52 failure (message had a NULL part)]'); end if;
  if exists (select 1 from public.audit_logs where entity_id = v_emp and new_data::text like '%123456782%') then fails := fails || coalesce('[T6 TFN in audit log] ', '[worker_onboarding_readiness_regression.sql:53 failure (message had a NULL part)]'); end if;
  perform public.worker_mobile_submit_tax_declaration(v_tok, '', 'applied', 'resident', false, false, 'Alice Johnson');
  select count(*), count(*) filter (where superseded_at is null) into v_n, v_n2 from public.employee_tax_declarations where employee_id = v_emp;
  if v_n <> 2 or v_n2 <> 1 then fails := fails || coalesce('[T7 supersede ' || v_n || '/' || v_n2 || '] ', '[worker_onboarding_readiness_regression.sql:56 failure (message had a NULL part)]'); end if;
  begin
    perform public.worker_mobile_submit_tax_declaration(v_tok, '123456782', 'applied', 'resident', false, false, 'Alice Johnson');
    fails := fails || coalesce('[T8 TFN with exemption accepted] ', '[worker_onboarding_readiness_regression.sql:59 failure (message had a NULL part)]');
  exception when others then null; end;

  -- T9: the ciphertext column isn't readable by signed-in users; workers can't read the table at all
  if has_column_privilege('authenticated', 'public.employee_tax_declarations', 'tfn_enc', 'select') then fails := fails || coalesce('[T9 tfn_enc readable] ', '[worker_onboarding_readiness_regression.sql:63 failure (message had a NULL part)]'); end if;
  if has_table_privilege('authenticated', 'public.employee_tax_declarations', 'insert') then fails := fails || coalesce('[T9b direct insert granted] ', '[worker_onboarding_readiness_regression.sql:64 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_wu, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.employee_tax_declarations;
  if v_n <> 0 then fails := fails || coalesce('[T10 worker read declarations] ', '[worker_onboarding_readiness_regression.sql:68 failure (message had a NULL part)]'); end if;
  v_j := public.get_my_tax_declaration();
  if v_j->>'tfn_status' is distinct from 'applied' then fails := fails || coalesce('[T11 web read ' || coalesce(v_j::text, 'null') || '] ', '[worker_onboarding_readiness_regression.sql:70 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.employee_tax_declarations where employee_id = v_emp;
  if v_n <> 2 then fails := fails || coalesce('[T12 manager read ' || v_n || '] ', '[worker_onboarding_readiness_regression.sql:73 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'postgres', true); reset role;

  -- C1: phone contact details
  begin
    perform public.worker_mobile_update_contact(v_tok, null, 'Maya Johnson', 'Sister', '12');
    fails := fails || coalesce('[C1 bad phone accepted] ', '[worker_onboarding_readiness_regression.sql:79 failure (message had a NULL part)]');
  exception when others then null; end;
  perform public.worker_mobile_update_contact(v_tok, '3/44 Marion St, Harris Park NSW 2150', 'Maya Johnson', 'Sister', '0401 882 145');
  select emergency_contact_name || '|' || emergency_contact_phone || '|' || address into v_s from public.employees where id = v_emp;
  if v_s is distinct from 'Maya Johnson|0401 882 145|3/44 Marion St, Harris Park NSW 2150' then fails := fails || coalesce('[C2 ' || coalesce(v_s, 'null') || '] ', '[worker_onboarding_readiness_regression.sql:83 failure (message had a NULL part)]'); end if;

  -- Q1: adding a qualification not yet on file
  begin
    perform public.worker_mobile_add_qualification(v_tok, 'not_a_type', current_date + 400, null);
    fails := fails || coalesce('[Q1 bad type accepted] ', '[worker_onboarding_readiness_regression.sql:88 failure (message had a NULL part)]');
  exception when others then null; end;
  select count(*) into v_n from public.notifications where user_id = v_mgr;
  v_q := public.worker_mobile_add_qualification(v_tok, 'first_aid', current_date + 400, 'FA-9');
  if not exists (select 1 from public.employee_qualifications where id = v_q and employee_id = v_emp and verified_at is null) then fails := fails || coalesce('[Q2 not added] ', '[worker_onboarding_readiness_regression.sql:92 failure (message had a NULL part)]'); end if;
  select count(*) into v_n2 from public.notifications where user_id = v_mgr;
  if v_n2 <> v_n + 1 then fails := fails || coalesce('[Q3 manager not told] ', '[worker_onboarding_readiness_regression.sql:94 failure (message had a NULL part)]'); end if;
  begin
    perform public.worker_mobile_add_qualification(v_tok, 'first_aid', current_date + 500, null);
    fails := fails || coalesce('[Q4 duplicate accepted] ', '[worker_onboarding_readiness_regression.sql:97 failure (message had a NULL part)]');
  exception when others then if sqlerrm not like '%qualification_exists%' then fails := fails || coalesce('[Q4 ' || sqlerrm || '] ', '[worker_onboarding_readiness_regression.sql:98 failure (message had a NULL part)]'); end if; end;

  -- O1: finishing onboarding on the phone puts the worker in Onboarding approvals and tells managers
  select count(*) into v_n from public.notifications where user_id = v_mgr;
  v_j := public.worker_mobile_submit_onboarding(v_tok);
  select count(*) into v_n2 from public.notifications where user_id = v_mgr;
  if v_j->>'status' is distinct from 'submitted' or v_n2 <> v_n + 1
     or not exists (select 1 from public.employees where id = v_emp and onboarding_status = 'submitted' and onboarding_submitted_at is not null) then
    fails := fails || coalesce('[O1 ' || v_j::text || '] ', '[worker_onboarding_readiness_regression.sql:106 failure (message had a NULL part)]');
  end if;
  v_j := public.worker_mobile_submit_onboarding(v_tok);
  if coalesce((v_j->>'changed')::boolean, true) then fails := fails || coalesce('[O2 resubmitted twice] ', '[worker_onboarding_readiness_regression.sql:109 failure (message had a NULL part)]'); end if;

  -- O3: only staff decide; changes need a reason and reach the worker
  perform set_config('request.jwt.claims', json_build_object('sub', v_wu, 'role', 'authenticated')::text, true);
  begin
    perform public.review_worker_onboarding(v_emp, 'approve', null);
    fails := fails || coalesce('[O3 worker approved self] ', '[worker_onboarding_readiness_regression.sql:115 failure (message had a NULL part)]');
  exception when others then null; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  begin
    perform public.review_worker_onboarding(v_emp, 'changes', 'short');
    fails := fails || coalesce('[O4 empty reason accepted] ', '[worker_onboarding_readiness_regression.sql:120 failure (message had a NULL part)]');
  exception when others then null; end;
  v_j := public.review_worker_onboarding(v_emp, 'changes', 'Please add your bank account details.');
  if v_j->>'changes_requested' is distinct from 'Please add your bank account details.' then fails := fails || coalesce('[O5 ' || v_j::text || '] ', '[worker_onboarding_readiness_regression.sql:123 failure (message had a NULL part)]'); end if;
  if not exists (select 1 from public.notifications where user_id = v_wu and title like 'Changes needed%') then fails := fails || coalesce('[O6 worker not told] ', '[worker_onboarding_readiness_regression.sql:124 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', '', true);
  v_j := public.worker_mobile_get_readiness(v_tok);
  if v_j->>'changes_requested' is null then fails := fails || coalesce('[O7 phone can''t see the reason] ', '[worker_onboarding_readiness_regression.sql:127 failure (message had a NULL part)]'); end if;

  -- R2: bank on file + DOB + mobile + approval → ready
  update public.employees set bank_bsb = '062-000', bank_account_number = '12345678', bank_account_name = 'A Johnson',
                              date_of_birth = '1994-03-14', phone = '0412 336 902' where id = v_emp;
  perform public.worker_mobile_submit_onboarding(v_tok);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_j := public.review_worker_onboarding(v_emp, 'approve', null);
  perform set_config('request.jwt.claims', '', true);
  if not coalesce((v_j->>'ready')::boolean, false) then fails := fails || coalesce('[R2 not ready ' || v_j::text || '] ', '[worker_onboarding_readiness_regression.sql:136 failure (message had a NULL part)]'); end if;
  if not exists (select 1 from public.employees where id = v_emp and onboarding_status = 'approved' and onboarding_approved_by = v_mgr) then fails := fails || coalesce('[R3 not approved] ', '[worker_onboarding_readiness_regression.sql:137 failure (message had a NULL part)]'); end if;

  -- H1: recruitment hand-over on the server
  insert into public.applicants (tenant_id, name, email, phone, stage) values (v_t, 'Ben Carter', 'ben-wo@example.test', '0400 111 222', 'offer') returning id into v_app;
  insert into public.applicants (tenant_id, name, email, stage) values (v_t, 'Alice J', 'ALICE-wo@example.test', 'offer') returning id into v_app2;
  perform set_config('request.jwt.claims', json_build_object('sub', v_wu, 'role', 'authenticated')::text, true);
  begin
    perform public.hire_applicant(v_app);
    fails := fails || coalesce('[H1 worker hired] ', '[worker_onboarding_readiness_regression.sql:145 failure (message had a NULL part)]');
  exception when others then null; end;
  perform set_config('role', 'authenticated', true);
  select count(*) into v_n from public.applicants;
  if v_n <> 0 then fails := fails || coalesce('[H2 worker can read applicants] ', '[worker_onboarding_readiness_regression.sql:149 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'postgres', true); reset role;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_j := public.hire_applicant(v_app);
  if not coalesce((v_j->>'created')::boolean, false) or not exists (
       select 1 from public.applicants a join public.employees e on e.id = a.employee_id
        where a.id = v_app and a.stage = 'hired' and a.hired_at is not null and e.full_name = 'Ben Carter'
          and e.onboarding_status = 'not_started' and e.email = 'ben-wo@example.test') then
    fails := fails || coalesce('[H3 ' || v_j::text || '] ', '[worker_onboarding_readiness_regression.sql:157 failure (message had a NULL part)]');
  end if;
  v_other := (v_j->>'employee_id')::uuid;
  v_j := public.hire_applicant(v_app);
  if coalesce((v_j->>'created')::boolean, true) or (v_j->>'employee_id')::uuid is distinct from v_other then fails := fails || coalesce('[H4 duplicate employee] ', '[worker_onboarding_readiness_regression.sql:161 failure (message had a NULL part)]'); end if;
  v_j := public.hire_applicant(v_app2);
  if coalesce((v_j->>'created')::boolean, true) or (v_j->>'employee_id')::uuid is distinct from v_emp then fails := fails || coalesce('[H5 existing staff by email not linked ' || v_j::text || '] ', '[worker_onboarding_readiness_regression.sql:163 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'authenticated', true);
  select count(*) into v_n from public.applicants where tenant_id = v_t;
  if v_n <> 2 then fails := fails || coalesce('[H6 manager lost applicants ' || v_n || '] ', '[worker_onboarding_readiness_regression.sql:166 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'postgres', true); reset role;
  perform set_config('request.jwt.claims', '', true);

  -- S1: staff paper declaration
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_j := public.staff_record_tax_declaration(v_other, '876543210', 'provided', 'working_holiday', false, false, 'Ben Carter');
  if v_j->>'source' is distinct from 'staff_paper' or v_j->>'residency' is distinct from 'working_holiday' then fails := fails || coalesce('[S1 ' || v_j::text || '] ', '[worker_onboarding_readiness_regression.sql:173 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', '', true);

  -- ── Adversarial review additions ──────────────────────────────────────────────────────────
  -- A worker signed in on the web (JWT present) must be able to submit their onboarding and fill in a
  -- missing date of birth — the field guard used to refuse both — but still not approve themselves.
  v_cu := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  values (v_cu, 'woc-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated');
  insert into public.profiles (id, tenant_id, full_name) values (v_cu, v_t, 'Chloe Tran')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role) values (v_cu, 'employee') on conflict do nothing;
  insert into public.employees (tenant_id, full_name, email, is_active, user_id)
  values (v_t, 'Chloe Tran', 'chloe-wo@example.test', true, v_cu) returning id into v_ce;
  select session_token into v_ctok from public.worker_mobile_issue_session(v_ce, '{}'::jsonb);

  perform set_config('request.jwt.claims', json_build_object('sub', v_cu, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  begin update public.employees set onboarding_status = 'approved' where id = v_ce; exception when others then null; end;
  begin update public.employees set date_of_birth = '1990-01-01' where id = v_ce; exception when others then null; end;
  perform set_config('role', 'postgres', true); reset role;
  if exists (select 1 from public.employees where id = v_ce and (onboarding_status = 'approved' or date_of_birth is not null)) then
    fails := fails || coalesce('[G1 worker changed approval/DOB by direct update] ', '[worker_onboarding_readiness_regression.sql:195 failure (message had a NULL part)]');
  end if;
  perform set_config('role', 'authenticated', true);
  begin
    v_j := public.submit_my_onboarding();
    if v_j->>'status' is distinct from 'submitted' then fails := fails || coalesce('[W1 ' || v_j::text || '] ', '[worker_onboarding_readiness_regression.sql:200 failure (message had a NULL part)]'); end if;
  exception when others then fails := fails || coalesce('[W1 web submit failed: ' || sqlerrm || '] ', '[worker_onboarding_readiness_regression.sql:201 failure (message had a NULL part)]'); end;
  begin
    perform public.set_my_date_of_birth('1991-05-02');
  exception when others then fails := fails || coalesce('[W2 web DOB failed: ' || sqlerrm || '] ', '[worker_onboarding_readiness_regression.sql:204 failure (message had a NULL part)]'); end;
  begin
    perform public.set_my_date_of_birth('1980-01-01');
    fails := fails || coalesce('[W3 DOB on file overwritten] ', '[worker_onboarding_readiness_regression.sql:207 failure (message had a NULL part)]');
  exception when others then if sqlerrm not like '%dob_on_file%' then fails := fails || coalesce('[W3 ' || sqlerrm || '] ', '[worker_onboarding_readiness_regression.sql:208 failure (message had a NULL part)]'); end if; end;
  -- The phone RPCs work with the worker's JWT present too.
  begin
    perform public.worker_mobile_update_details(v_ctok, '0412 000 111', null, null);
  exception when others then fails := fails || coalesce('[W4 phone details with JWT: ' || sqlerrm || '] ', '[worker_onboarding_readiness_regression.sql:212 failure (message had a NULL part)]'); end;
  perform set_config('role', 'postgres', true); reset role;
  perform set_config('request.jwt.claims', '', true);
  if not exists (select 1 from public.employees where id = v_ce and onboarding_status = 'submitted'
                  and date_of_birth = '1991-05-02' and phone = '0412 000 111') then
    fails := fails || coalesce('[W5 web/phone changes not saved] ', '[worker_onboarding_readiness_regression.sql:217 failure (message had a NULL part)]');
  end if;

  -- D1: phone details — a missing DOB can be added, an email clash is refused, bad mobile refused
  update public.employees set date_of_birth = null where id = v_ce;
  perform public.worker_mobile_update_details(v_ctok, null, 'chloe.t@example.test', '1991-05-02');
  if not exists (select 1 from public.employees where id = v_ce and email = 'chloe.t@example.test' and date_of_birth = '1991-05-02') then
    fails := fails || coalesce('[D1 details not saved] ', '[worker_onboarding_readiness_regression.sql:224 failure (message had a NULL part)]');
  end if;
  begin
    perform public.worker_mobile_update_details(v_ctok, null, 'ALICE-wo@example.test', null);
    fails := fails || coalesce('[D2 email clash accepted] ', '[worker_onboarding_readiness_regression.sql:228 failure (message had a NULL part)]');
  exception when others then if sqlerrm not like '%email_in_use%' then fails := fails || coalesce('[D2 ' || sqlerrm || '] ', '[worker_onboarding_readiness_regression.sql:229 failure (message had a NULL part)]'); end if; end;
  begin
    perform public.worker_mobile_update_details(v_ctok, '123', null, null);
    fails := fails || coalesce('[D3 bad mobile accepted] ', '[worker_onboarding_readiness_regression.sql:232 failure (message had a NULL part)]');
  exception when others then null; end;

  -- C3: an address-only change leaves the emergency contact alone
  perform public.worker_mobile_update_contact(v_tok, 'Unit 2, 9 Station St, Parramatta NSW 2150', null, null, null);
  select emergency_contact_name || '|' || emergency_contact_phone || '|' || address into v_s from public.employees where id = v_emp;
  if v_s is distinct from 'Maya Johnson|0401 882 145|Unit 2, 9 Station St, Parramatta NSW 2150' then fails := fails || coalesce('[C3 ' || coalesce(v_s, 'null') || '] ', '[worker_onboarding_readiness_regression.sql:238 failure (message had a NULL part)]'); end if;

  -- T13: re-declaring 'applied' doesn't restart the 28-day window
  perform public.worker_mobile_submit_tax_declaration(v_ctok, '', 'applied', 'resident', true, false, 'Chloe Tran');
  update public.employee_tax_declarations set tfn_applied_at = now() - interval '20 days', declared_at = now() - interval '20 days'
   where employee_id = v_ce and superseded_at is null;
  v_j := public.worker_mobile_submit_tax_declaration(v_ctok, '', 'applied', 'resident', true, true, 'Chloe Tran');
  select tfn_applied_at into v_ts from public.employee_tax_declarations where employee_id = v_ce and superseded_at is null;
  if v_ts is null or v_ts > now() - interval '19 days' or (v_j->>'tfn_applied_at') is null then fails := fails || coalesce('[T13 applied window restarted ' || coalesce(v_ts::text, 'null') || '] ', '[worker_onboarding_readiness_regression.sql:246 failure (message had a NULL part)]'); end if;
  perform public.worker_mobile_submit_tax_declaration(v_ctok, '123 456 782', 'provided', 'resident', true, false, 'Chloe Tran');
  if exists (select 1 from public.employee_tax_declarations where employee_id = v_ce and superseded_at is null and tfn_applied_at is not null) then
    fails := fails || coalesce('[T14 applied date kept after TFN provided] ', '[worker_onboarding_readiness_regression.sql:249 failure (message had a NULL part)]');
  end if;

  -- L1: manager notifications link to a real page (the employee file), not /staff-compliance
  if exists (select 1 from public.notifications where user_id = v_mgr and link = '/staff-compliance') then fails := fails || coalesce('[L1 dead link] ', '[worker_onboarding_readiness_regression.sql:253 failure (message had a NULL part)]'); end if;
  if not exists (select 1 from public.notifications where user_id = v_mgr and link = '/hr/employees/' || v_emp) then fails := fails || coalesce('[L2 qualification link] ', '[worker_onboarding_readiness_regression.sql:254 failure (message had a NULL part)]'); end if;

  if fails is distinct from '' then raise exception 'worker onboarding readiness regression failed: %', coalesce(fails, '<a failure message contained NULL; see the suite>'); end if;
  raise notice 'worker onboarding readiness regression: all checks passed';
end $$;

rollback;

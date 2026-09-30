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
  if not public._tfn_valid('123 456 782') or not public._tfn_valid('876543210') or public._tfn_valid('123456789')
     or public._tfn_valid('111111111') or public._tfn_valid('12345') then
    fails := fails || '[T1 check digit] ';
  end if;

  -- R1: a brand-new worker is not ready; tax, bank, emergency, approval all outstanding
  v_j := public.worker_mobile_get_readiness(v_tok);
  select count(*) into v_n from jsonb_array_elements(v_j->'items') i
   where i->>'key' in ('tax', 'bank', 'emergency', 'approval', 'details') and not (i->>'done')::boolean;
  if (v_j->>'ready')::boolean or v_n <> 5 then fails := fails || '[R1 ' || v_j::text || '] '; end if;

  -- T2: an invalid TFN is refused; a foreign resident can't claim the threshold
  begin
    perform public.worker_mobile_submit_tax_declaration(v_tok, '123456789', 'provided', 'resident', true, false, 'Alice Johnson');
    fails := fails || '[T2 bad TFN accepted] ';
  exception when others then if sqlerrm not like '%invalid_tfn%' then fails := fails || '[T2 ' || sqlerrm || '] '; end if; end;
  begin
    perform public.worker_mobile_submit_tax_declaration(v_tok, '', 'not_provided', 'foreign', true, false, 'Alice Johnson');
    fails := fails || '[T3 foreign threshold accepted] ';
  exception when others then if sqlerrm not like '%threshold_residents_only%' then fails := fails || '[T3 ' || sqlerrm || '] '; end if; end;

  -- T4: stored encrypted, shown masked; a new declaration supersedes the old one
  v_j := public.worker_mobile_submit_tax_declaration(v_tok, '123 456 782', 'provided', 'resident', true, true, 'Alice Johnson');
  if v_j->>'tfn_mask' is distinct from '••• ••• 782' or (v_j->>'has_study_loan')::boolean is not true then fails := fails || '[T4 ' || v_j::text || '] '; end if;
  select tfn_enc into v_bytes from public.employee_tax_declarations where employee_id = v_emp and superseded_at is null;
  if v_bytes is null or position('123456782' in encode(v_bytes, 'escape')) > 0 then fails := fails || '[T5 TFN not encrypted] '; end if;
  if exists (select 1 from public.audit_logs where entity_id = v_emp and new_data::text like '%123456782%') then fails := fails || '[T6 TFN in audit log] '; end if;
  perform public.worker_mobile_submit_tax_declaration(v_tok, '', 'applied', 'resident', false, false, 'Alice Johnson');
  select count(*), count(*) filter (where superseded_at is null) into v_n, v_n2 from public.employee_tax_declarations where employee_id = v_emp;
  if v_n <> 2 or v_n2 <> 1 then fails := fails || '[T7 supersede ' || v_n || '/' || v_n2 || '] '; end if;
  begin
    perform public.worker_mobile_submit_tax_declaration(v_tok, '123456782', 'applied', 'resident', false, false, 'Alice Johnson');
    fails := fails || '[T8 TFN with exemption accepted] ';
  exception when others then null; end;

  -- T9: the ciphertext column isn't readable by signed-in users; workers can't read the table at all
  if has_column_privilege('authenticated', 'public.employee_tax_declarations', 'tfn_enc', 'select') then fails := fails || '[T9 tfn_enc readable] '; end if;
  if has_table_privilege('authenticated', 'public.employee_tax_declarations', 'insert') then fails := fails || '[T9b direct insert granted] '; end if;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_wu, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.employee_tax_declarations;
  if v_n <> 0 then fails := fails || '[T10 worker read declarations] '; end if;
  v_j := public.get_my_tax_declaration();
  if v_j->>'tfn_status' is distinct from 'applied' then fails := fails || '[T11 web read ' || coalesce(v_j::text, 'null') || '] '; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.employee_tax_declarations where employee_id = v_emp;
  if v_n <> 2 then fails := fails || '[T12 manager read ' || v_n || '] '; end if;
  perform set_config('role', 'postgres', true); reset role;

  -- C1: phone contact details
  begin
    perform public.worker_mobile_update_contact(v_tok, null, 'Maya Johnson', 'Sister', '12');
    fails := fails || '[C1 bad phone accepted] ';
  exception when others then null; end;
  perform public.worker_mobile_update_contact(v_tok, '3/44 Marion St, Harris Park NSW 2150', 'Maya Johnson', 'Sister', '0401 882 145');
  select emergency_contact_name || '|' || emergency_contact_phone || '|' || address into v_s from public.employees where id = v_emp;
  if v_s is distinct from 'Maya Johnson|0401 882 145|3/44 Marion St, Harris Park NSW 2150' then fails := fails || '[C2 ' || coalesce(v_s, 'null') || '] '; end if;

  -- Q1: adding a qualification not yet on file
  begin
    perform public.worker_mobile_add_qualification(v_tok, 'not_a_type', current_date + 400, null);
    fails := fails || '[Q1 bad type accepted] ';
  exception when others then null; end;
  select count(*) into v_n from public.notifications where user_id = v_mgr;
  v_q := public.worker_mobile_add_qualification(v_tok, 'first_aid', current_date + 400, 'FA-9');
  if not exists (select 1 from public.employee_qualifications where id = v_q and employee_id = v_emp and verified_at is null) then fails := fails || '[Q2 not added] '; end if;
  select count(*) into v_n2 from public.notifications where user_id = v_mgr;
  if v_n2 <> v_n + 1 then fails := fails || '[Q3 manager not told] '; end if;
  begin
    perform public.worker_mobile_add_qualification(v_tok, 'first_aid', current_date + 500, null);
    fails := fails || '[Q4 duplicate accepted] ';
  exception when others then if sqlerrm not like '%qualification_exists%' then fails := fails || '[Q4 ' || sqlerrm || '] '; end if; end;

  -- O1: finishing onboarding on the phone puts the worker in Onboarding approvals and tells managers
  select count(*) into v_n from public.notifications where user_id = v_mgr;
  v_j := public.worker_mobile_submit_onboarding(v_tok);
  select count(*) into v_n2 from public.notifications where user_id = v_mgr;
  if v_j->>'status' is distinct from 'submitted' or v_n2 <> v_n + 1
     or not exists (select 1 from public.employees where id = v_emp and onboarding_status = 'submitted' and onboarding_submitted_at is not null) then
    fails := fails || '[O1 ' || v_j::text || '] ';
  end if;
  v_j := public.worker_mobile_submit_onboarding(v_tok);
  if (v_j->>'changed')::boolean then fails := fails || '[O2 resubmitted twice] '; end if;

  -- O3: only staff decide; changes need a reason and reach the worker
  perform set_config('request.jwt.claims', json_build_object('sub', v_wu, 'role', 'authenticated')::text, true);
  begin
    perform public.review_worker_onboarding(v_emp, 'approve', null);
    fails := fails || '[O3 worker approved self] ';
  exception when others then null; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  begin
    perform public.review_worker_onboarding(v_emp, 'changes', 'short');
    fails := fails || '[O4 empty reason accepted] ';
  exception when others then null; end;
  v_j := public.review_worker_onboarding(v_emp, 'changes', 'Please add your bank account details.');
  if v_j->>'changes_requested' is distinct from 'Please add your bank account details.' then fails := fails || '[O5 ' || v_j::text || '] '; end if;
  if not exists (select 1 from public.notifications where user_id = v_wu and title like 'Changes needed%') then fails := fails || '[O6 worker not told] '; end if;
  perform set_config('request.jwt.claims', '', true);
  v_j := public.worker_mobile_get_readiness(v_tok);
  if v_j->>'changes_requested' is null then fails := fails || '[O7 phone can''t see the reason] '; end if;

  -- R2: bank on file + DOB + mobile + approval → ready
  update public.employees set bank_bsb = '062-000', bank_account_number = '12345678', bank_account_name = 'A Johnson',
                              date_of_birth = '1994-03-14', phone = '0412 336 902' where id = v_emp;
  perform public.worker_mobile_submit_onboarding(v_tok);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_j := public.review_worker_onboarding(v_emp, 'approve', null);
  perform set_config('request.jwt.claims', '', true);
  if not (v_j->>'ready')::boolean then fails := fails || '[R2 not ready ' || v_j::text || '] '; end if;
  if not exists (select 1 from public.employees where id = v_emp and onboarding_status = 'approved' and onboarding_approved_by = v_mgr) then fails := fails || '[R3 not approved] '; end if;

  -- H1: recruitment hand-over on the server
  insert into public.applicants (tenant_id, name, email, phone, stage) values (v_t, 'Ben Carter', 'ben-wo@example.test', '0400 111 222', 'offer') returning id into v_app;
  insert into public.applicants (tenant_id, name, email, stage) values (v_t, 'Alice J', 'ALICE-wo@example.test', 'offer') returning id into v_app2;
  perform set_config('request.jwt.claims', json_build_object('sub', v_wu, 'role', 'authenticated')::text, true);
  begin
    perform public.hire_applicant(v_app);
    fails := fails || '[H1 worker hired] ';
  exception when others then null; end;
  perform set_config('role', 'authenticated', true);
  select count(*) into v_n from public.applicants;
  if v_n <> 0 then fails := fails || '[H2 worker can read applicants] '; end if;
  perform set_config('role', 'postgres', true); reset role;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_j := public.hire_applicant(v_app);
  if not (v_j->>'created')::boolean or not exists (
       select 1 from public.applicants a join public.employees e on e.id = a.employee_id
        where a.id = v_app and a.stage = 'hired' and a.hired_at is not null and e.full_name = 'Ben Carter'
          and e.onboarding_status = 'not_started' and e.email = 'ben-wo@example.test') then
    fails := fails || '[H3 ' || v_j::text || '] ';
  end if;
  v_other := (v_j->>'employee_id')::uuid;
  v_j := public.hire_applicant(v_app);
  if (v_j->>'created')::boolean or (v_j->>'employee_id')::uuid is distinct from v_other then fails := fails || '[H4 duplicate employee] '; end if;
  v_j := public.hire_applicant(v_app2);
  if (v_j->>'created')::boolean or (v_j->>'employee_id')::uuid is distinct from v_emp then fails := fails || '[H5 existing staff by email not linked ' || v_j::text || '] '; end if;
  perform set_config('role', 'authenticated', true);
  select count(*) into v_n from public.applicants where tenant_id = v_t;
  if v_n <> 2 then fails := fails || '[H6 manager lost applicants ' || v_n || '] '; end if;
  perform set_config('role', 'postgres', true); reset role;
  perform set_config('request.jwt.claims', '', true);

  -- S1: staff paper declaration
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_j := public.staff_record_tax_declaration(v_other, '876543210', 'provided', 'working_holiday', false, false, 'Ben Carter');
  if v_j->>'source' is distinct from 'staff_paper' or v_j->>'residency' is distinct from 'working_holiday' then fails := fails || '[S1 ' || v_j::text || '] '; end if;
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
    fails := fails || '[G1 worker changed approval/DOB by direct update] ';
  end if;
  perform set_config('role', 'authenticated', true);
  begin
    v_j := public.submit_my_onboarding();
    if v_j->>'status' is distinct from 'submitted' then fails := fails || '[W1 ' || v_j::text || '] '; end if;
  exception when others then fails := fails || '[W1 web submit failed: ' || sqlerrm || '] '; end;
  begin
    perform public.set_my_date_of_birth('1991-05-02');
  exception when others then fails := fails || '[W2 web DOB failed: ' || sqlerrm || '] '; end;
  begin
    perform public.set_my_date_of_birth('1980-01-01');
    fails := fails || '[W3 DOB on file overwritten] ';
  exception when others then if sqlerrm not like '%dob_on_file%' then fails := fails || '[W3 ' || sqlerrm || '] '; end if; end;
  -- The phone RPCs work with the worker's JWT present too.
  begin
    perform public.worker_mobile_update_details(v_ctok, '0412 000 111', null, null);
  exception when others then fails := fails || '[W4 phone details with JWT: ' || sqlerrm || '] '; end;
  perform set_config('role', 'postgres', true); reset role;
  perform set_config('request.jwt.claims', '', true);
  if not exists (select 1 from public.employees where id = v_ce and onboarding_status = 'submitted'
                  and date_of_birth = '1991-05-02' and phone = '0412 000 111') then
    fails := fails || '[W5 web/phone changes not saved] ';
  end if;

  -- D1: phone details — a missing DOB can be added, an email clash is refused, bad mobile refused
  update public.employees set date_of_birth = null where id = v_ce;
  perform public.worker_mobile_update_details(v_ctok, null, 'chloe.t@example.test', '1991-05-02');
  if not exists (select 1 from public.employees where id = v_ce and email = 'chloe.t@example.test' and date_of_birth = '1991-05-02') then
    fails := fails || '[D1 details not saved] ';
  end if;
  begin
    perform public.worker_mobile_update_details(v_ctok, null, 'ALICE-wo@example.test', null);
    fails := fails || '[D2 email clash accepted] ';
  exception when others then if sqlerrm not like '%email_in_use%' then fails := fails || '[D2 ' || sqlerrm || '] '; end if; end;
  begin
    perform public.worker_mobile_update_details(v_ctok, '123', null, null);
    fails := fails || '[D3 bad mobile accepted] ';
  exception when others then null; end;

  -- C3: an address-only change leaves the emergency contact alone
  perform public.worker_mobile_update_contact(v_tok, 'Unit 2, 9 Station St, Parramatta NSW 2150', null, null, null);
  select emergency_contact_name || '|' || emergency_contact_phone || '|' || address into v_s from public.employees where id = v_emp;
  if v_s is distinct from 'Maya Johnson|0401 882 145|Unit 2, 9 Station St, Parramatta NSW 2150' then fails := fails || '[C3 ' || coalesce(v_s, 'null') || '] '; end if;

  -- T13: re-declaring 'applied' doesn't restart the 28-day window
  perform public.worker_mobile_submit_tax_declaration(v_ctok, '', 'applied', 'resident', true, false, 'Chloe Tran');
  update public.employee_tax_declarations set tfn_applied_at = now() - interval '20 days', declared_at = now() - interval '20 days'
   where employee_id = v_ce and superseded_at is null;
  v_j := public.worker_mobile_submit_tax_declaration(v_ctok, '', 'applied', 'resident', true, true, 'Chloe Tran');
  select tfn_applied_at into v_ts from public.employee_tax_declarations where employee_id = v_ce and superseded_at is null;
  if v_ts is null or v_ts > now() - interval '19 days' or (v_j->>'tfn_applied_at') is null then fails := fails || '[T13 applied window restarted ' || coalesce(v_ts::text, 'null') || '] '; end if;
  perform public.worker_mobile_submit_tax_declaration(v_ctok, '123 456 782', 'provided', 'resident', true, false, 'Chloe Tran');
  if exists (select 1 from public.employee_tax_declarations where employee_id = v_ce and superseded_at is null and tfn_applied_at is not null) then
    fails := fails || '[T14 applied date kept after TFN provided] ';
  end if;

  -- L1: manager notifications link to a real page (the employee file), not /staff-compliance
  if exists (select 1 from public.notifications where user_id = v_mgr and link = '/staff-compliance') then fails := fails || '[L1 dead link] '; end if;
  if not exists (select 1 from public.notifications where user_id = v_mgr and link = '/hr/employees/' || v_emp) then fails := fails || '[L2 qualification link] '; end if;

  if fails <> '' then raise exception 'worker onboarding readiness regression failed: %', fails; end if;
  raise notice 'worker onboarding readiness regression: all checks passed';
end $$;

rollback;

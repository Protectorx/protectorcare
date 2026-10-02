-- Care-plan / medication write roles + tenant-scoped public-holiday overrides
-- (20260929060000_clinical_plan_writes_tenant_holidays). Runs in CI against a database built from
-- migrations; everything is rolled back.
--
-- Pins:
--   C  care_plans / care_plan_goals / care_plan_supports / medications:
--        employee, viewer and client-portal users are refused; a manager is allowed;
--        a support coordinator is allowed ONLY for clients with an active coordinator_assignments row,
--        cannot move review_status (intake approval stays with managers) and cannot delete plans or
--        medications (the deletes cascade into funding / eMAR records)
--   D  owner decision D: an assigned coordinator amends plans, goals, supports and medications with
--      the web app's own payloads; a manual plan (and its goals) is live without manager approval;
--      an inactive assignment amends nothing
--   E  a worker still records medication ADMINISTRATION (emar_records) for their own client
--   S  the SC entity path (set_sc_goal_progress) keeps working; manager approval still works
--   H  holidays: company admins override only their own state, only for their own tenant; another
--      tenant's effective calendar and server-side dates are unchanged; shared table stays
--      platform-admin only; internal helpers are not callable by authenticated
--   V  new functions have a pinned search_path; writers are VOLATILE

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_a uuid; v_b uuid; v_nostate uuid;
  v_mgr uuid; v_admin uuid; v_emp uuid; v_viewer uuid; v_coord uuid; v_portal uuid; v_plat uuid;
  v_admin_b uuid; v_admin_ns uuid; v_sc uuid;
  v_e1 uuid; v_client uuid; v_client2 uuid; v_plan uuid; v_plan2 uuid; v_goal uuid; v_goal2 uuid;
  v_med uuid; v_med2 uuid; v_sup uuid; v_entity uuid; v_pending uuid; v_ov uuid; v_ov_add uuid;
  v_pending_c uuid; v_pgoal_c uuid; v_med3 uuid;
  v_uid uuid; v_n int; v_t text; v_d date[]; v_j jsonb;
  v_state_day date := date '2033-03-14';     -- NSW-only shared holiday (fixture)
  v_nat_day   date := date '2033-03-15';     -- NATIONAL shared holiday (fixture)
  v_extra_day date := date '2033-03-17';     -- organisation-only day
  fails text := '';
begin
  -- ---- fixtures -----------------------------------------------------------------------------
  insert into public.tenants (name, slug, timezone) values ('CHW A', 'chw-a-' || substr(md5(random()::text),1,8), 'Australia/Sydney') returning id into v_a;
  -- BR-1 (20261002020600): only the PRTCAS platform tenant may hold subcontractors — this scratch
  -- umbrella plays PRTCAS for the length of the (rolled-back) transaction.
  update public.tenants set is_platform = false where is_platform and id <> v_a;
  update public.tenants set is_platform = true where id = v_a;
  insert into public.tenants (name, slug, timezone) values ('CHW B', 'chw-b-' || substr(md5(random()::text),1,8), 'Australia/Sydney') returning id into v_b;
  insert into public.tenants (name, slug, timezone) values ('CHW N', 'chw-n-' || substr(md5(random()::text),1,8), 'UTC') returning id into v_nostate;

  v_mgr := gen_random_uuid(); v_admin := gen_random_uuid(); v_emp := gen_random_uuid(); v_viewer := gen_random_uuid();
  v_coord := gen_random_uuid(); v_portal := gen_random_uuid(); v_plat := gen_random_uuid(); v_admin_b := gen_random_uuid();
  v_admin_ns := gen_random_uuid(); v_sc := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 'chw-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'
    from unnest(array[v_mgr, v_admin, v_emp, v_viewer, v_coord, v_portal, v_plat, v_admin_b, v_admin_ns, v_sc]) u;
  insert into public.profiles (id, tenant_id, full_name)
  values (v_mgr, v_a, 'CHW Manager'), (v_admin, v_a, 'CHW Admin'), (v_emp, v_a, 'CHW Worker'), (v_viewer, v_a, 'CHW Viewer'),
         (v_coord, v_a, 'CHW Coordinator'), (v_portal, v_a, 'CHW Portal'), (v_plat, v_a, 'CHW Platform'),
         (v_admin_b, v_b, 'CHW Admin B'), (v_admin_ns, v_nostate, 'CHW Admin N'), (v_sc, null, 'CHW SC firm')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role)
  values (v_mgr, 'manager'), (v_admin, 'company_admin'), (v_emp, 'employee'), (v_viewer, 'viewer'),
         (v_coord, 'employee'), (v_portal, 'client'), (v_plat, 'platform_admin'),
         (v_admin_b, 'company_admin'), (v_admin_ns, 'company_admin')
  on conflict do nothing;
  insert into public.employees (tenant_id, user_id, full_name, is_active) values (v_a, v_emp, 'CHW Worker', true) returning id into v_e1;

  insert into public.clients (tenant_id, name, segment, status) values (v_a, 'CHW Participant', 'ndis', 'active') returning id into v_client;
  insert into public.clients (tenant_id, name, segment, status) values (v_a, 'CHW Participant Two', 'ndis', 'active') returning id into v_client2;
  insert into public.client_assignments (tenant_id, client_id, employee_id, is_active) values (v_a, v_client, v_e1, true);
  insert into public.coordinator_assignments (tenant_id, user_id, client_id, is_active) values (v_a, v_coord, v_client, true);

  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, plan_start_date, plan_end_date, total_budget)
  values (v_a, v_client, 'ndis', 'ndis', 'active', current_date - 30, current_date + 300, 50000) returning id into v_plan;
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, plan_start_date, plan_end_date, total_budget)
  values (v_a, v_client2, 'ndis', 'ndis', 'active', current_date - 30, current_date + 300, 50000) returning id into v_plan2;
  insert into public.care_plan_goals (tenant_id, care_plan_id, goal_text) values (v_a, v_plan, 'Cook a meal weekly') returning id into v_goal;
  insert into public.care_plan_goals (tenant_id, care_plan_id, goal_text) values (v_a, v_plan2, 'Join a club') returning id into v_goal2;
  insert into public.care_plan_supports (tenant_id, care_plan_id, support_category, allocated_amount) values (v_a, v_plan, 'core', 1000) returning id into v_sup;
  insert into public.medications (tenant_id, client_id, medication_name, dosage, is_active) values (v_a, v_client, 'Paracetamol', '500mg', true) returning id into v_med;
  insert into public.medications (tenant_id, client_id, medication_name, dosage, is_active) values (v_a, v_client2, 'Ibuprofen', '200mg', true) returning id into v_med2;
  -- an AI-extracted plan for the coordinator's assigned client, still awaiting manager approval
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, review_status, ai_extracted_data)
  values (v_a, v_client, 'ndis', 'ndis', 'active', 'pending_review', '{"goals":[]}'::jsonb) returning id into v_pending_c;
  insert into public.care_plan_goals (tenant_id, care_plan_id, goal_text, review_status)
  values (v_a, v_pending_c, 'Pending AI goal', 'pending_review') returning id into v_pgoal_c;
  insert into public.medications (tenant_id, client_id, medication_name, dosage, is_active) values (v_a, v_client, 'Vitamin D', '1000IU', true) returning id into v_med3;

  -- ============================================================================================
  -- C: non-staff (employee / viewer / client-portal) refused on every plan table
  -- ============================================================================================
  foreach v_uid in array array[v_emp, v_viewer, v_portal] loop
    perform set_config('role', 'authenticated', true);
    perform set_config('request.jwt.claims', json_build_object('sub', v_uid, 'role', 'authenticated')::text, true);

    begin
      insert into public.care_plans (tenant_id, client_id) values (v_a, v_client);
      fails := fails || '[C1 non-staff inserted a care plan] ';
    exception when insufficient_privilege then null; end;
    update public.care_plans set total_budget = 1 where id = v_plan;
    get diagnostics v_n = row_count;
    if v_n <> 0 then fails := fails || '[C2 non-staff edited a care plan] '; end if;
    delete from public.care_plans where id = v_plan;
    get diagnostics v_n = row_count;
    if v_n <> 0 then fails := fails || '[C3 non-staff deleted a care plan] '; end if;

    begin
      insert into public.care_plan_goals (tenant_id, care_plan_id, goal_text) values (v_a, v_plan, 'Injected goal');
      fails := fails || '[C4 non-staff inserted a goal] ';
    exception when insufficient_privilege then null; end;
    update public.care_plan_goals set status = 'achieved' where id = v_goal;
    get diagnostics v_n = row_count;
    if v_n <> 0 then fails := fails || '[C5 non-staff edited a goal] '; end if;

    begin
      insert into public.care_plan_supports (tenant_id, care_plan_id, support_category, allocated_amount) values (v_a, v_plan, 'core', 99999);
      fails := fails || '[C6 non-staff inserted a funded support] ';
    exception when insufficient_privilege then null; end;
    update public.care_plan_supports set allocated_amount = 99999 where id = v_sup;
    get diagnostics v_n = row_count;
    if v_n <> 0 then fails := fails || '[C7 non-staff edited a funded support] '; end if;

    begin
      insert into public.medications (tenant_id, client_id, medication_name) values (v_a, v_client, 'Injected med');
      fails := fails || '[C8 non-staff added a medication to the chart] ';
    exception when insufficient_privilege then null; end;
    update public.medications set dosage = '5000mg' where id = v_med;
    get diagnostics v_n = row_count;
    if v_n <> 0 then fails := fails || '[C9 non-staff changed a medication dose] '; end if;
    delete from public.medications where id = v_med;
    get diagnostics v_n = row_count;
    if v_n <> 0 then fails := fails || '[C10 non-staff deleted a medication] '; end if;
    perform set_config('role', 'postgres', true); reset role;
  end loop;

  -- ============================================================================================
  -- E: the worker still records administration for their own client
  -- ============================================================================================
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_emp, 'role', 'authenticated')::text, true);
  begin
    insert into public.emar_records (tenant_id, medication_id, client_id, employee_id, administered_at, status, administered_by)
    values (v_a, v_med, v_client, v_e1, now(), 'administered', v_emp);
  exception when others then fails := fails || '[E1 worker could not record medication administration: ' || sqlerrm || '] '; end;
  perform set_config('role', 'postgres', true); reset role;

  -- ============================================================================================
  -- C: manager allowed
  -- ============================================================================================
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  begin
    insert into public.care_plans (tenant_id, client_id, review_status) values (v_a, v_client, 'pending_review') returning id into v_pending;
    insert into public.care_plan_goals (tenant_id, care_plan_id, goal_text, review_status) values (v_a, v_pending, 'Pending goal', 'pending_review');
    insert into public.care_plan_supports (tenant_id, care_plan_id, support_category, allocated_amount, review_status) values (v_a, v_pending, 'core', 10, 'pending_review');
    insert into public.medications (tenant_id, client_id, medication_name) values (v_a, v_client2, 'Manager med');
    update public.care_plans set notes = 'reviewed' where id = v_plan;
    get diagnostics v_n = row_count;
    if v_n <> 1 then fails := fails || '[C11 manager plan update affected ' || v_n || ' rows] '; end if;
    update public.medications set dosage = '1g' where id = v_med2;
    get diagnostics v_n = row_count;
    if v_n <> 1 then fails := fails || '[C12 manager medication update affected ' || v_n || ' rows] '; end if;
    update public.care_plan_goals set progress_pct = 40 where id = v_goal2;
    get diagnostics v_n = row_count;
    if v_n <> 1 then fails := fails || '[C13 manager goal update affected ' || v_n || ' rows] '; end if;
    delete from public.medications where id = v_med3;
    get diagnostics v_n = row_count;
    if v_n <> 1 then fails := fails || '[C30 manager medication delete affected ' || v_n || ' rows] '; end if;
  exception when others then fails := fails || '[C14 manager refused: ' || sqlerrm || '] '; end;
  -- S: intake approval by a manager still promotes the plan and its children
  begin
    v_j := public.approve_pending_care_plan(v_pending);
    select count(*) into v_n from public.care_plan_goals where care_plan_id = v_pending and review_status = 'active';
    if v_n <> 1 then fails := fails || '[S1 approval did not promote the pending goal] '; end if;
  exception when others then fails := fails || '[S1 manager approval failed: ' || sqlerrm || '] '; end;
  perform set_config('role', 'postgres', true); reset role;

  -- ============================================================================================
  -- C: coordinator — assigned client only
  -- ============================================================================================
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_coord, 'role', 'authenticated')::text, true);
  begin
    insert into public.care_plan_goals (tenant_id, care_plan_id, goal_text) values (v_a, v_plan, 'Coordinator goal');
    update public.care_plan_goals set progress_pct = 70 where id = v_goal;
    get diagnostics v_n = row_count;
    if v_n <> 1 then fails := fails || '[C15 coordinator goal update (assigned) affected ' || v_n || ' rows] '; end if;
    update public.medications set instructions = 'With food' where id = v_med;
    get diagnostics v_n = row_count;
    if v_n <> 1 then fails := fails || '[C16 coordinator medication update (assigned) affected ' || v_n || ' rows] '; end if;
  exception when others then fails := fails || '[C17 coordinator refused on an assigned client: ' || sqlerrm || '] '; end;
  begin
    insert into public.care_plan_goals (tenant_id, care_plan_id, goal_text) values (v_a, v_plan2, 'Unassigned goal');
    fails := fails || '[C18 coordinator wrote a goal for an unassigned client] ';
  exception when insufficient_privilege then null; end;
  update public.care_plans set total_budget = 1 where id = v_plan2;
  get diagnostics v_n = row_count;
  if v_n <> 0 then fails := fails || '[C19 coordinator edited an unassigned client''s plan] '; end if;
  update public.medications set dosage = '9g' where id = v_med2;
  get diagnostics v_n = row_count;
  if v_n <> 0 then fails := fails || '[C20 coordinator edited an unassigned client''s medication] '; end if;
  begin
    perform public.approve_pending_care_plan(v_plan2);
    fails := fails || '[C21 coordinator reached intake approval] ';
  exception when others then null; end;
  -- C23 intake approval cannot be bypassed by a coordinator writing review_status directly
  begin
    update public.care_plans set review_status = 'active' where id = v_pending_c;
    fails := fails || '[C23 coordinator self-approved a pending plan] ';
  exception when insufficient_privilege then null; end;
  begin
    update public.care_plan_goals set review_status = 'active' where id = v_pgoal_c;
    fails := fails || '[C24 coordinator activated a pending goal] ';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.care_plan_goals (tenant_id, care_plan_id, goal_text, review_status) values (v_a, v_pending_c, 'Live goal on pending plan', 'active');
    fails := fails || '[C25 coordinator inserted a live goal under a pending plan] ';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.care_plans (tenant_id, client_id, review_status, ai_extracted_data) values (v_a, v_client, 'active', '{"goals":[]}'::jsonb);
    fails := fails || '[C26 coordinator inserted an AI-extracted plan as active] ';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.care_plans (tenant_id, client_id, review_status, ai_extracted_data) values (v_a, v_client, 'pending_review', '{"goals":[]}'::jsonb);
    update public.care_plan_goals set progress_notes = 'Coordinator note' where id = v_pgoal_c;
    get diagnostics v_n = row_count;
    if v_n <> 1 then fails := fails || '[C27 coordinator could not edit a pending goal''s text (' || v_n || ')] '; end if;
  exception when others then fails := fails || '[C27 coordinator refused a pending-review intake / goal edit: ' || sqlerrm || '] '; end;
  -- C28 deletes cascade into finance / administration records: staff only
  delete from public.care_plans where id = v_plan;
  get diagnostics v_n = row_count;
  if v_n <> 0 then fails := fails || '[C28 coordinator deleted a care plan] '; end if;
  delete from public.medications where id = v_med;
  get diagnostics v_n = row_count;
  if v_n <> 0 then fails := fails || '[C29 coordinator deleted a medication (and its eMAR history)] '; end if;

  -- ============================================================================================
  -- D (owner decision D, 2026-09-27): an assigned coordinator AMENDS care plans end to end, with the
  -- same payloads the web app sends (CarePlansTab save, GoalsTracker, EMARTab addMed / discontinue),
  -- and a manual plan goes live without manager approval.
  -- ============================================================================================
  begin
    update public.care_plans
       set client_id = v_client, plan_type = 'ndis', ndis_number = '430000001',
           plan_start_date = current_date - 30, plan_end_date = current_date + 330,
           plan_manager = 'PM Co', support_coordinator = 'CHW Coordinator', status = 'active',
           total_budget = 61000, notes = 'Amended by coordinator', tenant_id = v_a,
           created_by = v_coord, updated_at = now()
     where id = v_plan;
    get diagnostics v_n = row_count;
    if v_n <> 1 then fails := fails || '[D1 coordinator plan amendment (CarePlansTab payload) affected ' || v_n || ' rows] '; end if;
  exception when others then fails := fails || '[D1 coordinator plan amendment refused: ' || sqlerrm || '] '; end;
  begin
    v_t := public.decrypt_care_plan_ndis(v_plan);
    if v_t is distinct from '430000001' then fails := fails || '[D2 coordinator cannot read back the plan NDIS number for editing: ' || coalesce(v_t, 'null') || '] '; end if;
  exception when others then fails := fails || '[D2 decrypt_care_plan_ndis refused for the coordinator: ' || sqlerrm || '] '; end;
  begin
    insert into public.care_plans (tenant_id, client_id, plan_type, status, plan_start_date, plan_end_date, total_budget, created_by)
    values (v_a, v_client, 'ndis', 'active', current_date, current_date + 365, 0, v_coord) returning id into v_ov;
    select count(*) into v_n from public.care_plans where id = v_ov and review_status = 'active';
    if v_n <> 1 then fails := fails || '[D3 coordinator manual plan is not live (review_status)] '; end if;
    insert into public.care_plan_goals (tenant_id, care_plan_id, goal_text, category, status) values (v_a, v_ov, 'Manual goal', 'daily_living', 'in_progress') returning id into v_ov_add;
    select count(*) into v_n from public.care_plan_goals where id = v_ov_add and review_status = 'active';
    if v_n <> 1 then fails := fails || '[D4 goal on a coordinator manual plan is not live] '; end if;
    update public.care_plan_goals set status = 'achieved', updated_at = now() where id = v_ov_add;
    get diagnostics v_n = row_count;
    if v_n <> 1 then fails := fails || '[D5 coordinator goal status change affected ' || v_n || ' rows] '; end if;
  exception when others then fails := fails || '[D3-D5 coordinator manual plan / goal refused: ' || sqlerrm || '] '; end;
  begin
    insert into public.care_plan_supports (tenant_id, care_plan_id, support_category, allocated_amount) values (v_a, v_plan, 'capacity_building', 2500);
    update public.care_plan_supports set allocated_amount = 1500 where id = v_sup;
    get diagnostics v_n = row_count;
    if v_n <> 1 then fails := fails || '[D6 coordinator support update affected ' || v_n || ' rows] '; end if;
  exception when others then fails := fails || '[D6 coordinator support insert / update refused: ' || sqlerrm || '] '; end;
  begin
    insert into public.medications (tenant_id, client_id, medication_name, dosage, frequency, route, prescriber, instructions,
                                    is_prn, start_date, end_date, allergy_override_ack, allergy_override_detail)
    values (v_a, v_client, 'Movicol', '1 sachet', 'once daily', 'oral', 'Dr CHW', 'In water', false, current_date, null, false, null)
    returning id into v_ov;
    update public.medications set dosage = '2 sachets', updated_at = now() where id = v_ov;
    get diagnostics v_n = row_count;
    if v_n <> 1 then fails := fails || '[D7 coordinator medication plan update affected ' || v_n || ' rows] '; end if;
    update public.medications set is_active = false, end_date = current_date, updated_at = now() where id = v_ov;
    get diagnostics v_n = row_count;
    if v_n <> 1 then fails := fails || '[D8 coordinator could not discontinue a medication (' || v_n || ')] '; end if;
  exception when others then fails := fails || '[D7-D8 coordinator medication insert / update refused: ' || sqlerrm || '] '; end;
  v_ov := null; v_ov_add := null;
  perform set_config('role', 'postgres', true); reset role;
  select count(*) into v_n from public.care_plans where id = v_plan and total_budget = 61000 and ndis_number_enc is not null and ndis_number is null;
  if v_n <> 1 then fails := fails || '[D9 coordinator plan amendment not saved (or NDIS number left in clear text)] '; end if;

  -- an inactive assignment grants nothing
  update public.coordinator_assignments set is_active = false where user_id = v_coord;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_coord, 'role', 'authenticated')::text, true);
  update public.care_plan_goals set progress_pct = 10 where id = v_goal;
  get diagnostics v_n = row_count;
  if v_n <> 0 then fails := fails || '[C22 inactive coordinator assignment still writes] '; end if;
  update public.care_plans set notes = 'after unassignment' where id = v_plan;
  get diagnostics v_n = row_count;
  if v_n <> 0 then fails := fails || '[D10 inactive coordinator assignment still amends the plan] '; end if;
  update public.medications set dosage = '3 sachets' where id = v_med;
  get diagnostics v_n = row_count;
  if v_n <> 0 then fails := fails || '[D11 inactive coordinator assignment still amends medications] '; end if;
  perform set_config('role', 'postgres', true); reset role;

  -- ============================================================================================
  -- S: SC business-entity path keeps working
  -- ============================================================================================
  insert into public.business_entities (tenant_id, entity_type, legal_name, status) values (v_a, 'support_coordination', 'CHW SC', 'active') returning id into v_entity;
  insert into public.business_entity_members (entity_id, user_id, role, active) values (v_entity, v_sc, 'owner', true);
  insert into public.participant_engagements (tenant_id, participant_id, entity_id, service_kind, status) values (v_a, v_client, v_entity, 'sc', 'active');
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_sc, 'role', 'authenticated')::text, true);
  begin
    perform public.set_sc_goal_progress(v_client, v_goal, 'on_track', 55);
  exception when others then fails := fails || '[S2 SC entity goal progress refused: ' || sqlerrm || '] '; end;
  perform set_config('role', 'postgres', true); reset role;
  select count(*) into v_n from public.care_plan_goals where id = v_goal and progress_pct = 55;
  if v_n <> 1 then fails := fails || '[S3 SC goal progress not saved] '; end if;

  -- ============================================================================================
  -- H: holidays
  -- ============================================================================================
  insert into public.public_holidays (jurisdiction, holiday_date, name, source)
  values ('NSW', v_state_day, 'CHW State Day', 'regression'), ('NATIONAL', v_nat_day, 'CHW National Day', 'regression');

  -- H1 employee / manager may not override
  foreach v_uid in array array[v_emp, v_mgr] loop
    perform set_config('role', 'authenticated', true);
    perform set_config('request.jwt.claims', json_build_object('sub', v_uid, 'role', 'authenticated')::text, true);
    begin
      perform public.set_tenant_holiday_override(v_state_day, 'remove', null, null);
      fails := fails || '[H1 non-admin overrode a holiday] ';
    exception when insufficient_privilege then null; end;
    perform set_config('role', 'postgres', true); reset role;
  end loop;

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  -- H2 no direct writes to the override table or the shared table
  begin
    insert into public.tenant_public_holidays (tenant_id, jurisdiction, holiday_date, action, name) values (v_a, 'NSW', date '2033-04-01', 'add', 'Direct');
    fails := fails || '[H2 company admin wrote tenant_public_holidays directly] ';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.public_holidays (jurisdiction, holiday_date, name) values ('NSW', date '2033-04-02', 'Shared write');
    fails := fails || '[H3 company admin wrote the shared public_holidays table] ';
  exception when insufficient_privilege then null; end;
  -- H4 a national holiday cannot be un-observed
  begin
    perform public.set_tenant_holiday_override(v_nat_day, 'remove', null, null);
    fails := fails || '[H4 company admin removed a NATIONAL holiday] ';
  exception when insufficient_privilege then null; end;
  -- H5 remove own state holiday + add an organisation day
  begin
    v_ov := public.set_tenant_holiday_override(v_state_day, 'remove', null, 'Not observed under our EA');
    v_ov_add := public.set_tenant_holiday_override(v_extra_day, 'add', 'CHW Show Day', null);
  exception when others then fails := fails || '[H5 company admin override refused: ' || sqlerrm || '] '; end;
  begin
    perform public.set_tenant_holiday_override(v_nat_day, 'add', 'Duplicate', null);
    fails := fails || '[H6 added a day that is already a public holiday] ';
  exception when unique_violation then null; end;
  begin
    perform public.set_tenant_holiday_override(date '2033-05-05', 'remove', null, null);
    fails := fails || '[H7 removed a date that is not a state holiday] ';
  exception when invalid_parameter_value then null; end;

  select count(*) into v_n from public.effective_public_holidays('NSW', date '2033-03-01', date '2033-03-31') e where e.holiday_date = v_state_day;
  if v_n <> 0 then fails := fails || '[H8 removed state day still effective for the overriding tenant] '; end if;
  select count(*) into v_n from public.effective_public_holidays(null, date '2033-03-01', date '2033-03-31') e where e.holiday_date = v_extra_day and e.origin = 'organisation';
  if v_n <> 1 then fails := fails || '[H9 organisation day not effective for its tenant] '; end if;
  select count(*) into v_n from public.effective_public_holidays('NSW', date '2033-03-01', date '2033-03-31') e where e.holiday_date = v_nat_day;
  if v_n <> 1 then fails := fails || '[H10 national day missing] '; end if;
  -- overrides are state-scoped: browsing VIC shows none of them
  select count(*) into v_n from public.effective_public_holidays('VIC', date '2033-03-01', date '2033-03-31') e where e.origin = 'organisation';
  if v_n <> 0 then fails := fails || '[H11 NSW override leaked into VIC view] '; end if;
  perform set_config('role', 'postgres', true); reset role;

  -- H12 tenant B (also NSW) is unaffected — both caller view and server-side dates
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin_b, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.effective_public_holidays('NSW', date '2033-03-01', date '2033-03-31') e where e.holiday_date = v_state_day;
  if v_n <> 1 then fails := fails || '[H12 tenant A''s removal changed tenant B''s holidays] '; end if;
  select count(*) into v_n from public.effective_public_holidays('NSW', date '2033-03-01', date '2033-03-31') e where e.holiday_date = v_extra_day;
  if v_n <> 0 then fails := fails || '[H13 tenant A''s added day leaked to tenant B] '; end if;
  select count(*) into v_n from public.tenant_public_holidays;
  if v_n <> 0 then fails := fails || '[H14 tenant B can read tenant A''s override rows] '; end if;
  begin
    perform public.delete_tenant_holiday_override(v_ov);
    fails := fails || '[H15 tenant B deleted tenant A''s override] ';
  exception when others then if sqlerrm <> 'override_not_found' then fails := fails || '[H15 unexpected: ' || sqlerrm || '] '; end if; end;
  -- H16 internal helpers are not callable by authenticated
  begin
    perform public.tenant_holiday_dates(v_a, date '2033-03-01', date '2033-03-31');
    fails := fails || '[H16 authenticated called tenant_holiday_dates] ';
  exception when insufficient_privilege then null; end;
  begin
    perform * from public._tenant_holiday_rows(v_a, 'NSW', date '2033-03-01', date '2033-03-31');
    fails := fails || '[H17 authenticated called _tenant_holiday_rows] ';
  exception when insufficient_privilege then null; end;
  begin
    perform public._tenant_holiday_jurisdiction(v_a);
    fails := fails || '[H17b authenticated probed another tenant''s state] ';
  exception when insufficient_privilege then null; end;
  perform set_config('role', 'postgres', true); reset role;

  v_d := public.tenant_holiday_dates(v_a, date '2033-03-01', date '2033-03-31');
  if v_state_day = any(v_d) or not (v_extra_day = any(v_d)) or not (v_nat_day = any(v_d)) then
    fails := fails || '[H18 server-side dates for tenant A wrong: ' || v_d::text || '] ';
  end if;
  v_d := public.tenant_holiday_dates(v_b, date '2033-03-01', date '2033-03-31');
  if not (v_state_day = any(v_d)) or v_extra_day = any(v_d) then
    fails := fails || '[H19 server-side dates for tenant B wrong: ' || v_d::text || '] ';
  end if;
  select count(*) into v_n from public.audit_logs where tenant_id = v_a and action = 'tenant_holiday_override_set';
  if v_n <> 2 then fails := fails || '[H20 override writes not audited (' || v_n || ')] '; end if;

  -- H21 organisation without a known state cannot override
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin_ns, 'role', 'authenticated')::text, true);
  begin
    perform public.set_tenant_holiday_override(v_extra_day, 'add', 'Somewhere day', null);
    fails := fails || '[H21 override accepted with no organisation state] ';
  exception when invalid_parameter_value then null; end;
  perform set_config('role', 'postgres', true); reset role;

  -- H22 restoring (deleting the override) brings the state day back
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  begin
    perform public.delete_tenant_holiday_override(v_ov);
  exception when others then fails := fails || '[H22 restore refused: ' || sqlerrm || '] '; end;
  select count(*) into v_n from public.effective_public_holidays('NSW', date '2033-03-01', date '2033-03-31') e where e.holiday_date = v_state_day;
  if v_n <> 1 then fails := fails || '[H23 restored state day not effective] '; end if;
  perform set_config('role', 'postgres', true); reset role;

  -- H24 platform admin keeps national control of the shared table
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_plat, 'role', 'authenticated')::text, true);
  begin
    insert into public.public_holidays (jurisdiction, holiday_date, name) values ('NATIONAL', date '2033-06-01', 'CHW Platform day');
    delete from public.public_holidays where jurisdiction = 'NATIONAL' and holiday_date = date '2033-06-01' and name = 'CHW Platform day';
    get diagnostics v_n = row_count;
    if v_n <> 1 then fails := fails || '[H24 platform admin could not delete a national holiday] '; end if;
  exception when others then fails := fails || '[H24 platform admin refused: ' || sqlerrm || '] '; end;
  perform set_config('role', 'postgres', true); reset role;

  -- ============================================================================================
  -- V: function hygiene
  -- ============================================================================================
  select string_agg(p.proname, ', ') into v_t
    from pg_proc p
   where p.pronamespace = 'public'::regnamespace
     and p.proname in ('can_write_client_plan','can_write_care_plan','can_delete_client_plan','tg_clinical_plan_review_gate',
                       '_tenant_holiday_jurisdiction','_tenant_holiday_rows',
                       'effective_public_holidays','tenant_holiday_dates','set_tenant_holiday_override','delete_tenant_holiday_override')
     and (not p.prosecdef or p.proconfig is null or not exists (select 1 from unnest(p.proconfig) c where c like 'search_path=%'));
  if v_t is not null then fails := fails || '[V1 missing SECURITY DEFINER / search_path: ' || v_t || '] '; end if;
  select string_agg(p.proname, ', ') into v_t
    from pg_proc p
   where p.pronamespace = 'public'::regnamespace
     and p.proname in ('set_tenant_holiday_override','delete_tenant_holiday_override','tg_clinical_plan_review_gate') and p.provolatile <> 'v';
  if v_t is not null then fails := fails || '[V2 writers not VOLATILE: ' || v_t || '] '; end if;
  select count(*) into v_n from pg_trigger where tgrelid = 'public.tenant_public_holidays'::regclass and tgname = 'trg_auditor_read_only';
  if v_n <> 1 then fails := fails || '[V3 auditor write block missing on tenant_public_holidays] '; end if;

  if fails <> '' then raise exception 'clinical_holiday_writes_regression FAIL: %', fails; end if;
  raise notice 'clinical_holiday_writes_regression PASS';
end $$;

rollback;

-- Coordinator workspace + assignment management (20260929100000_coordinator_workspace).
-- Runs in CI against a database built from migrations; everything is rolled back.
--
-- Pins:
--   A  assign / unassign permissions: only managers / company admins of the tenant; employees,
--      viewers and auditors are refused; only ELIGIBLE people can be assigned (managers, company
--      admins, employees a manager marked as coordinators); every write is audit-logged and
--      notifies the coordinator
--   X  cross-tenant refusal: another tenant's manager cannot assign to, list, edit or end this
--      tenant's assignments, and cannot assign this tenant's staff
--   W  assignment window: an upcoming assignment grants nothing until its start date; ending an
--      assignment removes plan-write access at once; history is kept and re-assigning works;
--      a legacy is_active = false write is recorded as ended
--   C  coordinator reads: the caseload lists only the caller's assigned clients; the overview /
--      timeline refuse an unassigned client; an unassigned (or ended) coordinator is refused; an
--      assigned employee-coordinator amends the plan (release #40 path) but cannot delete it, and
--      reads the client's allergies (medication cross-check); amends goals, supports and the
--      medication chart and adds a plan that goes live, but deletes none of them; funding refused
--   D  designation: only managers mark employees; revoking with open assignments is refused;
--      direct table inserts naming an ineligible person are refused by RLS
--   M  the phone coordinator portal (/m, mportal_coord_caseload) lists exactly the same current
--      assignments as the web caseload — upcoming and ended ones in neither
--   E  eligibility holds for the life of an assignment: a coordinator demoted, given a viewer role or
--      moved out of the tenant loses it (and plan writes) at commit, audited; a role swap keeps it;
--      eligibility is not readable across tenants; employees read only their own coordinator mark
--   V  new functions have a pinned search_path; writers are VOLATILE; the new table carries the
--      auditor write block

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_a uuid; v_b uuid;
  v_mgr uuid; v_admin uuid; v_emp uuid; v_coord uuid; v_worker_coord uuid; v_viewer uuid; v_aud uuid; v_mgr_b uuid; v_emp_b uuid;
  v_c1 uuid; v_c2 uuid; v_c3 uuid; v_cb uuid; v_plan1 uuid; v_plan2 uuid; v_e_wc uuid;
  v_asg uuid; v_asg2 uuid; v_asg3 uuid; v_j jsonb; v_n int; v_t text; v_today date;
  v_goal uuid; v_sup uuid; v_med uuid; v_newplan uuid;
  fails text := '';
begin
  insert into public.tenants (name, slug, timezone) values ('CW A', 'cw-a-' || substr(md5(random()::text),1,8), 'Australia/Sydney') returning id into v_a;
  insert into public.tenants (name, slug, timezone) values ('CW B', 'cw-b-' || substr(md5(random()::text),1,8), 'Australia/Sydney') returning id into v_b;
  v_today := (now() at time zone public.tenant_tz(v_a))::date;

  v_mgr := gen_random_uuid(); v_admin := gen_random_uuid(); v_emp := gen_random_uuid(); v_coord := gen_random_uuid();
  v_worker_coord := gen_random_uuid(); v_viewer := gen_random_uuid(); v_aud := gen_random_uuid(); v_mgr_b := gen_random_uuid();
  v_emp_b := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 'cw-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'
    from unnest(array[v_mgr, v_admin, v_emp, v_coord, v_worker_coord, v_viewer, v_aud, v_mgr_b, v_emp_b]) u;
  insert into public.profiles (id, tenant_id, full_name)
  values (v_mgr, v_a, 'CW Manager'), (v_admin, v_a, 'CW Admin'), (v_emp, v_a, 'CW Worker'), (v_coord, v_a, 'CW Coordinator'),
         (v_worker_coord, v_a, 'CW Worker Coordinator'), (v_viewer, v_a, 'CW Viewer'), (v_aud, v_a, 'CW Auditor'),
         (v_mgr_b, v_b, 'CW Manager B'), (v_emp_b, v_b, 'CW Worker B')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role)
  values (v_mgr, 'manager'), (v_admin, 'company_admin'), (v_emp, 'employee'), (v_coord, 'employee'),
         (v_worker_coord, 'employee'), (v_viewer, 'viewer'), (v_aud, 'auditor'), (v_mgr_b, 'manager'), (v_emp_b, 'employee')
  on conflict do nothing;
  -- v_worker_coord is ALSO a support worker (has an employees row) — the worker-scoped RLS applies to them.
  insert into public.employees (tenant_id, user_id, full_name, is_active) values (v_a, v_worker_coord, 'CW Worker Coordinator', true) returning id into v_e_wc;

  insert into public.clients (tenant_id, name, segment, status) values (v_a, 'CW Participant One', 'ndis', 'active') returning id into v_c1;
  insert into public.clients (tenant_id, name, segment, status) values (v_a, 'CW Participant Two', 'ndis', 'active') returning id into v_c2;
  insert into public.clients (tenant_id, name, segment, status) values (v_a, 'CW Participant Three', 'aged_care', 'active') returning id into v_c3;
  insert into public.clients (tenant_id, name, segment, status) values (v_b, 'CW Other Tenant', 'ndis', 'active') returning id into v_cb;
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, plan_start_date, plan_end_date, total_budget)
  values (v_a, v_c1, 'ndis', 'ndis', 'active', v_today - 30, v_today + 20, 40000) returning id into v_plan1;
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, plan_start_date, plan_end_date, total_budget)
  values (v_a, v_c2, 'ndis', 'ndis', 'active', v_today - 30, v_today + 300, 40000) returning id into v_plan2;
  insert into public.client_allergies (tenant_id, client_id, allergen, severity) values (v_a, v_c1, 'Penicillin', 'severe');
  insert into public.client_notes (tenant_id, client_id, author_id, note_type, content) values (v_a, v_c1, v_mgr::text, 'general', 'Met with family.');
  insert into public.care_plan_goals (tenant_id, care_plan_id, goal_text, status) values (v_a, v_plan1, 'Community access', 'discontinued') returning id into v_goal;
  insert into public.care_plan_supports (tenant_id, care_plan_id, support_category, allocated_amount) values (v_a, v_plan1, 'core', 1000) returning id into v_sup;
  insert into public.medications (tenant_id, client_id, medication_name, dosage) values (v_a, v_c1, 'Paracetamol', '500mg') returning id into v_med;

  -- ============================================================================================
  -- A: permissions
  -- ============================================================================================
  foreach v_t in array array[v_emp::text, v_viewer::text, v_aud::text, v_coord::text] loop
    perform set_config('role', 'authenticated', true);
    perform set_config('request.jwt.claims', json_build_object('sub', v_t, 'role', 'authenticated')::text, true);
    begin
      perform public.assign_coordinator(v_c1, v_mgr, null, null, null);
      fails := fails || '[A1 non-manager ' || v_t || ' assigned a coordinator] ';
    exception when others then if sqlerrm <> 'not_authorised' then fails := fails || '[A1 unexpected: ' || sqlerrm || '] '; end if; end;
    begin
      perform public.set_coordinator_designation(v_emp, true);
      fails := fails || '[A2 non-manager designated a coordinator] ';
    exception when others then null; end;
    begin
      perform * from public.coordinator_assignment_list(null, true);
      fails := fails || '[A3 non-manager listed assignments] ';
    exception when others then null; end;
    -- direct table insert refused too
    begin
      insert into public.coordinator_assignments (tenant_id, user_id, client_id) values (v_a, v_t::uuid, v_c1);
      fails := fails || '[A4 non-manager inserted an assignment directly] ';
    exception when others then null; end;
    perform set_config('role', 'postgres', true); reset role;
  end loop;

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  -- an employee who is not marked as a coordinator is not eligible
  begin
    perform public.assign_coordinator(v_c1, v_coord, null, null, null);
    fails := fails || '[A5 undesignated employee assigned] ';
  exception when others then if sqlerrm <> 'not_an_eligible_coordinator' then fails := fails || '[A5 unexpected: ' || sqlerrm || '] '; end if; end;
  -- a viewer can never be designated
  begin
    perform public.set_coordinator_designation(v_viewer, true);
    fails := fails || '[A6 viewer designated] ';
  exception when others then null; end;
  -- direct insert of an ineligible person refused by RLS
  begin
    insert into public.coordinator_assignments (tenant_id, user_id, client_id) values (v_a, v_coord, v_c1);
    fails := fails || '[D1 direct insert of ineligible coordinator] ';
  exception when others then null; end;

  perform public.set_coordinator_designation(v_coord, true);
  perform public.set_coordinator_designation(v_worker_coord, true);
  v_j := public.assign_coordinator(v_c1, v_coord, null, null, 'Primary coordinator');
  v_asg := (v_j->>'id')::uuid;
  if v_j->>'status' <> 'current' then fails := fails || '[A7 new assignment not current: ' || v_j::text || '] '; end if;
  perform set_config('role', 'postgres', true); reset role;

  if not exists (select 1 from public.coordinator_assignments where id = v_asg and is_active and assigned_by = v_mgr and start_date = v_today) then
    fails := fails || '[A8 assignment row not active / attributed] ';
  end if;
  if not exists (select 1 from public.audit_logs where entity_id = v_asg and action = 'coordinator_assigned' and user_id = v_mgr and tenant_id = v_a) then
    fails := fails || '[A9 no audit entry for the assignment] ';
  end if;
  if not exists (select 1 from public.notifications where user_id = v_coord and tenant_id = v_a and title = 'Participant added to your caseload') then
    fails := fails || '[A10 coordinator not notified] ';
  end if;
  if not exists (select 1 from public.audit_logs where action = 'coordinator_designated' and tenant_id = v_a) then
    fails := fails || '[A11 designation not audited] ';
  end if;

  -- duplicate refused; bulk skips it and assigns the rest; a company admin may assign too
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  begin
    perform public.assign_coordinator(v_c1, v_coord, null, null, null);
    fails := fails || '[A12 duplicate assignment accepted] ';
  exception when others then if sqlerrm <> 'coordinator_already_assigned' then fails := fails || '[A12 unexpected: ' || sqlerrm || '] '; end if; end;
  v_j := public.assign_coordinator_bulk(array[v_c1, v_c3, v_cb], v_coord, null, null, null);
  if jsonb_array_length(v_j->'assigned') <> 1 or jsonb_array_length(v_j->'skipped') <> 2 then
    fails := fails || '[A13 bulk result wrong: ' || v_j::text || '] ';
  end if;
  begin
    perform public.assign_coordinator(v_c2, v_coord, v_today, v_today - 1, null);
    fails := fails || '[A14 end before start accepted] ';
  exception when others then if sqlerrm <> 'end_before_start' then fails := fails || '[A14 unexpected: ' || sqlerrm || '] '; end if; end;
  perform set_config('role', 'postgres', true); reset role;
  if not exists (select 1 from public.coordinator_assignments where client_id = v_c3 and user_id = v_coord and program_type = 'aged_care' and is_active) then
    fails := fails || '[A15 bulk did not assign the aged-care client under its programme] ';
  end if;

  -- ============================================================================================
  -- X: cross-tenant
  -- ============================================================================================
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr_b, 'role', 'authenticated')::text, true);
  begin
    perform public.assign_coordinator(v_c2, v_mgr_b, null, null, null);
    fails := fails || '[X1 manager B assigned to tenant A client] ';
  exception when others then if sqlerrm <> 'client_not_found' then fails := fails || '[X1 unexpected: ' || sqlerrm || '] '; end if; end;
  begin
    perform public.assign_coordinator(v_cb, v_mgr, null, null, null);
    fails := fails || '[X2 manager B assigned a tenant A manager] ';
  exception when others then if sqlerrm <> 'not_an_eligible_coordinator' then fails := fails || '[X2 unexpected: ' || sqlerrm || '] '; end if; end;
  begin
    perform public.end_coordinator_assignment(v_asg, 'hostile');
    fails := fails || '[X3 manager B ended a tenant A assignment] ';
  exception when others then if sqlerrm <> 'assignment_not_found' then fails := fails || '[X3 unexpected: ' || sqlerrm || '] '; end if; end;
  begin
    perform public.update_coordinator_assignment(v_asg, v_today, v_today + 1, null);
    fails := fails || '[X4 manager B edited a tenant A assignment] ';
  exception when others then if sqlerrm <> 'assignment_not_found' then fails := fails || '[X4 unexpected: ' || sqlerrm || '] '; end if; end;
  select count(*) into v_n from public.coordinator_assignment_list(null, true) where client_id in (v_c1, v_c2, v_c3);
  if v_n <> 0 then fails := fails || '[X5 manager B listed tenant A assignments] '; end if;
  begin
    perform public.set_coordinator_designation(v_coord, false);
    fails := fails || '[X6 manager B changed a tenant A designation] ';
  exception when others then if sqlerrm <> 'user_not_in_tenant' then fails := fails || '[X6 unexpected: ' || sqlerrm || '] '; end if; end;
  -- direct insert across tenants refused
  begin
    insert into public.coordinator_assignments (tenant_id, user_id, client_id) values (v_b, v_mgr_b, v_c1);
    fails := fails || '[X7 cross-tenant direct insert] ';
  exception when others then null; end;
  perform set_config('role', 'postgres', true); reset role;

  -- ============================================================================================
  -- C: coordinator reads + writes
  -- ============================================================================================
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_coord, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.coordinator_caseload();
  if v_n <> 2 then fails := fails || '[C1 caseload should list exactly the 2 assigned clients, got ' || v_n || '] '; end if;
  if exists (select 1 from public.coordinator_caseload() where client_id in (v_c2, v_cb)) then
    fails := fails || '[C2 caseload lists an unassigned client] ';
  end if;
  if not exists (select 1 from public.coordinator_caseload() where client_id = v_c1 and plan_id = v_plan1
                   and alerts @> '[{"code":"plan_ending"}]'::jsonb and alerts @> '[{"code":"no_goals"}]'::jsonb) then
    fails := fails || '[C3 caseload plan status / alerts wrong] ';
  end if;
  if not exists (select 1 from public.coordinator_caseload() where client_id = v_c3 and alerts @> '[{"code":"no_active_plan"}]'::jsonb) then
    fails := fails || '[C4 missing no_active_plan alert] ';
  end if;
  v_j := public.coordinator_client_overview(v_c1);
  if v_j->'client'->>'name' <> 'CW Participant One' or jsonb_array_length(v_j->'allergies') <> 1 then
    fails := fails || '[C5 overview wrong: ' || v_j::text || '] ';
  end if;
  select count(*) into v_n from public.coordinator_client_timeline(v_c1, 50) where kind = 'note';
  if v_n <> 1 then fails := fails || '[C6 timeline missing the progress note] '; end if;
  begin
    perform public.coordinator_client_overview(v_c2);
    fails := fails || '[C7 overview of an unassigned client] ';
  exception when others then if sqlerrm <> 'not_your_participant' then fails := fails || '[C7 unexpected: ' || sqlerrm || '] '; end if; end;
  begin
    perform * from public.coordinator_client_timeline(v_cb, 10);
    fails := fails || '[C8 timeline of another tenant client] ';
  exception when others then if sqlerrm <> 'not_your_participant' then fails := fails || '[C8 unexpected: ' || sqlerrm || '] '; end if; end;
  -- amend (release #40 path) works for the assigned client, not for another; no delete
  update public.care_plans set notes = 'Coordinator amended' where id = v_plan1;
  get diagnostics v_n = row_count;
  if v_n <> 1 then fails := fails || '[C9 assigned coordinator could not amend the plan] '; end if;
  update public.care_plans set notes = 'Not mine' where id = v_plan2;
  get diagnostics v_n = row_count;
  if v_n <> 0 then fails := fails || '[C10 coordinator amended an unassigned client plan] '; end if;
  delete from public.care_plans where id = v_plan1;
  get diagnostics v_n = row_count;
  if v_n <> 0 then fails := fails || '[C11 coordinator deleted a care plan] '; end if;
  -- the employee-coordinator (no employees row) reads what the workspace's reused components read
  select count(*) into v_n from public.clients where id = v_c1;
  if v_n <> 1 then fails := fails || '[C16 coordinator cannot read the client row] '; end if;
  select count(*) into v_n from public.care_plan_goals where care_plan_id = v_plan1;
  if v_n <> 1 then fails := fails || '[C17 coordinator cannot read the plan goals] '; end if;
  select count(*) into v_n from public.care_plan_supports where care_plan_id = v_plan1;
  if v_n <> 1 then fails := fails || '[C18 coordinator cannot read the plan supports] '; end if;
  select count(*) into v_n from public.medications where client_id = v_c1;
  if v_n <> 1 then fails := fails || '[C19 coordinator cannot read the medication chart] '; end if;
  -- amend paths: goals, supports, medication chart; a manual plan goes live without approval
  update public.care_plan_goals set status = 'active', progress_notes = 'Restarted' where id = v_goal;
  get diagnostics v_n = row_count;
  if v_n <> 1 then fails := fails || '[C20 coordinator could not amend a goal] '; end if;
  insert into public.care_plan_goals (tenant_id, care_plan_id, goal_text, status) values (v_a, v_plan1, 'Cook weekly', 'active');
  update public.care_plan_supports set allocated_amount = 1200 where id = v_sup;
  get diagnostics v_n = row_count;
  if v_n <> 1 then fails := fails || '[C21 coordinator could not amend a support line] '; end if;
  insert into public.care_plan_supports (tenant_id, care_plan_id, support_category, allocated_amount) values (v_a, v_plan1, 'capacity_building', 300);
  update public.medications set dosage = '1g' where id = v_med;
  get diagnostics v_n = row_count;
  if v_n <> 1 then fails := fails || '[C22 coordinator could not amend the medication chart] '; end if;
  insert into public.medications (tenant_id, client_id, medication_name, dosage) values (v_a, v_c1, 'Vitamin D', '1000IU');
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, plan_start_date, plan_end_date, created_by)
  values (v_a, v_c1, 'ndis', 'ndis', 'active', v_today + 21, v_today + 386, v_coord) returning id into v_newplan;
  if (select review_status from public.care_plans where id = v_newplan) is distinct from 'active' then
    fails := fails || '[C23 coordinator manual plan did not go live] ';
  end if;
  -- ...but never delete: goals, supports, medications (and care plans, C11)
  delete from public.care_plan_goals where id = v_goal;
  get diagnostics v_n = row_count;
  if v_n <> 0 then fails := fails || '[C24 coordinator deleted a goal] '; end if;
  delete from public.care_plan_supports where id = v_sup;
  get diagnostics v_n = row_count;
  if v_n <> 0 then fails := fails || '[C25 coordinator deleted a support line] '; end if;
  delete from public.medications where id = v_med;
  get diagnostics v_n = row_count;
  if v_n <> 0 then fails := fails || '[C26 coordinator deleted a medication] '; end if;
  -- funding stays manager-only
  begin
    insert into public.funding_buckets (tenant_id, client_id, category_name, allocated_amount, segment) values (v_a, v_c1, 'Core', 10, 'ndis');
    fails := fails || '[C27 coordinator created a funding bucket] ';
  exception when others then if sqlstate <> '42501' then fails := fails || '[C27 unexpected: ' || sqlerrm || '] '; end if; end;
  if (public.my_coordination_access()->>'active_assignments')::int <> 2 then fails := fails || '[C12 my_coordination_access count wrong] '; end if;
  perform set_config('role', 'postgres', true); reset role;

  -- an employee with NO assignment: empty caseload, refused per-client
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_emp, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.coordinator_caseload();
  if v_n <> 0 then fails := fails || '[C13 unassigned employee has a caseload] '; end if;
  begin
    perform public.coordinator_client_overview(v_c1);
    fails := fails || '[C14 unassigned employee opened a coordination record] ';
  exception when others then if sqlerrm <> 'not_your_participant' then fails := fails || '[C14 unexpected: ' || sqlerrm || '] '; end if; end;
  perform set_config('role', 'postgres', true); reset role;

  -- a coordinator who is also a support worker (worker-scoped RLS) reads allergies of an assigned client
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  perform public.assign_coordinator(v_c1, v_worker_coord, null, null, null);
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_worker_coord, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.client_allergies where client_id = v_c1;
  if v_n <> 1 then fails := fails || '[C15 worker-coordinator cannot read the client allergies] '; end if;
  perform set_config('role', 'postgres', true); reset role;

  -- ============================================================================================
  -- W: window + unassign + history
  -- ============================================================================================
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_j := public.assign_coordinator(v_c2, v_coord, v_today + 10, null, null);
  v_asg2 := (v_j->>'id')::uuid;
  if v_j->>'status' <> 'upcoming' then fails := fails || '[W1 future assignment not upcoming] '; end if;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_coord, 'role', 'authenticated')::text, true);
  update public.care_plans set notes = 'Too early' where id = v_plan2;
  get diagnostics v_n = row_count;
  if v_n <> 0 then fails := fails || '[W2 upcoming assignment already grants plan writes] '; end if;
  if not exists (select 1 from public.coordinator_caseload() where client_id = v_c2 and assignment_status = 'upcoming') then
    fails := fails || '[W3 upcoming client not flagged in caseload] ';
  end if;
  begin
    perform public.coordinator_client_overview(v_c2);
    fails := fails || '[W4 upcoming assignment opened the record] ';
  exception when others then null; end;
  -- bring the start forward: access opens
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_j := public.update_coordinator_assignment(v_asg2, v_today, v_today + 90, 'Started early');
  if v_j->>'status' <> 'current' then fails := fails || '[W5 edited assignment not current] '; end if;
  -- revoking the designation while assignments are open is refused
  begin
    perform public.set_coordinator_designation(v_coord, false);
    fails := fails || '[D2 designation revoked with open assignments] ';
  exception when others then if sqlerrm <> 'coordinator_has_open_assignments' then fails := fails || '[D2 unexpected: ' || sqlerrm || '] '; end if; end;
  -- unassign
  v_j := public.end_coordinator_assignment(v_asg, 'Moved to another team');
  if v_j->>'status' <> 'ended' then fails := fails || '[W6 ended assignment status ' || v_j::text || '] '; end if;
  begin
    perform public.end_coordinator_assignment(v_asg, null);
    fails := fails || '[W7 ended twice] ';
  exception when others then null; end;
  perform set_config('role', 'postgres', true); reset role;
  if not exists (select 1 from public.coordinator_assignments where id = v_asg and not is_active and ended_by = v_mgr
                   and end_reason = 'Moved to another team' and end_date = v_today) then
    fails := fails || '[W8 ended row not recorded] ';
  end if;
  if not exists (select 1 from public.audit_logs where entity_id = v_asg and action = 'coordinator_unassigned') then
    fails := fails || '[W9 unassign not audited] ';
  end if;
  if not exists (select 1 from public.notifications where user_id = v_coord and title = 'Participant removed from your caseload') then
    fails := fails || '[W10 unassign not notified] ';
  end if;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_coord, 'role', 'authenticated')::text, true);
  update public.care_plans set notes = 'After unassign' where id = v_plan1;
  get diagnostics v_n = row_count;
  if v_n <> 0 then fails := fails || '[W11 unassigned coordinator still amends the plan] '; end if;
  begin
    perform public.coordinator_client_overview(v_c1);
    fails := fails || '[W12 unassigned coordinator opened the record] ';
  exception when others then if sqlerrm <> 'not_your_participant' then fails := fails || '[W12 unexpected: ' || sqlerrm || '] '; end if; end;
  perform set_config('role', 'postgres', true); reset role;
  -- re-assign: a new row, the old one kept as history
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_asg3 := (public.assign_coordinator(v_c1, v_coord, null, null, null)->>'id')::uuid;
  select count(*) into v_n from public.coordinator_assignment_list(v_c1, true) where user_id = v_coord;
  if v_n <> 2 or v_asg3 = v_asg then fails := fails || '[W13 re-assign did not keep history (' || v_n || ')] '; end if;
  select count(*) into v_n from public.coordinator_assignment_list(v_c1, false) where user_id = v_coord;
  if v_n <> 1 then fails := fails || '[W14 open list should hide ended rows] '; end if;
  perform set_config('role', 'postgres', true); reset role;

  -- legacy writer: is_active = false directly → ended
  update public.coordinator_assignments set is_active = false where id = v_asg3;
  if not exists (select 1 from public.coordinator_assignments where id = v_asg3 and ended_at is not null and not is_active) then
    fails := fails || '[W15 legacy deactivate not recorded as ended] ';
  end if;
  -- a naturally expired window closes on sync without being marked as an explicit unassign
  update public.coordinator_assignments set start_date = v_today - 20, end_date = v_today - 1 where id = v_asg2;
  perform public.sync_coordinator_assignment_windows();
  if not exists (select 1 from public.coordinator_assignments where id = v_asg2 and not is_active and ended_at is null) then
    fails := fails || '[W16 expired window still active / wrongly ended] ';
  end if;

  -- ============================================================================================
  -- M: mobile coordinator portal reflects the same assignments (manager-coordinator)
  -- ============================================================================================
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  perform public.assign_coordinator(v_c2, v_admin, null, null, null);
  perform public.assign_coordinator(v_c3, v_admin, v_today + 5, null, null);   -- upcoming: in neither list
  v_asg := (public.assign_coordinator(v_c1, v_admin, null, null, null)->>'id')::uuid;
  perform public.end_coordinator_assignment(v_asg, null);                        -- ended: in neither list
  select coalesce(jsonb_agg(x->>'id' order by x->>'id'), '[]'::jsonb) into v_j from jsonb_array_elements(public.mportal_coord_caseload()) x;
  if v_j <> (select coalesce(jsonb_agg(client_id::text order by client_id::text), '[]'::jsonb)
               from public.coordinator_caseload() where assignment_status = 'current') then
    fails := fails || '[M1 mobile caseload differs from web caseload: ' || v_j::text || '] ';
  end if;
  if v_j <> jsonb_build_array(v_c2::text) then fails := fails || '[M2 mobile caseload should be exactly the current client] '; end if;
  perform set_config('role', 'postgres', true); reset role;

  -- a manager still deletes goals and support lines (staff path intact)
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  delete from public.care_plan_supports where id = v_sup;
  get diagnostics v_n = row_count;
  if v_n <> 1 then fails := fails || '[C28 manager could not delete a support line] '; end if;
  delete from public.care_plan_goals where id = v_goal;
  get diagnostics v_n = row_count;
  if v_n <> 1 then fails := fails || '[C29 manager could not delete a goal] '; end if;
  perform set_config('role', 'postgres', true); reset role;

  -- ============================================================================================
  -- E: eligibility is enforced for the life of the assignment, not only when assigning
  -- ============================================================================================
  -- E1 eligibility is not an oracle into another tenant
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr_b, 'role', 'authenticated')::text, true);
  if public._coordinator_eligible(v_a, v_mgr) then fails := fails || '[E1 eligibility readable across tenants] '; end if;
  -- E2 designations: an employee sees only their own mark; managers see the tenant's
  perform set_config('request.jwt.claims', json_build_object('sub', v_emp, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.coordinator_designations;
  if v_n <> 0 then fails := fails || '[E2 undesignated employee reads other people''s coordinator marks (' || v_n || ')] '; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_coord, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.coordinator_designations;
  if v_n <> 1 then fails := fails || '[E2b coordinator should read only their own mark (' || v_n || ')] '; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.coordinator_designations where tenant_id = v_a;
  if v_n <> 2 then fails := fails || '[E2c manager should read the tenant''s marks (' || v_n || ')] '; end if;
  perform set_config('role', 'postgres', true); reset role;

  -- E7 an employee-coordinator given a viewer role instead loses the assignment (and the write) at commit
  if not exists (select 1 from public.coordinator_assignments where user_id = v_worker_coord and client_id = v_c1 and is_active) then
    fails := fails || '[E7 setup: worker-coordinator assignment not active] ';
  end if;
  delete from public.user_roles where user_id = v_worker_coord and role = 'employee';
  insert into public.user_roles (user_id, role) values (v_worker_coord, 'viewer');
  set constraints all immediate;
  set constraints all deferred;
  if exists (select 1 from public.coordinator_assignments where user_id = v_worker_coord and ended_at is null) then
    fails := fails || '[E7 demoted coordinator keeps an open assignment] ';
  end if;
  if not exists (select 1 from public.audit_logs where action = 'coordinator_unassigned' and tenant_id = v_a
                   and new_data->>'end_reason' = 'No longer eligible to coordinate') then
    fails := fails || '[E8 automatic unassign not audited] ';
  end if;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_worker_coord, 'role', 'authenticated')::text, true);
  update public.care_plans set notes = 'Demoted' where id = v_plan1;
  get diagnostics v_n = row_count;
  if v_n <> 0 then fails := fails || '[E9 demoted coordinator still amends the plan] '; end if;
  perform set_config('role', 'postgres', true); reset role;

  -- E10 a role swap done as delete + insert (manager -> company admin) keeps the assignment
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  v_asg := (public.assign_coordinator(v_c3, v_mgr, null, null, null)->>'id')::uuid;
  perform set_config('role', 'postgres', true); reset role;
  delete from public.user_roles where user_id = v_mgr and role = 'manager';
  insert into public.user_roles (user_id, role) values (v_mgr, 'company_admin');
  set constraints all immediate;
  set constraints all deferred;
  if not exists (select 1 from public.coordinator_assignments where id = v_asg and is_active and ended_at is null) then
    fails := fails || '[E10 role swap ended an eligible coordinator''s assignment] ';
  end if;
  -- E11 demoted to a plain employee without the coordinator mark → ended
  delete from public.user_roles where user_id = v_mgr and role = 'company_admin';
  insert into public.user_roles (user_id, role) values (v_mgr, 'employee');
  set constraints all immediate;
  set constraints all deferred;
  if not exists (select 1 from public.coordinator_assignments where id = v_asg and not is_active and ended_at is not null) then
    fails := fails || '[E11 unmarked employee (ex-manager) keeps the assignment] ';
  end if;
  -- E12 moved to another tenant → ended
  if not exists (select 1 from public.coordinator_assignments where user_id = v_admin and client_id = v_c2 and ended_at is null) then
    fails := fails || '[E12 setup: admin assignment missing] ';
  end if;
  update public.profiles set tenant_id = v_b where id = v_admin;
  set constraints all immediate;
  set constraints all deferred;
  if exists (select 1 from public.coordinator_assignments where user_id = v_admin and tenant_id = v_a and ended_at is null) then
    fails := fails || '[E12 coordinator moved out of the tenant keeps open assignments] ';
  end if;

  -- ============================================================================================
  -- V: function hygiene
  -- ============================================================================================
  select string_agg(p.proname, ', ') into v_t
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname in ('assign_coordinator', 'assign_coordinator_bulk', 'update_coordinator_assignment', 'end_coordinator_assignment',
                       'set_coordinator_designation', 'coordinator_candidates', 'coordinator_assignment_list', 'coordinator_caseload',
                       'coordinator_client_overview', 'coordinator_client_timeline', 'my_coordination_access', '_coordinator_eligible',
                       '_is_client_coordinator', 'sync_coordinator_assignment_windows', 'tg_coordinator_assignment_window',
                       '_assign_coordinator_one', '_coordination_audit', '_coordinator_eligible_core',
                       '_end_ineligible_coordinator_assignments', 'tg_coordinator_eligibility_changed')
     and p.prosecdef
     and not exists (select 1 from unnest(coalesce(p.proconfig, '{}'::text[])) c where c like 'search_path=%');
  if v_t is not null then fails := fails || '[V1 search_path not pinned: ' || v_t || '] '; end if;
  select string_agg(p.proname, ', ') into v_t
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.provolatile <> 'v'
     and p.proname in ('assign_coordinator', 'assign_coordinator_bulk', 'update_coordinator_assignment', 'end_coordinator_assignment',
                       'set_coordinator_designation', 'sync_coordinator_assignment_windows', '_assign_coordinator_one', '_coordination_audit',
                       '_end_ineligible_coordinator_assignments');
  if v_t is not null then fails := fails || '[V2 writer not VOLATILE: ' || v_t || '] '; end if;
  if not exists (select 1 from pg_trigger where tgrelid = 'public.coordinator_designations'::regclass and tgname = 'trg_auditor_read_only') then
    fails := fails || '[V3 coordinator_designations missing auditor write block] ';
  end if;
  if has_function_privilege('anon', 'public.assign_coordinator(uuid, uuid, date, date, text)', 'execute') then
    fails := fails || '[V4 anon can execute assign_coordinator] ';
  end if;

  if fails <> '' then
    raise exception 'COORDINATOR WORKSPACE REGRESSION FAILED: %', fails;
  end if;
  raise notice 'coordinator workspace regression: all checks passed';
end $$;

rollback;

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
      fails := fails || coalesce('[A1 non-manager ' || v_t || ' assigned a coordinator] ', '[coordinator_workspace_regression.sql:85 failure (message had a NULL part)]');
    exception when others then if sqlerrm <> 'not_authorised' then fails := fails || coalesce('[A1 unexpected: ' || sqlerrm || '] ', '[coordinator_workspace_regression.sql:86 failure (message had a NULL part)]'); end if; end;
    begin
      perform public.set_coordinator_designation(v_emp, true);
      fails := fails || coalesce('[A2 non-manager designated a coordinator] ', '[coordinator_workspace_regression.sql:89 failure (message had a NULL part)]');
    exception when others then null; end;
    begin
      perform * from public.coordinator_assignment_list(null, true);
      fails := fails || coalesce('[A3 non-manager listed assignments] ', '[coordinator_workspace_regression.sql:93 failure (message had a NULL part)]');
    exception when others then null; end;
    -- direct table insert refused too
    begin
      insert into public.coordinator_assignments (tenant_id, user_id, client_id) values (v_a, v_t::uuid, v_c1);
      fails := fails || coalesce('[A4 non-manager inserted an assignment directly] ', '[coordinator_workspace_regression.sql:98 failure (message had a NULL part)]');
    exception when others then null; end;
    perform set_config('role', 'postgres', true); reset role;
  end loop;

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  -- an employee who is not marked as a coordinator is not eligible
  begin
    perform public.assign_coordinator(v_c1, v_coord, null, null, null);
    fails := fails || coalesce('[A5 undesignated employee assigned] ', '[coordinator_workspace_regression.sql:108 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_an_eligible_coordinator' then fails := fails || coalesce('[A5 unexpected: ' || sqlerrm || '] ', '[coordinator_workspace_regression.sql:109 failure (message had a NULL part)]'); end if; end;
  -- a viewer can never be designated
  begin
    perform public.set_coordinator_designation(v_viewer, true);
    fails := fails || coalesce('[A6 viewer designated] ', '[coordinator_workspace_regression.sql:113 failure (message had a NULL part)]');
  exception when others then null; end;
  -- direct insert of an ineligible person refused by RLS
  begin
    insert into public.coordinator_assignments (tenant_id, user_id, client_id) values (v_a, v_coord, v_c1);
    fails := fails || coalesce('[D1 direct insert of ineligible coordinator] ', '[coordinator_workspace_regression.sql:118 failure (message had a NULL part)]');
  exception when others then null; end;

  perform public.set_coordinator_designation(v_coord, true);
  perform public.set_coordinator_designation(v_worker_coord, true);
  v_j := public.assign_coordinator(v_c1, v_coord, null, null, 'Primary coordinator');
  v_asg := (v_j->>'id')::uuid;
  if v_j->>'status' is distinct from 'current' then fails := fails || coalesce('[A7 new assignment not current: ' || v_j::text || '] ', '[coordinator_workspace_regression.sql:125 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'postgres', true); reset role;

  if not exists (select 1 from public.coordinator_assignments where id = v_asg and is_active and assigned_by = v_mgr and start_date = v_today) then
    fails := fails || coalesce('[A8 assignment row not active / attributed] ', '[coordinator_workspace_regression.sql:129 failure (message had a NULL part)]');
  end if;
  if not exists (select 1 from public.audit_logs where entity_id = v_asg and action = 'coordinator_assigned' and user_id = v_mgr and tenant_id = v_a) then
    fails := fails || coalesce('[A9 no audit entry for the assignment] ', '[coordinator_workspace_regression.sql:132 failure (message had a NULL part)]');
  end if;
  if not exists (select 1 from public.notifications where user_id = v_coord and tenant_id = v_a and title = 'Participant added to your caseload') then
    fails := fails || coalesce('[A10 coordinator not notified] ', '[coordinator_workspace_regression.sql:135 failure (message had a NULL part)]');
  end if;
  if not exists (select 1 from public.audit_logs where action = 'coordinator_designated' and tenant_id = v_a) then
    fails := fails || coalesce('[A11 designation not audited] ', '[coordinator_workspace_regression.sql:138 failure (message had a NULL part)]');
  end if;

  -- duplicate refused; bulk skips it and assigns the rest; a company admin may assign too
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  begin
    perform public.assign_coordinator(v_c1, v_coord, null, null, null);
    fails := fails || coalesce('[A12 duplicate assignment accepted] ', '[coordinator_workspace_regression.sql:146 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'coordinator_already_assigned' then fails := fails || coalesce('[A12 unexpected: ' || sqlerrm || '] ', '[coordinator_workspace_regression.sql:147 failure (message had a NULL part)]'); end if; end;
  v_j := public.assign_coordinator_bulk(array[v_c1, v_c3, v_cb], v_coord, null, null, null);
  if jsonb_array_length(v_j->'assigned') is distinct from 1 or jsonb_array_length(v_j->'skipped') is distinct from 2 then
    fails := fails || coalesce('[A13 bulk result wrong: ' || v_j::text || '] ', '[coordinator_workspace_regression.sql:150 failure (message had a NULL part)]');
  end if;
  begin
    perform public.assign_coordinator(v_c2, v_coord, v_today, v_today - 1, null);
    fails := fails || coalesce('[A14 end before start accepted] ', '[coordinator_workspace_regression.sql:154 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'end_before_start' then fails := fails || coalesce('[A14 unexpected: ' || sqlerrm || '] ', '[coordinator_workspace_regression.sql:155 failure (message had a NULL part)]'); end if; end;
  perform set_config('role', 'postgres', true); reset role;
  if not exists (select 1 from public.coordinator_assignments where client_id = v_c3 and user_id = v_coord and program_type = 'aged_care' and is_active) then
    fails := fails || coalesce('[A15 bulk did not assign the aged-care client under its programme] ', '[coordinator_workspace_regression.sql:158 failure (message had a NULL part)]');
  end if;

  -- ============================================================================================
  -- X: cross-tenant
  -- ============================================================================================
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr_b, 'role', 'authenticated')::text, true);
  begin
    perform public.assign_coordinator(v_c2, v_mgr_b, null, null, null);
    fails := fails || coalesce('[X1 manager B assigned to tenant A client] ', '[coordinator_workspace_regression.sql:168 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'client_not_found' then fails := fails || coalesce('[X1 unexpected: ' || sqlerrm || '] ', '[coordinator_workspace_regression.sql:169 failure (message had a NULL part)]'); end if; end;
  begin
    perform public.assign_coordinator(v_cb, v_mgr, null, null, null);
    fails := fails || coalesce('[X2 manager B assigned a tenant A manager] ', '[coordinator_workspace_regression.sql:172 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_an_eligible_coordinator' then fails := fails || coalesce('[X2 unexpected: ' || sqlerrm || '] ', '[coordinator_workspace_regression.sql:173 failure (message had a NULL part)]'); end if; end;
  begin
    perform public.end_coordinator_assignment(v_asg, 'hostile');
    fails := fails || coalesce('[X3 manager B ended a tenant A assignment] ', '[coordinator_workspace_regression.sql:176 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'assignment_not_found' then fails := fails || coalesce('[X3 unexpected: ' || sqlerrm || '] ', '[coordinator_workspace_regression.sql:177 failure (message had a NULL part)]'); end if; end;
  begin
    perform public.update_coordinator_assignment(v_asg, v_today, v_today + 1, null);
    fails := fails || coalesce('[X4 manager B edited a tenant A assignment] ', '[coordinator_workspace_regression.sql:180 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'assignment_not_found' then fails := fails || coalesce('[X4 unexpected: ' || sqlerrm || '] ', '[coordinator_workspace_regression.sql:181 failure (message had a NULL part)]'); end if; end;
  select count(*) into v_n from public.coordinator_assignment_list(null, true) where client_id in (v_c1, v_c2, v_c3);
  if v_n <> 0 then fails := fails || coalesce('[X5 manager B listed tenant A assignments] ', '[coordinator_workspace_regression.sql:183 failure (message had a NULL part)]'); end if;
  begin
    perform public.set_coordinator_designation(v_coord, false);
    fails := fails || coalesce('[X6 manager B changed a tenant A designation] ', '[coordinator_workspace_regression.sql:186 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'user_not_in_tenant' then fails := fails || coalesce('[X6 unexpected: ' || sqlerrm || '] ', '[coordinator_workspace_regression.sql:187 failure (message had a NULL part)]'); end if; end;
  -- direct insert across tenants refused
  begin
    insert into public.coordinator_assignments (tenant_id, user_id, client_id) values (v_b, v_mgr_b, v_c1);
    fails := fails || coalesce('[X7 cross-tenant direct insert] ', '[coordinator_workspace_regression.sql:191 failure (message had a NULL part)]');
  exception when others then null; end;
  perform set_config('role', 'postgres', true); reset role;

  -- ============================================================================================
  -- C: coordinator reads + writes
  -- ============================================================================================
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_coord, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.coordinator_caseload();
  if v_n <> 2 then fails := fails || coalesce('[C1 caseload should list exactly the 2 assigned clients, got ' || v_n || '] ', '[coordinator_workspace_regression.sql:201 failure (message had a NULL part)]'); end if;
  if exists (select 1 from public.coordinator_caseload() where client_id in (v_c2, v_cb)) then
    fails := fails || coalesce('[C2 caseload lists an unassigned client] ', '[coordinator_workspace_regression.sql:203 failure (message had a NULL part)]');
  end if;
  if not exists (select 1 from public.coordinator_caseload() where client_id = v_c1 and plan_id = v_plan1
                   and alerts @> '[{"code":"plan_ending"}]'::jsonb and alerts @> '[{"code":"no_goals"}]'::jsonb) then
    fails := fails || coalesce('[C3 caseload plan status / alerts wrong] ', '[coordinator_workspace_regression.sql:207 failure (message had a NULL part)]');
  end if;
  if not exists (select 1 from public.coordinator_caseload() where client_id = v_c3 and alerts @> '[{"code":"no_active_plan"}]'::jsonb) then
    fails := fails || coalesce('[C4 missing no_active_plan alert] ', '[coordinator_workspace_regression.sql:210 failure (message had a NULL part)]');
  end if;
  v_j := public.coordinator_client_overview(v_c1);
  if v_j->'client'->>'name' is distinct from 'CW Participant One' or jsonb_array_length(v_j->'allergies') is distinct from 1 then
    fails := fails || coalesce('[C5 overview wrong: ' || v_j::text || '] ', '[coordinator_workspace_regression.sql:214 failure (message had a NULL part)]');
  end if;
  select count(*) into v_n from public.coordinator_client_timeline(v_c1, 50) where kind = 'note';
  if v_n <> 1 then fails := fails || coalesce('[C6 timeline missing the progress note] ', '[coordinator_workspace_regression.sql:217 failure (message had a NULL part)]'); end if;
  begin
    perform public.coordinator_client_overview(v_c2);
    fails := fails || coalesce('[C7 overview of an unassigned client] ', '[coordinator_workspace_regression.sql:220 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_your_participant' then fails := fails || coalesce('[C7 unexpected: ' || sqlerrm || '] ', '[coordinator_workspace_regression.sql:221 failure (message had a NULL part)]'); end if; end;
  begin
    perform * from public.coordinator_client_timeline(v_cb, 10);
    fails := fails || coalesce('[C8 timeline of another tenant client] ', '[coordinator_workspace_regression.sql:224 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_your_participant' then fails := fails || coalesce('[C8 unexpected: ' || sqlerrm || '] ', '[coordinator_workspace_regression.sql:225 failure (message had a NULL part)]'); end if; end;
  -- amend (release #40 path) works for the assigned client, not for another; no delete
  update public.care_plans set notes = 'Coordinator amended' where id = v_plan1;
  get diagnostics v_n = row_count;
  if v_n <> 1 then fails := fails || coalesce('[C9 assigned coordinator could not amend the plan] ', '[coordinator_workspace_regression.sql:229 failure (message had a NULL part)]'); end if;
  update public.care_plans set notes = 'Not mine' where id = v_plan2;
  get diagnostics v_n = row_count;
  if v_n <> 0 then fails := fails || coalesce('[C10 coordinator amended an unassigned client plan] ', '[coordinator_workspace_regression.sql:232 failure (message had a NULL part)]'); end if;
  delete from public.care_plans where id = v_plan1;
  get diagnostics v_n = row_count;
  if v_n <> 0 then fails := fails || coalesce('[C11 coordinator deleted a care plan] ', '[coordinator_workspace_regression.sql:235 failure (message had a NULL part)]'); end if;
  -- the employee-coordinator (no employees row) reads what the workspace's reused components read
  select count(*) into v_n from public.clients where id = v_c1;
  if v_n <> 1 then fails := fails || coalesce('[C16 coordinator cannot read the client row] ', '[coordinator_workspace_regression.sql:238 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.care_plan_goals where care_plan_id = v_plan1;
  if v_n <> 1 then fails := fails || coalesce('[C17 coordinator cannot read the plan goals] ', '[coordinator_workspace_regression.sql:240 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.care_plan_supports where care_plan_id = v_plan1;
  if v_n <> 1 then fails := fails || coalesce('[C18 coordinator cannot read the plan supports] ', '[coordinator_workspace_regression.sql:242 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.medications where client_id = v_c1;
  if v_n <> 1 then fails := fails || coalesce('[C19 coordinator cannot read the medication chart] ', '[coordinator_workspace_regression.sql:244 failure (message had a NULL part)]'); end if;
  -- amend paths: goals, supports, medication chart; a manual plan goes live without approval
  update public.care_plan_goals set status = 'active', progress_notes = 'Restarted' where id = v_goal;
  get diagnostics v_n = row_count;
  if v_n <> 1 then fails := fails || coalesce('[C20 coordinator could not amend a goal] ', '[coordinator_workspace_regression.sql:248 failure (message had a NULL part)]'); end if;
  insert into public.care_plan_goals (tenant_id, care_plan_id, goal_text, status) values (v_a, v_plan1, 'Cook weekly', 'active');
  update public.care_plan_supports set allocated_amount = 1200 where id = v_sup;
  get diagnostics v_n = row_count;
  if v_n <> 1 then fails := fails || coalesce('[C21 coordinator could not amend a support line] ', '[coordinator_workspace_regression.sql:252 failure (message had a NULL part)]'); end if;
  insert into public.care_plan_supports (tenant_id, care_plan_id, support_category, allocated_amount) values (v_a, v_plan1, 'capacity_building', 300);
  update public.medications set dosage = '1g' where id = v_med;
  get diagnostics v_n = row_count;
  if v_n <> 1 then fails := fails || coalesce('[C22 coordinator could not amend the medication chart] ', '[coordinator_workspace_regression.sql:256 failure (message had a NULL part)]'); end if;
  insert into public.medications (tenant_id, client_id, medication_name, dosage) values (v_a, v_c1, 'Vitamin D', '1000IU');
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, plan_start_date, plan_end_date, created_by)
  values (v_a, v_c1, 'ndis', 'ndis', 'active', v_today + 21, v_today + 386, v_coord) returning id into v_newplan;
  if (select review_status from public.care_plans where id = v_newplan) is distinct from 'active' then
    fails := fails || coalesce('[C23 coordinator manual plan did not go live] ', '[coordinator_workspace_regression.sql:261 failure (message had a NULL part)]');
  end if;
  -- ...but never delete: goals, supports, medications (and care plans, C11)
  delete from public.care_plan_goals where id = v_goal;
  get diagnostics v_n = row_count;
  if v_n <> 0 then fails := fails || coalesce('[C24 coordinator deleted a goal] ', '[coordinator_workspace_regression.sql:266 failure (message had a NULL part)]'); end if;
  delete from public.care_plan_supports where id = v_sup;
  get diagnostics v_n = row_count;
  if v_n <> 0 then fails := fails || coalesce('[C25 coordinator deleted a support line] ', '[coordinator_workspace_regression.sql:269 failure (message had a NULL part)]'); end if;
  delete from public.medications where id = v_med;
  get diagnostics v_n = row_count;
  if v_n <> 0 then fails := fails || coalesce('[C26 coordinator deleted a medication] ', '[coordinator_workspace_regression.sql:272 failure (message had a NULL part)]'); end if;
  -- funding stays manager-only
  begin
    insert into public.funding_buckets (tenant_id, client_id, category_name, allocated_amount, segment) values (v_a, v_c1, 'Core', 10, 'ndis');
    fails := fails || coalesce('[C27 coordinator created a funding bucket] ', '[coordinator_workspace_regression.sql:276 failure (message had a NULL part)]');
  exception when others then if sqlstate <> '42501' then fails := fails || coalesce('[C27 unexpected: ' || sqlerrm || '] ', '[coordinator_workspace_regression.sql:277 failure (message had a NULL part)]'); end if; end;
  if (public.my_coordination_access()->>'active_assignments')::int is distinct from 2 then fails := fails || coalesce('[C12 my_coordination_access count wrong] ', '[coordinator_workspace_regression.sql:278 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'postgres', true); reset role;

  -- an employee with NO assignment: empty caseload, refused per-client
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_emp, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.coordinator_caseload();
  if v_n <> 0 then fails := fails || coalesce('[C13 unassigned employee has a caseload] ', '[coordinator_workspace_regression.sql:285 failure (message had a NULL part)]'); end if;
  begin
    perform public.coordinator_client_overview(v_c1);
    fails := fails || coalesce('[C14 unassigned employee opened a coordination record] ', '[coordinator_workspace_regression.sql:288 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_your_participant' then fails := fails || coalesce('[C14 unexpected: ' || sqlerrm || '] ', '[coordinator_workspace_regression.sql:289 failure (message had a NULL part)]'); end if; end;
  perform set_config('role', 'postgres', true); reset role;

  -- a coordinator who is also a support worker (worker-scoped RLS) reads allergies of an assigned client
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  perform public.assign_coordinator(v_c1, v_worker_coord, null, null, null);
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_worker_coord, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.client_allergies where client_id = v_c1;
  if v_n <> 1 then fails := fails || coalesce('[C15 worker-coordinator cannot read the client allergies] ', '[coordinator_workspace_regression.sql:299 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'postgres', true); reset role;

  -- ============================================================================================
  -- W: window + unassign + history
  -- ============================================================================================
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_j := public.assign_coordinator(v_c2, v_coord, v_today + 10, null, null);
  v_asg2 := (v_j->>'id')::uuid;
  if v_j->>'status' is distinct from 'upcoming' then fails := fails || coalesce('[W1 future assignment not upcoming] ', '[coordinator_workspace_regression.sql:309 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_coord, 'role', 'authenticated')::text, true);
  update public.care_plans set notes = 'Too early' where id = v_plan2;
  get diagnostics v_n = row_count;
  if v_n <> 0 then fails := fails || coalesce('[W2 upcoming assignment already grants plan writes] ', '[coordinator_workspace_regression.sql:314 failure (message had a NULL part)]'); end if;
  if not exists (select 1 from public.coordinator_caseload() where client_id = v_c2 and assignment_status = 'upcoming') then
    fails := fails || coalesce('[W3 upcoming client not flagged in caseload] ', '[coordinator_workspace_regression.sql:316 failure (message had a NULL part)]');
  end if;
  begin
    perform public.coordinator_client_overview(v_c2);
    fails := fails || coalesce('[W4 upcoming assignment opened the record] ', '[coordinator_workspace_regression.sql:320 failure (message had a NULL part)]');
  exception when others then null; end;
  -- bring the start forward: access opens
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_j := public.update_coordinator_assignment(v_asg2, v_today, v_today + 90, 'Started early');
  if v_j->>'status' is distinct from 'current' then fails := fails || coalesce('[W5 edited assignment not current] ', '[coordinator_workspace_regression.sql:326 failure (message had a NULL part)]'); end if;
  -- revoking the designation while assignments are open is refused
  begin
    perform public.set_coordinator_designation(v_coord, false);
    fails := fails || coalesce('[D2 designation revoked with open assignments] ', '[coordinator_workspace_regression.sql:330 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'coordinator_has_open_assignments' then fails := fails || coalesce('[D2 unexpected: ' || sqlerrm || '] ', '[coordinator_workspace_regression.sql:331 failure (message had a NULL part)]'); end if; end;
  -- unassign
  v_j := public.end_coordinator_assignment(v_asg, 'Moved to another team');
  if v_j->>'status' is distinct from 'ended' then fails := fails || coalesce('[W6 ended assignment status ' || v_j::text || '] ', '[coordinator_workspace_regression.sql:334 failure (message had a NULL part)]'); end if;
  begin
    perform public.end_coordinator_assignment(v_asg, null);
    fails := fails || coalesce('[W7 ended twice] ', '[coordinator_workspace_regression.sql:337 failure (message had a NULL part)]');
  exception when others then null; end;
  perform set_config('role', 'postgres', true); reset role;
  if not exists (select 1 from public.coordinator_assignments where id = v_asg and not is_active and ended_by = v_mgr
                   and end_reason = 'Moved to another team' and end_date = v_today) then
    fails := fails || coalesce('[W8 ended row not recorded] ', '[coordinator_workspace_regression.sql:342 failure (message had a NULL part)]');
  end if;
  if not exists (select 1 from public.audit_logs where entity_id = v_asg and action = 'coordinator_unassigned') then
    fails := fails || coalesce('[W9 unassign not audited] ', '[coordinator_workspace_regression.sql:345 failure (message had a NULL part)]');
  end if;
  if not exists (select 1 from public.notifications where user_id = v_coord and title = 'Participant removed from your caseload') then
    fails := fails || coalesce('[W10 unassign not notified] ', '[coordinator_workspace_regression.sql:348 failure (message had a NULL part)]');
  end if;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_coord, 'role', 'authenticated')::text, true);
  update public.care_plans set notes = 'After unassign' where id = v_plan1;
  get diagnostics v_n = row_count;
  if v_n <> 0 then fails := fails || coalesce('[W11 unassigned coordinator still amends the plan] ', '[coordinator_workspace_regression.sql:354 failure (message had a NULL part)]'); end if;
  begin
    perform public.coordinator_client_overview(v_c1);
    fails := fails || coalesce('[W12 unassigned coordinator opened the record] ', '[coordinator_workspace_regression.sql:357 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_your_participant' then fails := fails || coalesce('[W12 unexpected: ' || sqlerrm || '] ', '[coordinator_workspace_regression.sql:358 failure (message had a NULL part)]'); end if; end;
  perform set_config('role', 'postgres', true); reset role;
  -- re-assign: a new row, the old one kept as history
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_asg3 := (public.assign_coordinator(v_c1, v_coord, null, null, null)->>'id')::uuid;
  select count(*) into v_n from public.coordinator_assignment_list(v_c1, true) where user_id = v_coord;
  if v_n <> 2 or coalesce(v_asg3 = v_asg, true) then fails := fails || coalesce('[W13 re-assign did not keep history (' || v_n || ')] ', '[coordinator_workspace_regression.sql:365 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.coordinator_assignment_list(v_c1, false) where user_id = v_coord;
  if v_n <> 1 then fails := fails || coalesce('[W14 open list should hide ended rows] ', '[coordinator_workspace_regression.sql:367 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'postgres', true); reset role;

  -- legacy writer: is_active = false directly → ended
  update public.coordinator_assignments set is_active = false where id = v_asg3;
  if not exists (select 1 from public.coordinator_assignments where id = v_asg3 and ended_at is not null and not is_active) then
    fails := fails || coalesce('[W15 legacy deactivate not recorded as ended] ', '[coordinator_workspace_regression.sql:373 failure (message had a NULL part)]');
  end if;
  -- a naturally expired window closes on sync without being marked as an explicit unassign
  update public.coordinator_assignments set start_date = v_today - 20, end_date = v_today - 1 where id = v_asg2;
  perform public.sync_coordinator_assignment_windows();
  if not exists (select 1 from public.coordinator_assignments where id = v_asg2 and not is_active and ended_at is null) then
    fails := fails || coalesce('[W16 expired window still active / wrongly ended] ', '[coordinator_workspace_regression.sql:379 failure (message had a NULL part)]');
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
    fails := fails || coalesce('[M1 mobile caseload differs from web caseload: ' || v_j::text || '] ', '[coordinator_workspace_regression.sql:394 failure (message had a NULL part)]');
  end if;
  if v_j <> jsonb_build_array(v_c2::text) then fails := fails || coalesce('[M2 mobile caseload should be exactly the current client] ', '[coordinator_workspace_regression.sql:396 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'postgres', true); reset role;

  -- a manager still deletes goals and support lines (staff path intact)
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  delete from public.care_plan_supports where id = v_sup;
  get diagnostics v_n = row_count;
  if v_n <> 1 then fails := fails || coalesce('[C28 manager could not delete a support line] ', '[coordinator_workspace_regression.sql:404 failure (message had a NULL part)]'); end if;
  delete from public.care_plan_goals where id = v_goal;
  get diagnostics v_n = row_count;
  if v_n <> 1 then fails := fails || coalesce('[C29 manager could not delete a goal] ', '[coordinator_workspace_regression.sql:407 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'postgres', true); reset role;

  -- ============================================================================================
  -- E: eligibility is enforced for the life of the assignment, not only when assigning
  -- ============================================================================================
  -- E1 eligibility is not an oracle into another tenant
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr_b, 'role', 'authenticated')::text, true);
  if public._coordinator_eligible(v_a, v_mgr) then fails := fails || coalesce('[E1 eligibility readable across tenants] ', '[coordinator_workspace_regression.sql:416 failure (message had a NULL part)]'); end if;
  -- E2 designations: an employee sees only their own mark; managers see the tenant's
  perform set_config('request.jwt.claims', json_build_object('sub', v_emp, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.coordinator_designations;
  if v_n <> 0 then fails := fails || coalesce('[E2 undesignated employee reads other people''s coordinator marks (' || v_n || ')] ', '[coordinator_workspace_regression.sql:420 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_coord, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.coordinator_designations;
  if v_n <> 1 then fails := fails || coalesce('[E2b coordinator should read only their own mark (' || v_n || ')] ', '[coordinator_workspace_regression.sql:423 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.coordinator_designations where tenant_id = v_a;
  if v_n <> 2 then fails := fails || coalesce('[E2c manager should read the tenant''s marks (' || v_n || ')] ', '[coordinator_workspace_regression.sql:426 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'postgres', true); reset role;

  -- E7 an employee-coordinator given a viewer role instead loses the assignment (and the write) at commit
  if not exists (select 1 from public.coordinator_assignments where user_id = v_worker_coord and client_id = v_c1 and is_active) then
    fails := fails || coalesce('[E7 setup: worker-coordinator assignment not active] ', '[coordinator_workspace_regression.sql:431 failure (message had a NULL part)]');
  end if;
  delete from public.user_roles where user_id = v_worker_coord and role = 'employee';
  insert into public.user_roles (user_id, role) values (v_worker_coord, 'viewer');
  set constraints all immediate;
  set constraints all deferred;
  if exists (select 1 from public.coordinator_assignments where user_id = v_worker_coord and ended_at is null) then
    fails := fails || coalesce('[E7 demoted coordinator keeps an open assignment] ', '[coordinator_workspace_regression.sql:438 failure (message had a NULL part)]');
  end if;
  if not exists (select 1 from public.audit_logs where action = 'coordinator_unassigned' and tenant_id = v_a
                   and new_data->>'end_reason' = 'No longer eligible to coordinate') then
    fails := fails || coalesce('[E8 automatic unassign not audited] ', '[coordinator_workspace_regression.sql:442 failure (message had a NULL part)]');
  end if;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_worker_coord, 'role', 'authenticated')::text, true);
  update public.care_plans set notes = 'Demoted' where id = v_plan1;
  get diagnostics v_n = row_count;
  if v_n <> 0 then fails := fails || coalesce('[E9 demoted coordinator still amends the plan] ', '[coordinator_workspace_regression.sql:448 failure (message had a NULL part)]'); end if;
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
    fails := fails || coalesce('[E10 role swap ended an eligible coordinator''s assignment] ', '[coordinator_workspace_regression.sql:461 failure (message had a NULL part)]');
  end if;
  -- E11 demoted to a plain employee without the coordinator mark → ended
  delete from public.user_roles where user_id = v_mgr and role = 'company_admin';
  insert into public.user_roles (user_id, role) values (v_mgr, 'employee');
  set constraints all immediate;
  set constraints all deferred;
  if not exists (select 1 from public.coordinator_assignments where id = v_asg and not is_active and ended_at is not null) then
    fails := fails || coalesce('[E11 unmarked employee (ex-manager) keeps the assignment] ', '[coordinator_workspace_regression.sql:469 failure (message had a NULL part)]');
  end if;
  -- E12 moved to another tenant → ended
  if not exists (select 1 from public.coordinator_assignments where user_id = v_admin and client_id = v_c2 and ended_at is null) then
    fails := fails || coalesce('[E12 setup: admin assignment missing] ', '[coordinator_workspace_regression.sql:473 failure (message had a NULL part)]');
  end if;
  update public.profiles set tenant_id = v_b where id = v_admin;
  set constraints all immediate;
  set constraints all deferred;
  if exists (select 1 from public.coordinator_assignments where user_id = v_admin and tenant_id = v_a and ended_at is null) then
    fails := fails || coalesce('[E12 coordinator moved out of the tenant keeps open assignments] ', '[coordinator_workspace_regression.sql:479 failure (message had a NULL part)]');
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
  if v_t is not null then fails := fails || coalesce('[V1 search_path not pinned: ' || v_t || '] ', '[coordinator_workspace_regression.sql:496 failure (message had a NULL part)]'); end if;
  select string_agg(p.proname, ', ') into v_t
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.provolatile <> 'v'
     and p.proname in ('assign_coordinator', 'assign_coordinator_bulk', 'update_coordinator_assignment', 'end_coordinator_assignment',
                       'set_coordinator_designation', 'sync_coordinator_assignment_windows', '_assign_coordinator_one', '_coordination_audit',
                       '_end_ineligible_coordinator_assignments');
  if v_t is not null then fails := fails || coalesce('[V2 writer not VOLATILE: ' || v_t || '] ', '[coordinator_workspace_regression.sql:503 failure (message had a NULL part)]'); end if;
  if not exists (select 1 from pg_trigger where tgrelid = 'public.coordinator_designations'::regclass and tgname = 'trg_auditor_read_only') then
    fails := fails || coalesce('[V3 coordinator_designations missing auditor write block] ', '[coordinator_workspace_regression.sql:505 failure (message had a NULL part)]');
  end if;
  if has_function_privilege('anon', 'public.assign_coordinator(uuid, uuid, date, date, text)', 'execute') then
    fails := fails || coalesce('[V4 anon can execute assign_coordinator] ', '[coordinator_workspace_regression.sql:508 failure (message had a NULL part)]');
  end if;

  if fails is distinct from '' then
    raise exception 'COORDINATOR WORKSPACE REGRESSION FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'coordinator workspace regression: all checks passed';
end $$;

rollback;

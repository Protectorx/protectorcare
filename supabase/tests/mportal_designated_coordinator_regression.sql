-- E2E #18 (20261019120100): a designated (employee) coordinator uses the coordinator phone portal
-- (/m/c) for their assigned participants — and only for them. Runs in CI against a database built
-- from migrations; everything is rolled back.
--
-- Pins:
--   D1 a designated employee with an active assignment is recognised as a coordinator
--   D2 an employee WITHOUT a designation (even holding an assignment row) is not
--   D3 caseload / case record cover the assigned participant only (other participant, other tenant refused)
--   D4 they decide their own participant's extra-service request (approve creates the visit; decline needs a note)
--   D5 another participant's request in the same organisation is refused
--   D6 leave and worker document expiries (HR, staff-only) are not shown to them; staff still see both
--   D7 onboarding / importing participants from the phone stays staff-only
--   D8 revoking the designation ends their portal access
--   D9 the manager coordinator keeps the portal exactly as before

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_t2 uuid; v_c1 uuid; v_c2 uuid; v_c3 uuid; v_w uuid; v_sh uuid;
  v_mgr uuid := gen_random_uuid(); v_emp uuid := gen_random_uuid(); v_plain uuid := gen_random_uuid();
  v_pu uuid := gen_random_uuid();
  v_req1 uuid; v_req1b uuid; v_req2 uuid; v_today date;
  v_j jsonb; v_r jsonb; v_n int; v_s text;
  fails text := '';
begin
  insert into public.tenants (name, slug, plan) values ('DC Harbour', 'dc-' || substr(md5(random()::text), 1, 8), 'business') returning id into v_t;
  insert into public.tenants (name, slug, plan) values ('DC Other', 'dc2-' || substr(md5(random()::text), 1, 8), 'business') returning id into v_t2;
  v_today := (now() at time zone public.tenant_tz(v_t))::date;

  insert into auth.users (id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, aud, role)
  select u, 'dc-' || substr(md5(random()::text), 1, 10) || '@example.test', crypt('x', gen_salt('bf')), now(),
         '{}'::jsonb, '{}'::jsonb, 'authenticated', 'authenticated'
    from unnest(array[v_mgr, v_emp, v_plain, v_pu]) u;
  insert into public.profiles (id, tenant_id, full_name)
  values (v_mgr, v_t, 'Mia Manager'), (v_emp, v_t, 'Casey Coordinator'), (v_plain, v_t, 'Pat Plainworker')
  on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role)
  values (v_mgr, 'manager'), (v_emp, 'employee'), (v_plain, 'employee') on conflict do nothing;

  insert into public.clients (tenant_id, name, segment, status) values (v_t, 'Dana Assigned', 'ndis', 'active') returning id into v_c1;
  insert into public.clients (tenant_id, name, segment, status) values (v_t, 'Eli Unassigned', 'ndis', 'active') returning id into v_c2;
  insert into public.clients (tenant_id, name, segment, status) values (v_t2, 'Fay Elsewhere', 'ndis', 'active') returning id into v_c3;

  -- The manager designates Casey and assigns Dana to Casey and to themselves (as the Coordination
  -- screen does). Pat holds an assignment row written around the policy, but no designation.
  insert into public.coordinator_designations (tenant_id, user_id, designated_by) values (v_t, v_emp, v_mgr);
  insert into public.coordinator_assignments (tenant_id, user_id, client_id, is_active)
  values (v_t, v_emp, v_c1, true), (v_t, v_mgr, v_c1, true), (v_t, v_plain, v_c1, true);

  -- A worker who visits Dana, with pending leave and an expiring compliance document.
  insert into public.employees (tenant_id, full_name, is_active, hire_date, schads_employment_type, onboarding_status)
  values (v_t, 'Wes Worker', true, current_date - 200, 'part_time', 'approved') returning id into v_w;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, service_type)
  values (v_t, v_c1, v_w, v_today + 2, '09:00', '11:00', 'scheduled', 'Community access') returning id into v_sh;
  insert into public.leave_requests (tenant_id, employee_id, type, status, start_date, end_date, reason)
  values (v_t, v_w, 'annual', 'pending', v_today + 20, v_today + 22, 'DC regression leave');
  insert into public.document_compliance (tenant_id, employee_id, document_type, document_name, expiry_date)
  values (v_t, v_w, 'first_aid', 'DC First Aid', v_today + 10);

  -- Extra-service requests: two for Dana (assigned), one for Eli (not assigned).
  insert into public.portal_requests (tenant_id, client_id, requested_by, requester_role, request_type, payload)
  values (v_t, v_c1, v_pu, 'client', 'service', jsonb_build_object('service', 'Community access', 'date', v_today + 6, 'start', '10:00', 'end', '12:00'))
  returning id into v_req1;
  insert into public.portal_requests (tenant_id, client_id, requested_by, requester_role, request_type, payload)
  values (v_t, v_c1, v_pu, 'client', 'service', jsonb_build_object('service', 'Community access', 'date', v_today + 8, 'start', '13:00', 'end', '14:00'))
  returning id into v_req1b;
  insert into public.portal_requests (tenant_id, client_id, requested_by, requester_role, request_type, payload)
  values (v_t, v_c2, v_pu, 'client', 'service', jsonb_build_object('service', 'Community access', 'date', v_today + 6, 'start', '10:00', 'end', '12:00'))
  returning id into v_req2;

  -- ---- D1 the designated coordinator is recognised ----------------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_emp, 'role', 'authenticated')::text, true);
  v_j := public.mportal_context();
  if v_j->>'role' is distinct from 'coordinator' or v_j->>'name' is distinct from 'Casey Coordinator' then
    fails := fails || '[D1 context ' || v_j::text || '] ';
  end if;

  -- ---- D3 caseload and case record: the assigned participant only --------------------------------
  begin
    v_j := public.mportal_coord_caseload();
    if jsonb_array_length(v_j) <> 1 or v_j->0->>'id' <> v_c1::text then fails := fails || '[D3 caseload ' || v_j::text || '] '; end if;
    v_j := public.mportal_coord_case(v_c1);
    if v_j->>'name' is distinct from 'Dana Assigned' then fails := fails || '[D3 case ' || v_j::text || '] '; end if;
    v_j := public.mportal_coord_home();
    if (v_j->'stats'->>'participants')::int <> 1 or jsonb_array_length(v_j->'requests') <> 2 then
      fails := fails || '[D3 home ' || (v_j->'stats')::text || ' requests=' || jsonb_array_length(v_j->'requests') || '] ';
    end if;
  exception when others then fails := fails || '[D3 ' || sqlerrm || '] ';
  end;
  begin perform public.mportal_coord_case(v_c2); fails := fails || '[D3 unassigned participant readable] ';
  exception when others then if sqlerrm <> 'not_in_caseload' then fails := fails || '[D3b ' || sqlerrm || '] '; end if; end;
  begin perform public.mportal_coord_case(v_c3); fails := fails || '[D3 other tenant participant readable] ';
  exception when others then if sqlerrm <> 'not_in_caseload' then fails := fails || '[D3c ' || sqlerrm || '] '; end if; end;
  begin perform public.mportal_coord_add_note(v_c2, 'should not land'); fails := fails || '[D3 note on unassigned participant] ';
  exception when others then if sqlerrm <> 'not_in_caseload' then fails := fails || '[D3d ' || sqlerrm || '] '; end if; end;

  -- ---- D4 deciding their participant's requests ---------------------------------------------------
  begin
    v_r := public.mportal_coord_decide_request(v_req1, true, null);
    if v_r->>'stage' not in ('approved', 'matched') or v_r->>'shift_id' is null then fails := fails || '[D4 approve ' || v_r::text || '] '; end if;
    select count(*) into v_n from public.client_shifts s where s.id = (v_r->>'shift_id')::uuid and s.client_id = v_c1 and s.created_by = v_emp::text;
    if v_n <> 1 then fails := fails || '[D4 no visit created for the approved request] '; end if;
    select status into v_s from public.portal_requests where id = v_req1;
    if v_s <> 'approved' then fails := fails || '[D4 request status ' || v_s || '] '; end if;
  exception when others then fails := fails || '[D4 approve failed: ' || sqlerrm || '] ';
  end;
  begin perform public.mportal_coord_decide_request(v_req1b, false, ''); fails := fails || '[D4 decline without a note] ';
  exception when others then if sqlerrm <> 'note_required' then fails := fails || '[D4b ' || sqlerrm || '] '; end if; end;
  begin
    v_r := public.mportal_coord_decide_request(v_req1b, false, 'Fully booked that afternoon');
    if v_r->>'stage' is distinct from 'rejected' then fails := fails || '[D4 decline ' || v_r::text || '] '; end if;
  exception when others then fails := fails || '[D4 decline failed: ' || sqlerrm || '] ';
  end;

  -- ---- D5 another participant's request is refused ------------------------------------------------
  begin perform public.mportal_coord_decide_request(v_req2, true, null); fails := fails || '[D5 decided an unassigned participant''s request] ';
  exception when others then if sqlerrm <> 'request_not_found' then fails := fails || '[D5 ' || sqlerrm || '] '; end if; end;
  select status into v_s from public.portal_requests where id = v_req2;
  if v_s <> 'pending' then fails := fails || '[D5 unassigned request changed to ' || v_s || '] '; end if;

  -- ---- D6 HR items: not for the designated coordinator --------------------------------------------
  begin
    v_j := public.mportal_coord_approvals();
    if jsonb_array_length(v_j->'leave') <> 0 then fails := fails || '[D6 leave shown to a designated coordinator] '; end if;
    v_j := public.mportal_coord_home();
    if exists (select 1 from jsonb_array_elements(v_j->'attention') x where x->>'kind' in ('leave', 'document')) then
      fails := fails || '[D6 HR attention items shown: ' || (v_j->'attention')::text || '] ';
    end if;
  exception when others then fails := fails || '[D6 ' || sqlerrm || '] ';
  end;

  -- ---- D7 onboarding / import stays with staff ----------------------------------------------------
  begin perform public.mportal_coord_onboard('New Person', 'NDIS'); fails := fails || '[D7 designated coordinator onboarded a participant] ';
  exception when others then if sqlerrm <> 'onboarding_staff_only' then fails := fails || '[D7 ' || sqlerrm || '] '; end if; end;
  begin perform public.mportal_coord_import('[{"name":"Imported Person","funding":"NDIS"}]'::jsonb); fails := fails || '[D7 designated coordinator imported participants] ';
  exception when others then if sqlerrm <> 'onboarding_staff_only' then fails := fails || '[D7i ' || sqlerrm || '] '; end if; end;
  select count(*) into v_n from public.clients where tenant_id = v_t and name in ('New Person', 'Imported Person');
  if v_n <> 0 then fails := fails || '[D7 clients were created] '; end if;

  -- ---- D2 no designation → not a coordinator ------------------------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_plain, 'role', 'authenticated')::text, true);
  v_j := public.mportal_context();
  if v_j->>'role' is not null then fails := fails || '[D2 undesignated employee got role ' || (v_j->>'role') || '] '; end if;
  begin perform public.mportal_coord_home(); fails := fails || '[D2 undesignated employee reached coordinator home] ';
  exception when others then if sqlerrm <> 'not_a_coordinator' then fails := fails || '[D2 ' || sqlerrm || '] '; end if; end;

  -- ---- D9 the manager coordinator: unchanged, and still sees the HR items -------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  begin
    v_j := public.mportal_context();
    if v_j->>'role' is distinct from 'coordinator' then fails := fails || '[D9 manager context ' || v_j::text || '] '; end if;
    v_j := public.mportal_coord_approvals();
    if jsonb_array_length(v_j->'leave') <> 1 then fails := fails || '[D9 manager leave ' || (v_j->'leave')::text || '] '; end if;
    v_j := public.mportal_coord_home();
    if not exists (select 1 from jsonb_array_elements(v_j->'attention') x where x->>'kind' = 'leave')
       or not exists (select 1 from jsonb_array_elements(v_j->'attention') x where x->>'kind' = 'document') then
      fails := fails || '[D9 manager attention ' || (v_j->'attention')::text || '] ';
    end if;
  exception when others then fails := fails || '[D9 ' || sqlerrm || '] ';
  end;

  -- ---- D8 revoking the designation ends portal access ---------------------------------------------
  perform set_config('request.jwt.claims', '', true);
  update public.coordinator_designations set revoked_at = now(), revoked_by = v_mgr where tenant_id = v_t and user_id = v_emp;
  perform set_config('request.jwt.claims', json_build_object('sub', v_emp, 'role', 'authenticated')::text, true);
  v_j := public.mportal_context();
  if v_j->>'role' is not null then fails := fails || '[D8 revoked coordinator still has role ' || (v_j->>'role') || '] '; end if;
  begin perform public.mportal_coord_caseload(); fails := fails || '[D8 revoked coordinator read the caseload] ';
  exception when others then if sqlerrm <> 'not_a_coordinator' then fails := fails || '[D8 ' || sqlerrm || '] '; end if; end;
  perform set_config('request.jwt.claims', '', true);

  if fails <> '' then raise exception 'designated coordinator portal regression FAILED: %', fails; end if;
  raise notice 'designated coordinator portal regression: PASS (D1-D9)';
end $$;

rollback;

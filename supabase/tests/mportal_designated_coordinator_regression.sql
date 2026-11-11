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
    fails := fails || coalesce('[D1 context ' || v_j::text || '] ', '[mportal_designated_coordinator_regression.sql:77 failure (message had a NULL part)]');
  end if;

  -- ---- D3 caseload and case record: the assigned participant only --------------------------------
  begin
    v_j := public.mportal_coord_caseload();
    if jsonb_array_length(v_j) is distinct from 1 or v_j->0->>'id' is distinct from v_c1::text then fails := fails || coalesce('[D3 caseload ' || v_j::text || '] ', '[mportal_designated_coordinator_regression.sql:83 failure (message had a NULL part)]'); end if;
    v_j := public.mportal_coord_case(v_c1);
    if v_j->>'name' is distinct from 'Dana Assigned' then fails := fails || coalesce('[D3 case ' || v_j::text || '] ', '[mportal_designated_coordinator_regression.sql:85 failure (message had a NULL part)]'); end if;
    v_j := public.mportal_coord_home();
    if (v_j->'stats'->>'participants')::int is distinct from 1 or jsonb_array_length(v_j->'requests') is distinct from 2 then
      fails := fails || coalesce('[D3 home ' || (v_j->'stats')::text || ' requests=' || jsonb_array_length(v_j->'requests') || '] ', '[mportal_designated_coordinator_regression.sql:88 failure (message had a NULL part)]');
    end if;
  exception when others then fails := fails || coalesce('[D3 ' || sqlerrm || '] ', '[mportal_designated_coordinator_regression.sql:90 failure (message had a NULL part)]');
  end;
  begin perform public.mportal_coord_case(v_c2); fails := fails || coalesce('[D3 unassigned participant readable] ', '[mportal_designated_coordinator_regression.sql:92 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_in_caseload' then fails := fails || coalesce('[D3b ' || sqlerrm || '] ', '[mportal_designated_coordinator_regression.sql:93 failure (message had a NULL part)]'); end if; end;
  begin perform public.mportal_coord_case(v_c3); fails := fails || coalesce('[D3 other tenant participant readable] ', '[mportal_designated_coordinator_regression.sql:94 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_in_caseload' then fails := fails || coalesce('[D3c ' || sqlerrm || '] ', '[mportal_designated_coordinator_regression.sql:95 failure (message had a NULL part)]'); end if; end;
  begin perform public.mportal_coord_add_note(v_c2, 'should not land'); fails := fails || coalesce('[D3 note on unassigned participant] ', '[mportal_designated_coordinator_regression.sql:96 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_in_caseload' then fails := fails || coalesce('[D3d ' || sqlerrm || '] ', '[mportal_designated_coordinator_regression.sql:97 failure (message had a NULL part)]'); end if; end;

  -- ---- D4 deciding their participant's requests ---------------------------------------------------
  begin
    v_r := public.mportal_coord_decide_request(v_req1, true, null);
    if coalesce(v_r->>'stage' not in ('approved', 'matched'), true) or v_r->>'shift_id' is null then fails := fails || coalesce('[D4 approve ' || v_r::text || '] ', '[mportal_designated_coordinator_regression.sql:102 failure (message had a NULL part)]'); end if;
    select count(*) into v_n from public.client_shifts s where s.id = (v_r->>'shift_id')::uuid and s.client_id = v_c1 and s.created_by = v_emp::text;
    if v_n <> 1 then fails := fails || coalesce('[D4 no visit created for the approved request] ', '[mportal_designated_coordinator_regression.sql:104 failure (message had a NULL part)]'); end if;
    select status into v_s from public.portal_requests where id = v_req1;
    if v_s is distinct from 'approved' then fails := fails || coalesce('[D4 request status ' || v_s || '] ', '[mportal_designated_coordinator_regression.sql:106 failure (message had a NULL part)]'); end if;
  exception when others then fails := fails || coalesce('[D4 approve failed: ' || sqlerrm || '] ', '[mportal_designated_coordinator_regression.sql:107 failure (message had a NULL part)]');
  end;
  begin perform public.mportal_coord_decide_request(v_req1b, false, ''); fails := fails || coalesce('[D4 decline without a note] ', '[mportal_designated_coordinator_regression.sql:109 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'note_required' then fails := fails || coalesce('[D4b ' || sqlerrm || '] ', '[mportal_designated_coordinator_regression.sql:110 failure (message had a NULL part)]'); end if; end;
  begin
    v_r := public.mportal_coord_decide_request(v_req1b, false, 'Fully booked that afternoon');
    if v_r->>'stage' is distinct from 'rejected' then fails := fails || coalesce('[D4 decline ' || v_r::text || '] ', '[mportal_designated_coordinator_regression.sql:113 failure (message had a NULL part)]'); end if;
  exception when others then fails := fails || coalesce('[D4 decline failed: ' || sqlerrm || '] ', '[mportal_designated_coordinator_regression.sql:114 failure (message had a NULL part)]');
  end;

  -- ---- D5 another participant's request is refused ------------------------------------------------
  begin perform public.mportal_coord_decide_request(v_req2, true, null); fails := fails || coalesce('[D5 decided an unassigned participant''s request] ', '[mportal_designated_coordinator_regression.sql:118 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'request_not_found' then fails := fails || coalesce('[D5 ' || sqlerrm || '] ', '[mportal_designated_coordinator_regression.sql:119 failure (message had a NULL part)]'); end if; end;
  select status into v_s from public.portal_requests where id = v_req2;
  if v_s is distinct from 'pending' then fails := fails || coalesce('[D5 unassigned request changed to ' || v_s || '] ', '[mportal_designated_coordinator_regression.sql:121 failure (message had a NULL part)]'); end if;

  -- ---- D6 HR items: not for the designated coordinator --------------------------------------------
  begin
    v_j := public.mportal_coord_approvals();
    if jsonb_array_length(v_j->'leave') <> 0 then fails := fails || coalesce('[D6 leave shown to a designated coordinator] ', '[mportal_designated_coordinator_regression.sql:126 failure (message had a NULL part)]'); end if;
    v_j := public.mportal_coord_home();
    if exists (select 1 from jsonb_array_elements(v_j->'attention') x where x->>'kind' in ('leave', 'document')) then
      fails := fails || coalesce('[D6 HR attention items shown: ' || (v_j->'attention')::text || '] ', '[mportal_designated_coordinator_regression.sql:129 failure (message had a NULL part)]');
    end if;
  exception when others then fails := fails || coalesce('[D6 ' || sqlerrm || '] ', '[mportal_designated_coordinator_regression.sql:131 failure (message had a NULL part)]');
  end;

  -- ---- D7 onboarding / import stays with staff ----------------------------------------------------
  begin perform public.mportal_coord_onboard('New Person', 'NDIS'); fails := fails || coalesce('[D7 designated coordinator onboarded a participant] ', '[mportal_designated_coordinator_regression.sql:135 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'onboarding_staff_only' then fails := fails || coalesce('[D7 ' || sqlerrm || '] ', '[mportal_designated_coordinator_regression.sql:136 failure (message had a NULL part)]'); end if; end;
  begin perform public.mportal_coord_import('[{"name":"Imported Person","funding":"NDIS"}]'::jsonb); fails := fails || coalesce('[D7 designated coordinator imported participants] ', '[mportal_designated_coordinator_regression.sql:137 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'onboarding_staff_only' then fails := fails || coalesce('[D7i ' || sqlerrm || '] ', '[mportal_designated_coordinator_regression.sql:138 failure (message had a NULL part)]'); end if; end;
  select count(*) into v_n from public.clients where tenant_id = v_t and name in ('New Person', 'Imported Person');
  if v_n <> 0 then fails := fails || coalesce('[D7 clients were created] ', '[mportal_designated_coordinator_regression.sql:140 failure (message had a NULL part)]'); end if;

  -- ---- D2 no designation → not a coordinator ------------------------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_plain, 'role', 'authenticated')::text, true);
  v_j := public.mportal_context();
  if v_j->>'role' is not null then fails := fails || coalesce('[D2 undesignated employee got role ' || (v_j->>'role') || '] ', '[mportal_designated_coordinator_regression.sql:145 failure (message had a NULL part)]'); end if;
  begin perform public.mportal_coord_home(); fails := fails || coalesce('[D2 undesignated employee reached coordinator home] ', '[mportal_designated_coordinator_regression.sql:146 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_a_coordinator' then fails := fails || coalesce('[D2 ' || sqlerrm || '] ', '[mportal_designated_coordinator_regression.sql:147 failure (message had a NULL part)]'); end if; end;

  -- ---- D9 the manager coordinator: unchanged, and still sees the HR items -------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  begin
    v_j := public.mportal_context();
    if v_j->>'role' is distinct from 'coordinator' then fails := fails || coalesce('[D9 manager context ' || v_j::text || '] ', '[mportal_designated_coordinator_regression.sql:153 failure (message had a NULL part)]'); end if;
    v_j := public.mportal_coord_approvals();
    if jsonb_array_length(v_j->'leave') is distinct from 1 then fails := fails || coalesce('[D9 manager leave ' || (v_j->'leave')::text || '] ', '[mportal_designated_coordinator_regression.sql:155 failure (message had a NULL part)]'); end if;
    v_j := public.mportal_coord_home();
    if not exists (select 1 from jsonb_array_elements(v_j->'attention') x where x->>'kind' = 'leave')
       or not exists (select 1 from jsonb_array_elements(v_j->'attention') x where x->>'kind' = 'document') then
      fails := fails || coalesce('[D9 manager attention ' || (v_j->'attention')::text || '] ', '[mportal_designated_coordinator_regression.sql:159 failure (message had a NULL part)]');
    end if;
  exception when others then fails := fails || coalesce('[D9 ' || sqlerrm || '] ', '[mportal_designated_coordinator_regression.sql:161 failure (message had a NULL part)]');
  end;

  -- ---- D8 revoking the designation ends portal access ---------------------------------------------
  perform set_config('request.jwt.claims', '', true);
  update public.coordinator_designations set revoked_at = now(), revoked_by = v_mgr where tenant_id = v_t and user_id = v_emp;
  perform set_config('request.jwt.claims', json_build_object('sub', v_emp, 'role', 'authenticated')::text, true);
  v_j := public.mportal_context();
  if v_j->>'role' is not null then fails := fails || coalesce('[D8 revoked coordinator still has role ' || (v_j->>'role') || '] ', '[mportal_designated_coordinator_regression.sql:169 failure (message had a NULL part)]'); end if;
  begin perform public.mportal_coord_caseload(); fails := fails || coalesce('[D8 revoked coordinator read the caseload] ', '[mportal_designated_coordinator_regression.sql:170 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_a_coordinator' then fails := fails || coalesce('[D8 ' || sqlerrm || '] ', '[mportal_designated_coordinator_regression.sql:171 failure (message had a NULL part)]'); end if; end;
  perform set_config('request.jwt.claims', '', true);

  if fails is distinct from '' then raise exception 'designated coordinator portal regression FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>'); end if;
  raise notice 'designated coordinator portal regression: PASS (D1-D9)';
end $$;

rollback;

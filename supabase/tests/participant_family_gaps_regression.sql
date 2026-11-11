-- Participant & family gaps (20260930020000): withdrawing family access, incident alerts to family,
-- the plan & goals view, change requests, and the tightened direct-insert path for portal requests.

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_t2 uuid; v_c uuid; v_part uuid; v_fam uuid; v_fam2 uuid; v_mgr2 uuid; v_fu uuid; v_fu2 uuid;
  v_cp uuid; v_j jsonb; v_n int; v_today date; fails text := '';
begin
  insert into public.tenants (name, slug, plan) values ('Harbour Care', 'pfg-' || substr(md5(random()::text),1,8), 'business') returning id into v_t;
  insert into public.tenants (name, slug, plan) values ('Other Care', 'pfg2-' || substr(md5(random()::text),1,8), 'business') returning id into v_t2;
  v_today := (now() at time zone public.tenant_tz(v_t))::date;

  v_part := gen_random_uuid(); v_fam := gen_random_uuid(); v_fam2 := gen_random_uuid(); v_mgr2 := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role) values
    (v_part, 'pfg-sarah-' || substr(md5(random()::text),1,8) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}', '{}', 'authenticated','authenticated'),
    (v_fam,  'pfg-karen-' || substr(md5(random()::text),1,8) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}', '{}', 'authenticated','authenticated'),
    (v_fam2, 'pfg-tom-'   || substr(md5(random()::text),1,8) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}', '{}', 'authenticated','authenticated'),
    (v_mgr2, 'pfg-other-' || substr(md5(random()::text),1,8) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}', '{}', 'authenticated','authenticated');
  insert into public.profiles (id, tenant_id, full_name) values (v_mgr2, v_t2, 'Other Manager') on conflict (id) do update set tenant_id = excluded.tenant_id;
  insert into public.user_roles (user_id, role) values (v_mgr2, 'manager') on conflict do nothing;

  insert into public.clients (tenant_id, name, segment, status, email, plan_management_type, user_id)
  values (v_t, 'Sarah Mitchell', 'ndis', 'active', (select email from auth.users where id = v_part), 'self_managed', v_part) returning id into v_c;
  insert into public.family_portal_users (tenant_id, client_id, email, name, relationship, is_active, user_id)
  values (v_t, v_c, (select email from auth.users where id = v_fam), 'Karen Mitchell', 'Mother', true, v_fam) returning id into v_fu;
  insert into public.family_portal_users (tenant_id, client_id, email, name, relationship, is_active, user_id)
  values (v_t, v_c, (select email from auth.users where id = v_fam2), 'Tom Mitchell', 'Brother', true, v_fam2) returning id into v_fu2;

  -- Active plan: one approved goal, one staged "suggested update" that must stay hidden.
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, plan_start_date, plan_end_date)
  values (v_t, v_c, 'ndis', 'ndis', 'active', v_today - 30, v_today + 335) returning id into v_cp;
  insert into public.care_plan_goals (tenant_id, care_plan_id, goal_text, category, status, review_status, progress_pct)
  values (v_t, v_cp, 'Catch the bus to TAFE independently', 'community', 'active', 'active', 40),
         (v_t, v_cp, 'Staged goal awaiting review', 'general', 'active', 'pending_review', 0);
  insert into public.service_agreements (tenant_id, client_id, care_plan_id, status, start_date, end_date, total_value, lines, signed_at)
  values (v_t, v_c, v_cp, 'signed', v_today - 30, v_today + 335, 12000, '[{"service":"Community access"}]'::jsonb, now() - interval '20 days');

  -- PL1: nothing clinical for family before the participant has chosen what to share.
  perform set_config('request.jwt.claims', json_build_object('sub', v_fam, 'role', 'authenticated')::text, true);
  v_j := public.mportal_plan();
  if (v_j->>'shared')::boolean is distinct from false or v_j ? 'goals' then fails := fails || coalesce('[PL1 ' || v_j::text || '] ', '[participant_family_gaps_regression.sql:44 failure (message had a NULL part)]'); end if;

  -- PL2: the participant sees the plan, only the approved goal, and the agreement with its value.
  perform set_config('request.jwt.claims', json_build_object('sub', v_part, 'role', 'authenticated')::text, true);
  v_j := public.mportal_plan();
  if jsonb_array_length(v_j->'goals') is distinct from 1 or v_j->'goals'->0->>'goal' is distinct from 'Catch the bus to TAFE independently'
     or (v_j->'agreement'->>'value')::numeric is distinct from 12000 or v_j->'agreement'->>'status' is distinct from 'signed'
     or not coalesce(v_j->'agreement'->'services' ? 'Community access', false) or v_j->'plan'->>'end' is null then
    fails := fails || coalesce('[PL2 ' || v_j::text || '] ', '[participant_family_gaps_regression.sql:52 failure (message had a NULL part)]');
  end if;

  -- Karen: care updates only. Tom: nothing chosen yet.
  perform public.mportal_set_family_access(v_fu, 'care');

  -- PL3: care-only family see the plan and goals but no money.
  perform set_config('request.jwt.claims', json_build_object('sub', v_fam, 'role', 'authenticated')::text, true);
  v_j := public.mportal_plan();
  if (v_j->>'shared')::boolean is distinct from true or jsonb_array_length(v_j->'goals') is distinct from 1 or (v_j->'agreement' ? 'value' and v_j->'agreement'->>'value' is not null) then
    fails := fails || coalesce('[PL3 ' || v_j::text || '] ', '[participant_family_gaps_regression.sql:62 failure (message had a NULL part)]');
  end if;

  -- CR1: care-only family can't ask for changes — through the RPC or straight into the table.
  begin perform public.mportal_request_change('update_details', 'New phone 0400 000 000'); fails := fails || coalesce('[CR1 care-only change] ', '[participant_family_gaps_regression.sql:66 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'family_access_care_only' then fails := fails || coalesce('[CR1 ' || sqlerrm || '] ', '[participant_family_gaps_regression.sql:67 failure (message had a NULL part)]'); end if; end;
  perform set_config('role', 'authenticated', true);
  begin
    insert into public.portal_requests (tenant_id, client_id, requested_by, requester_role, request_type, payload)
    values (v_t, v_c, v_fam, 'family', 'update_details', '{}'::jsonb);
    fails := fails || coalesce('[CR1 care-only direct insert] ', '[participant_family_gaps_regression.sql:72 failure (message had a NULL part)]');
  exception when others then null; end;
  reset role;

  -- CR2: the participant asks for extra hours; validation holds; the list shows it.
  perform set_config('request.jwt.claims', json_build_object('sub', v_part, 'role', 'authenticated')::text, true);
  begin perform public.mportal_request_change('additional_hours', null, 0); fails := fails || coalesce('[CR2 zero hours] ', '[participant_family_gaps_regression.sql:78 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'invalid_hours' then fails := fails || coalesce('[CR2h ' || sqlerrm || '] ', '[participant_family_gaps_regression.sql:79 failure (message had a NULL part)]'); end if; end;
  begin perform public.mportal_request_change('update_details', '   '); fails := fails || coalesce('[CR2 empty details] ', '[participant_family_gaps_regression.sql:80 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'details_required' then fails := fails || coalesce('[CR2d ' || sqlerrm || '] ', '[participant_family_gaps_regression.sql:81 failure (message had a NULL part)]'); end if; end;
  begin perform public.mportal_request_change('service', 'x'); fails := fails || coalesce('[CR2 service kind] ', '[participant_family_gaps_regression.sql:82 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'invalid_kind' then fails := fails || coalesce('[CR2k ' || sqlerrm || '] ', '[participant_family_gaps_regression.sql:83 failure (message had a NULL part)]'); end if; end;
  v_j := public.mportal_request_change('additional_hours', 'Weekend support', 4);
  if v_j->>'status' is distinct from 'pending' then fails := fails || coalesce('[CR2 ' || v_j::text || '] ', '[participant_family_gaps_regression.sql:85 failure (message had a NULL part)]'); end if;
  v_j := public.mportal_change_requests();
  if jsonb_array_length(v_j) is distinct from 1 or (v_j->0->>'hours')::numeric is distinct from 4 or (v_j->0->>'mine')::boolean is distinct from true then fails := fails || coalesce('[CR2 list ' || v_j::text || '] ', '[participant_family_gaps_regression.sql:87 failure (message had a NULL part)]'); end if;

  -- CR3: direct inserts can no longer file an undated free-text service request.
  perform set_config('role', 'authenticated', true);
  begin
    insert into public.portal_requests (tenant_id, client_id, requested_by, requester_role, request_type, payload)
    values (v_t, v_c, v_part, 'client', 'service', '{"service":"Physio"}'::jsonb);
    fails := fails || coalesce('[CR3 direct service insert] ', '[participant_family_gaps_regression.sql:94 failure (message had a NULL part)]');
  exception when others then null; end;
  begin
    insert into public.portal_requests (tenant_id, client_id, requested_by, requester_role, request_type, payload)
    values (v_t, v_c, v_part, 'client', 'update_details', '{"fields":{"note":"new address"}}'::jsonb);
  exception when others then fails := fails || coalesce('[CR3 participant detail update blocked: ' || sqlerrm || '] ', '[participant_family_gaps_regression.sql:99 failure (message had a NULL part)]'); end;
  reset role;

  -- IN1: an incident alerts Karen (sharing chosen), not Tom (nothing chosen yet); no clinical detail.
  insert into public.incidents (tenant_id, client_id, incident_type, severity, description, reported_at)
  values (v_t, v_c, 'other', 'low', 'CLINICAL-DETAIL-XYZ fall in the kitchen', now());
  select count(*) into v_n from public.notifications where user_id = v_fam and title like 'Incident reported%' and message not like '%CLINICAL-DETAIL-XYZ%';
  if v_n <> 1 then fails := fails || coalesce('[IN1 karen ' || v_n || '] ', '[participant_family_gaps_regression.sql:106 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.notifications where user_id = v_fam2 and title like 'Incident reported%';
  if v_n <> 0 then fails := fails || coalesce('[IN1 tom alerted before consent] ', '[participant_family_gaps_regression.sql:108 failure (message had a NULL part)]'); end if;

  -- RV1: family can't withdraw anyone's access; another tenant's manager can't either.
  perform set_config('request.jwt.claims', json_build_object('sub', v_fam2, 'role', 'authenticated')::text, true);
  begin perform public.mportal_revoke_family_access(v_fu); fails := fails || coalesce('[RV1 family revoked] ', '[participant_family_gaps_regression.sql:112 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_authorised' then fails := fails || coalesce('[RV1 ' || sqlerrm || '] ', '[participant_family_gaps_regression.sql:113 failure (message had a NULL part)]'); end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr2, 'role', 'authenticated')::text, true);
  begin perform public.mportal_revoke_family_access(v_fu); fails := fails || coalesce('[RV1 other tenant revoked] ', '[participant_family_gaps_regression.sql:115 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_authorised' then fails := fails || coalesce('[RV1b ' || sqlerrm || '] ', '[participant_family_gaps_regression.sql:116 failure (message had a NULL part)]'); end if; end;

  -- RV2: the participant withdraws Karen's access: contact ended, consent closed with the reason, audited.
  perform set_config('request.jwt.claims', json_build_object('sub', v_part, 'role', 'authenticated')::text, true);
  v_j := public.mportal_revoke_family_access(v_fu, 'No longer my contact');
  if coalesce((select revoked_at is null or coalesce(is_active, true) from public.family_portal_users where id = v_fu), true) then fails := fails || coalesce('[RV2 not revoked] ', '[participant_family_gaps_regression.sql:121 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.client_consents where client_id = v_c and evidence_ref = v_fu::text and revoked_at is null;
  if v_n <> 0 then fails := fails || coalesce('[RV2 consent still open] ', '[participant_family_gaps_regression.sql:123 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.client_consents where client_id = v_c and evidence_ref = v_fu::text and revocation_reason like 'withdrawn by Sarah Mitchell: No longer my contact';
  if v_n <> 1 then fails := fails || coalesce('[RV2 reason ' || v_n || '] ', '[participant_family_gaps_regression.sql:125 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.audit_logs where entity_id = v_fu and action = 'family_access_revoked';
  if v_n <> 1 then fails := fails || coalesce('[RV2 audit] ', '[participant_family_gaps_regression.sql:127 failure (message had a NULL part)]'); end if;
  if exists (select 1 from jsonb_array_elements(public.mportal_context()->'family') x where x->>'id' = v_fu::text) then fails := fails || coalesce('[RV2 still listed] ', '[participant_family_gaps_regression.sql:128 failure (message had a NULL part)]'); end if;
  begin perform public.mportal_revoke_family_access(v_fu); fails := fails || coalesce('[RV2 double revoke] ', '[participant_family_gaps_regression.sql:129 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'already_revoked' then fails := fails || coalesce('[RV2d ' || sqlerrm || '] ', '[participant_family_gaps_regression.sql:130 failure (message had a NULL part)]'); end if; end;

  -- RV3: Karen's portal is closed and no further incident alert reaches her.
  perform set_config('request.jwt.claims', json_build_object('sub', v_fam, 'role', 'authenticated')::text, true);
  if public.mportal_context()->>'role' is not null then fails := fails || coalesce('[RV3 still a portal user] ', '[participant_family_gaps_regression.sql:134 failure (message had a NULL part)]'); end if;
  insert into public.incidents (tenant_id, client_id, incident_type, severity, description, reported_at)
  values (v_t, v_c, 'other', 'low', 'second', now());
  select count(*) into v_n from public.notifications where user_id = v_fam and title like 'Incident reported%';
  if v_n <> 1 then fails := fails || coalesce('[RV3 alerted after revoke ' || v_n || '] ', '[participant_family_gaps_regression.sql:138 failure (message had a NULL part)]'); end if;

  -- PL4: plan-managed participants never see the agreement's dollar value.
  update public.clients set plan_management_type = 'plan_managed' where id = v_c;
  perform set_config('request.jwt.claims', json_build_object('sub', v_part, 'role', 'authenticated')::text, true);
  if public.mportal_plan()->'agreement'->>'value' is not null then fails := fails || coalesce('[PL4 plan-managed value shown] ', '[participant_family_gaps_regression.sql:143 failure (message had a NULL part)]'); end if;

  if fails is distinct from '' then raise exception 'PARTICIPANT FAMILY GAPS REGRESSION FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>'); end if;
  raise notice 'participant family gaps regression: all checks passed';
end $$;

rollback;

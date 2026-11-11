-- Support coordinator workspace (20260926110000). Runs in CI against a database built from migrations.
--
-- A tenant refers a participant to an SC firm; the firm accepts (engagement activates) or declines
-- (reason required); accepted referrals move across the onboarding board; goal, delivery and
-- instrument reads are limited to firm members with an active engagement.

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_p uuid; v_p2 uuid; v_e uuid; v_other uuid; v_mgr uuid; v_sc uuid; v_out uuid;
  v_plan uuid; v_goal uuid; v_req uuid; v_req2 uuid; v_ext uuid; v_n int; v_c int; v_h numeric; v_j jsonb; v_s text;
  fails text := '';
begin
  -- ---- fixtures ----------------------------------------------------------------------------------
  insert into public.tenants (name, slug, plan) values ('SC ws tenant', 'scw-' || substr(md5(random()::text),1,8), 'business') returning id into v_t;
  v_mgr := gen_random_uuid(); v_sc := gen_random_uuid(); v_out := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role) values
    (v_mgr, 'scwm-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'),
    (v_sc,  'scws-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'),
    (v_out, 'scwo-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated');
  insert into public.profiles (id, tenant_id, full_name) values (v_mgr, v_t, 'Manager'), (v_sc, null, 'Coordinator'), (v_out, null, 'Outsider')
    on conflict (id) do update set tenant_id = excluded.tenant_id;
  insert into public.user_roles (user_id, role) values (v_mgr, 'manager') on conflict do nothing;

  insert into public.clients (tenant_id, name, segment, status) values (v_t, 'SCW Participant', 'ndis', 'active') returning id into v_p;
  insert into public.clients (tenant_id, name, segment, status) values (v_t, 'SCW Second', 'ndis', 'active') returning id into v_p2;
  insert into public.business_entities (tenant_id, entity_type, legal_name, status) values (v_t, 'support_coordination', 'Clear Path SC', 'active') returning id into v_e;
  insert into public.business_entities (tenant_id, entity_type, legal_name, status) values (v_t, 'support_coordination', 'Other SC', 'active') returning id into v_other;
  insert into public.business_entity_members (entity_id, user_id, role, active) values (v_e, v_sc, 'owner', true), (v_other, v_out, 'owner', true);

  insert into public.care_plans (tenant_id, client_id, plan_type, status, plan_start_date, plan_end_date)
  values (v_t, v_p, 'ndis', 'active', current_date - 60, current_date + 300) returning id into v_plan;
  insert into public.care_plan_goals (tenant_id, care_plan_id, goal_text, category, status) values (v_t, v_plan, 'Catch the bus to work independently', 'daily_living', 'in_progress') returning id into v_goal;
  insert into public.client_shifts (tenant_id, client_id, shift_date, start_time, end_time, status)
  values (v_t, v_p, current_date - 5, '09:00', '12:00', 'completed'), (v_t, v_p, current_date - 3, '22:00', '02:00', 'completed'),
         (v_t, v_p, current_date - 1, '09:00', '11:00', 'cancelled');

  perform set_config('role', 'authenticated', true);

  -- ---- W1: a manager refers; a duplicate open referral is refused ---------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_req := public.refer_participant_to_sc(v_p, v_e, 'Needs SC for plan implementation');
  v_req2 := public.refer_participant_to_sc(v_p2, v_e, null);
  begin
    perform public.refer_participant_to_sc(v_p, v_e, null);
    fails := fails || coalesce('[W1 duplicate referral accepted] ', '[sc_workspace_regression.sql:48 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'already_referred' then fails := fails || coalesce('[W1 unexpected: ' || sqlerrm || '] ', '[sc_workspace_regression.sql:49 failure (message had a NULL part)]'); end if; end;
  select count(*) into v_n from public.sc_service_requests where id = v_req;
  if v_n <> 1 then fails := fails || coalesce('[W1b tenant cannot see its referral] ', '[sc_workspace_regression.sql:51 failure (message had a NULL part)]'); end if;

  -- ---- W2: another firm cannot see or decide it; nothing readable before engagement ---------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_out, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.get_sc_requests() where id = v_req;
  if v_n <> 0 then fails := fails || coalesce('[W2a other firm sees referral] ', '[sc_workspace_regression.sql:56 failure (message had a NULL part)]'); end if;
  begin
    perform public.decide_sc_request(v_req, true, null);
    fails := fails || coalesce('[W2b other firm decided] ', '[sc_workspace_regression.sql:59 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_authorised' then fails := fails || coalesce('[W2b unexpected: ' || sqlerrm || '] ', '[sc_workspace_regression.sql:60 failure (message had a NULL part)]'); end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_sc, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.get_entity_participant_goals(v_p);
  if v_n <> 0 then fails := fails || coalesce('[W2c goals readable before acceptance] ', '[sc_workspace_regression.sql:63 failure (message had a NULL part)]'); end if;

  -- ---- W3: decline needs a reason; accept activates the engagement --------------------------------
  begin
    perform public.decide_sc_request(v_req2, false, '  ');
    fails := fails || coalesce('[W3a decline without reason] ', '[sc_workspace_regression.sql:68 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'reason_required' then fails := fails || coalesce('[W3a unexpected: ' || sqlerrm || '] ', '[sc_workspace_regression.sql:69 failure (message had a NULL part)]'); end if; end;
  perform public.decide_sc_request(v_req2, false, 'Caseload full this quarter');
  v_j := public.decide_sc_request(v_req, true, null);
  if (v_j->>'engaged')::boolean is not true then fails := fails || coalesce('[W3b not engaged] ', '[sc_workspace_regression.sql:72 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.participant_engagements where participant_id = v_p and entity_id = v_e and service_kind = 'sc' and status = 'active';
  if v_n <> 1 then fails := fails || coalesce('[W3c engagement not active] ', '[sc_workspace_regression.sql:74 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.participant_engagements where participant_id = v_p2 and entity_id = v_e;
  if v_n <> 0 then fails := fails || coalesce('[W3d declined referral engaged] ', '[sc_workspace_regression.sql:76 failure (message had a NULL part)]'); end if;

  -- ---- W4: onboarding board ------------------------------------------------------------------------
  perform public.move_sc_onboarding(v_req, 'consent');
  select stage into v_s from public.sc_service_requests where id = v_req;
  if v_s is distinct from 'consent' then fails := fails || coalesce('[W4a stage ' || v_s || '] ', '[sc_workspace_regression.sql:81 failure (message had a NULL part)]'); end if;
  begin
    perform public.move_sc_onboarding(v_req2, 'consent');
    fails := fails || coalesce('[W4b declined request moved] ', '[sc_workspace_regression.sql:84 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_accepted' then fails := fails || coalesce('[W4b unexpected: ' || sqlerrm || '] ', '[sc_workspace_regression.sql:85 failure (message had a NULL part)]'); end if; end;
  select stage into v_s from public.get_sc_requests() where id = v_req;
  if v_s is distinct from 'consent' then fails := fails || coalesce('[W4c inbox missing accepted request] ', '[sc_workspace_regression.sql:87 failure (message had a NULL part)]'); end if;

  -- ---- W5: external RFS logged by the firm ---------------------------------------------------------
  v_ext := public.log_sc_request(v_e, 'ndia_rfs', 'Walk-in Person', 'RFS-2291', current_date, current_date + 365, 'Western Sydney', null);
  select count(*) into v_n from public.get_sc_requests() where id = v_ext and status = 'new' and source = 'ndia_rfs';
  if v_n <> 1 then fails := fails || coalesce('[W5 external RFS not in inbox] ', '[sc_workspace_regression.sql:92 failure (message had a NULL part)]'); end if;
  begin
    perform public.log_sc_request(v_e, 'tenant_referral', 'Forged', null, null, null, null, null);
    fails := fails || coalesce('[W5b firm forged a tenant referral] ', '[sc_workspace_regression.sql:95 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'invalid_source' then fails := fails || coalesce('[W5b unexpected: ' || sqlerrm || '] ', '[sc_workspace_regression.sql:96 failure (message had a NULL part)]'); end if; end;

  -- ---- W6: goals + goal note; delivery; instruments -------------------------------------------------
  perform public.log_sc_goal_note(v_p, v_goal, 'Travelled with support worker twice; confident on the return trip.');
  select jsonb_array_length(notes) into v_n from public.get_entity_participant_goals(v_p) where goal_id = v_goal;
  if coalesce(v_n, 0) <> 1 then fails := fails || coalesce('[W6a goal note not linked: ' || coalesce(v_n, -1) || '] ', '[sc_workspace_regression.sql:101 failure (message had a NULL part)]'); end if;
  begin
    perform public.log_sc_goal_note(v_p, gen_random_uuid(), 'Wrong goal');
    fails := fails || coalesce('[W6b note on foreign goal] ', '[sc_workspace_regression.sql:104 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'goal_not_found' then fails := fails || coalesce('[W6b unexpected: ' || sqlerrm || '] ', '[sc_workspace_regression.sql:105 failure (message had a NULL part)]'); end if; end;
  select shifts, hours, cancelled into v_n, v_h, v_c from public.get_entity_participant_delivery(v_p, current_date - 30, current_date);
  if v_n is distinct from 2 or v_h is distinct from 7 or v_c is distinct from 1 then fails := fails || coalesce('[W6c delivery ' || v_n || '/' || v_h || '/' || v_c || '] ', '[sc_workspace_regression.sql:107 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.get_entity_instruments() where participant_id = v_p and status = 'Not yet given';
  if v_n <> 1 then fails := fails || coalesce('[W6d consent gap not flagged] ', '[sc_workspace_regression.sql:109 failure (message had a NULL part)]'); end if;

  -- ---- W7: an outsider reads nothing ---------------------------------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_out, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.get_entity_instruments() where participant_id = v_p;
  if v_n <> 0 then fails := fails || coalesce('[W7a outsider sees instruments] ', '[sc_workspace_regression.sql:114 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.get_entity_participant_delivery(v_p, current_date - 30, current_date);
  if v_n <> 0 then fails := fails || coalesce('[W7b outsider sees delivery] ', '[sc_workspace_regression.sql:116 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.sc_service_requests;
  if v_n <> 0 then fails := fails || coalesce('[W7c outsider reads request table] ', '[sc_workspace_regression.sql:118 failure (message had a NULL part)]'); end if;
  begin
    insert into public.sc_service_requests (entity_id, participant_name, source, created_by) values (v_other, 'Direct', 'self_referral', v_out);
    fails := fails || coalesce('[W7d direct insert allowed] ', '[sc_workspace_regression.sql:121 failure (message had a NULL part)]');
  exception when others then null; end;

  perform set_config('role', 'postgres', true);
  reset role;

  if fails is distinct from '' then
    raise exception 'SC WORKSPACE REGRESSION FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'sc workspace regression: all checks passed';
end $$;

rollback;

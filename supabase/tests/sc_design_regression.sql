-- Support coordinator, design pass 2 (20260928100000). Runs in CI against a database built from migrations.
--
-- RFS amounts + direct onboarding; the referring provider hears the decision; profile + documents are
-- engagement-scoped; goal progress; case notes with the billable split (billable → draft 07_002 entry);
-- provider referrals need consent; instrument chases rate-limit; shift release records the funding
-- route; service requests are decided only by the participant's coordinator.

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_p uuid; v_p2 uuid; v_e uuid; v_other uuid; v_mgr uuid; v_sc uuid; v_out uuid; v_fam uuid;
  v_plan uuid; v_goal uuid; v_req uuid; v_dir uuid; v_ext uuid; v_prov uuid; v_shift uuid; v_pr uuid; v_pr2 uuid;
  v_pm uuid; v_pmu uuid;
  v_n int; v_j jsonb; v_s text; v_b numeric; v_nb numeric; v_x numeric;
  fails text := '';
begin
  -- ---- fixtures ----------------------------------------------------------------------------------
  insert into public.tenants (name, slug, plan) values ('SCD tenant', 'scd-' || substr(md5(random()::text),1,8), 'business') returning id into v_t;
  v_mgr := gen_random_uuid(); v_sc := gen_random_uuid(); v_out := gen_random_uuid(); v_fam := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 'scd-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'
    from unnest(array[v_mgr, v_sc, v_out, v_fam]) u;
  insert into public.profiles (id, tenant_id, full_name) values (v_mgr, v_t, 'SCD Manager'), (v_sc, null, 'SCD Coordinator'),
    (v_out, null, 'SCD Outsider'), (v_fam, v_t, 'SCD Family')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role) values (v_mgr, 'manager') on conflict do nothing;

  insert into public.clients (tenant_id, name, segment, status, plan_management_type) values (v_t, 'SCD Participant', 'ndis', 'active', 'plan_managed') returning id into v_p;
  insert into public.clients (tenant_id, name, segment, status) values (v_t, 'SCD Second', 'ndis', 'active') returning id into v_p2;
  insert into public.business_entities (tenant_id, entity_type, legal_name, status) values (v_t, 'support_coordination', 'SCD Path', 'active') returning id into v_e;
  insert into public.business_entities (tenant_id, entity_type, legal_name, status) values (v_t, 'support_coordination', 'SCD Other', 'active') returning id into v_other;
  insert into public.business_entity_members (entity_id, user_id, role, active) values (v_e, v_sc, 'owner', true), (v_other, v_out, 'owner', true);

  insert into public.care_plans (tenant_id, client_id, plan_type, status, plan_start_date, plan_end_date)
  values (v_t, v_p, 'ndis', 'active', current_date - 60, current_date + 300) returning id into v_plan;
  insert into public.care_plan_goals (tenant_id, care_plan_id, goal_text, category, status) values (v_t, v_plan, 'Travel on the bus independently', 'community', 'in_progress') returning id into v_goal;
  insert into public.client_contacts (tenant_id, client_id, name, relationship, is_primary) values (v_t, v_p, 'Karen', 'mother', true);
  insert into public.client_shifts (tenant_id, client_id, shift_date, start_time, end_time, status)
  values (v_t, v_p, current_date - 2, '09:00', '12:00', 'completed') returning id into v_shift;
  insert into ndis.providers (entity_name) values ('SCD Therapy Co') returning id into v_prov;
  -- The participant's plan manager (hears about plan-managed shift releases).
  v_pmu := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  values (v_pmu, 'scd-pm-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated');
  insert into public.profiles (id, tenant_id, full_name) values (v_pmu, null, 'SCD Plan Manager')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.business_entities (tenant_id, entity_type, legal_name, status) values (v_t, 'plan_management', 'SCD Plans', 'active') returning id into v_pm;
  insert into public.business_entity_members (entity_id, user_id, role, active) values (v_pm, v_pmu, 'owner', true);
  insert into public.participant_engagements (tenant_id, participant_id, entity_id, service_kind, status) values (v_t, v_p, v_pm, 'pm', 'active');

  perform set_config('role', 'authenticated', true);

  -- ---- D1: referral → accept notifies the referring manager ---------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_req := public.refer_participant_to_sc(v_p, v_e, 'Plan implementation');
  perform set_config('request.jwt.claims', json_build_object('sub', v_sc, 'role', 'authenticated')::text, true);
  v_j := public.decide_sc_request(v_req, true, null);
  if (v_j->>'notified')::boolean is not true then fails := fails || coalesce('[D1a not flagged notified] ', '[sc_design_regression.sql:60 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'postgres', true);
  select count(*) into v_n from public.notifications where user_id = v_mgr and title = 'Support coordination referral accepted';
  perform set_config('role', 'authenticated', true);
  if v_n <> 1 then fails := fails || coalesce('[D1b referrer not notified: ' || v_n || '] ', '[sc_design_regression.sql:64 failure (message had a NULL part)]'); end if;

  -- ---- D2: external RFS with amounts; direct onboarding lands accepted on the board --------------
  v_ext := public.log_sc_request(v_e, 'ndia_rfs', 'Aisha Example', 'RFS-1', current_date, current_date + 365, 'Western Sydney', 'Level 2',
                                 'NDIS 430 887 210', 41300, 12400, 'plan_managed', true);
  select count(*) into v_n from public.get_sc_requests() r where r.id = v_ext and r.core_budget = 41300 and r.cb_budget = 12400
     and r.participant_number = 'NDIS 430 887 210' and r.consent_to_share;
  if v_n <> 1 then fails := fails || coalesce('[D2a RFS amounts not returned] ', '[sc_design_regression.sql:71 failure (message had a NULL part)]'); end if;
  v_dir := public.sc_onboard_client(v_e, 'Robert Example', 'AC 41 200', 'aged_care', null, null, 'HCP L2');
  select r.status || '/' || r.stage || '/' || r.source into v_s from public.get_sc_requests() r where r.id = v_dir;
  if v_s is distinct from 'accepted/referral/direct' then fails := fails || coalesce('[D2b onboard ' || coalesce(v_s, 'null') || '] ', '[sc_design_regression.sql:74 failure (message had a NULL part)]'); end if;
  begin
    perform public.log_sc_request(v_e, 'direct', 'Forged');
    fails := fails || coalesce('[D2c log accepted direct source] ', '[sc_design_regression.sql:77 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'invalid_source' then fails := fails || coalesce('[D2c unexpected: ' || sqlerrm || '] ', '[sc_design_regression.sql:78 failure (message had a NULL part)]'); end if; end;

  -- ---- D3: profile + documents are engagement-scoped ----------------------------------------------
  v_j := public.get_sc_participant_profile(v_p);
  if v_j->>'management' is distinct from 'plan_managed' then fails := fails || coalesce('[D3a management ' || coalesce(v_j->>'management', 'null') || '] ', '[sc_design_regression.sql:82 failure (message had a NULL part)]'); end if;
  if v_j->'primary_contact'->>'name' is distinct from 'Karen' then fails := fails || coalesce('[D3b primary contact] ', '[sc_design_regression.sql:83 failure (message had a NULL part)]'); end if;
  if public.get_sc_participant_profile(v_p2) is not null then fails := fails || coalesce('[D3c unengaged profile readable] ', '[sc_design_regression.sql:84 failure (message had a NULL part)]'); end if;

  -- ---- D4: goal progress ---------------------------------------------------------------------------
  perform public.set_sc_goal_progress(v_p, v_goal, 'on_track', 60);
  select g.progress_pct into v_n from public.get_entity_participant_goals(v_p) g where g.goal_id = v_goal;
  if v_n is distinct from 60 then fails := fails || coalesce('[D4a progress ' || coalesce(v_n, -1) || '] ', '[sc_design_regression.sql:89 failure (message had a NULL part)]'); end if;
  begin
    perform public.set_sc_goal_progress(v_p, v_goal, 'on_track', 140);
    fails := fails || coalesce('[D4b progress over 100 accepted] ', '[sc_design_regression.sql:92 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'invalid_progress' then fails := fails || coalesce('[D4b unexpected: ' || sqlerrm || '] ', '[sc_design_regression.sql:93 failure (message had a NULL part)]'); end if; end;

  -- ---- D5: case notes, billable split, draft billing entry ------------------------------------------
  v_j := public.add_sc_case_note(v_p, 'Reviewed bus training with the worker.', 24, true, v_goal);
  if v_j->>'billing_entry_id' is null then fails := fails || coalesce('[D5a billable note made no billing entry] ', '[sc_design_regression.sql:97 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'postgres', true);
  select e.duration_minutes into v_x from public.coordinator_billing_entries e where e.id = (v_j->>'billing_entry_id')::uuid and e.status = 'draft'
     and e.support_item_number = '07_002_0106_8_3' and e.tenant_id = v_t;
  perform set_config('role', 'authenticated', true);
  if v_x is distinct from 24 then fails := fails || coalesce('[D5b entry minutes ' || coalesce(v_x, -1) || '] ', '[sc_design_regression.sql:102 failure (message had a NULL part)]'); end if;
  v_j := public.add_sc_case_note(v_p, 'File tidy-up.', 12, false, null);
  if v_j->>'billing_entry_id' is not null then fails := fails || coalesce('[D5c non-billable made an entry] ', '[sc_design_regression.sql:104 failure (message had a NULL part)]'); end if;
  select m.billable_minutes, m.non_billable_minutes into v_b, v_nb from public.get_sc_case_note_month() m;
  if v_b is distinct from 24 or v_nb is distinct from 12 then fails := fails || coalesce('[D5d month ' || coalesce(v_b, -1) || '/' || coalesce(v_nb, -1) || '] ', '[sc_design_regression.sql:106 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.get_sc_case_notes(v_p) n where n.goal_text = 'Travel on the bus independently' and n.billable;
  if v_n <> 1 then fails := fails || coalesce('[D5e goal-linked billable note missing] ', '[sc_design_regression.sql:108 failure (message had a NULL part)]'); end if;

  -- ---- D6: provider referral needs consent -----------------------------------------------------------
  begin
    perform public.send_sc_provider_referral(v_p, v_prov, 'OT assessment');
    fails := fails || coalesce('[D6a referral without consent] ', '[sc_design_regression.sql:113 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'consent_required' then fails := fails || coalesce('[D6a unexpected: ' || sqlerrm || '] ', '[sc_design_regression.sql:114 failure (message had a NULL part)]'); end if; end;
  -- A family-access consent (Karen) does not let the coordinator share with a provider.
  perform set_config('role', 'postgres', true);
  insert into public.client_consents (tenant_id, client_id, consent_type, granted_by, granted_at, source, share_with_kind, share_with_name, scope)
  values (v_t, v_p, 'share_information', 'participant', now(), 'portal', 'family', 'Karen', array['progress_notes']);
  perform set_config('role', 'authenticated', true);
  begin
    perform public.send_sc_provider_referral(v_p, v_prov, 'OT assessment');
    fails := fails || coalesce('[D6c referral on a family-only consent] ', '[sc_design_regression.sql:122 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'consent_required' then fails := fails || coalesce('[D6c unexpected: ' || sqlerrm || '] ', '[sc_design_regression.sql:123 failure (message had a NULL part)]'); end if; end;
  select count(*) into v_n from public.get_entity_instruments() i where i.participant_id = v_p and i.status = 'Not yet given';
  if v_n <> 1 then fails := fails || coalesce('[D6d family consent hid the missing data-sharing consent] ', '[sc_design_regression.sql:125 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'postgres', true);
  insert into public.client_consents (tenant_id, client_id, consent_type, granted_by, granted_at, source)
  values (v_t, v_p, 'share_information', 'participant', now(), 'portal');
  perform set_config('role', 'authenticated', true);
  v_j := public.send_sc_provider_referral(v_p, v_prov, 'OT assessment');
  select count(*) into v_n from public.get_sc_provider_directory() d where d.provider_id = v_prov and v_p = any(d.referred_participants);
  if v_n <> 1 then fails := fails || coalesce('[D6b referral not shown as sent] ', '[sc_design_regression.sql:132 failure (message had a NULL part)]'); end if;
  begin
    perform public.send_sc_provider_referral(v_p, v_prov, 'OT assessment again');
    fails := fails || coalesce('[D6e repeat referral allowed] ', '[sc_design_regression.sql:135 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'recently_referred' then fails := fails || coalesce('[D6e unexpected: ' || sqlerrm || '] ', '[sc_design_regression.sql:136 failure (message had a NULL part)]'); end if; end;
  v_j := public.get_sc_participant_profile(v_p);
  if v_j->'primary_contact'->'consent_scope' is distinct from '["progress_notes"]'::jsonb then
    fails := fails || coalesce('[D6f contact consent scope ' || coalesce(v_j->'primary_contact'->>'consent_scope', 'null') || '] ', '[sc_design_regression.sql:139 failure (message had a NULL part)]');
  end if;
  select count(*) into v_n from jsonb_array_elements(v_j->'consents') x where x->>'label' in ('Family access (Karen)', 'Data sharing');
  if v_n <> 2 then fails := fails || coalesce('[D6g consent labels ' || coalesce(v_j->>'consents', 'null') || '] ', '[sc_design_regression.sql:142 failure (message had a NULL part)]'); end if;

  -- ---- D6h: agreements & consents read the structured agreement register --------------------------
  perform set_config('role', 'postgres', true);
  insert into public.service_agreements (tenant_id, client_id, status, start_date, end_date, sent_at)
  values (v_t, v_p, 'sent', current_date - 30, current_date + 300, now());
  perform set_config('role', 'authenticated', true);
  select count(*) into v_n from public.get_entity_instruments() i
   where i.participant_id = v_p and i.kind = 'agreement' and i.status = 'Signature awaited'
     and i.instrument = 'Service agreement — SCD tenant' and i.expires_at::date = current_date + 300;
  if v_n <> 1 then fails := fails || coalesce('[D6h structured agreement not listed] ', '[sc_design_regression.sql:152 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.get_entity_instruments() i
   where i.participant_id = v_p and i.instrument = 'Consent — family access (Karen, progress notes)' and i.status = 'Granted';
  if v_n <> 1 then fails := fails || coalesce('[D6i family consent row] ', '[sc_design_regression.sql:155 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.get_entity_instruments() i where i.participant_id = v_p and i.status = 'Not yet given';
  if v_n <> 0 then fails := fails || coalesce('[D6j data-sharing consent still missing] ', '[sc_design_regression.sql:157 failure (message had a NULL part)]'); end if;

  -- ---- D7: instrument chase notifies the provider's managers, once a day ---------------------------
  v_j := public.sc_request_instrument(v_p, 'agreement');
  if coalesce((v_j->>'notified')::int, 0) < 1 then fails := fails || coalesce('[D7a managers not notified] ', '[sc_design_regression.sql:161 failure (message had a NULL part)]'); end if;
  begin
    perform public.sc_request_instrument(v_p, 'agreement');
    fails := fails || coalesce('[D7b repeat chase allowed] ', '[sc_design_regression.sql:164 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'recently_requested' then fails := fails || coalesce('[D7b unexpected: ' || sqlerrm || '] ', '[sc_design_regression.sql:165 failure (message had a NULL part)]'); end if; end;

  -- ---- D8: shift release records the funding route ----------------------------------------------------
  select count(*) into v_n from public.get_sc_shift_reviews() r where r.shift_id = v_shift and r.reviewed_at is null;
  if v_n <> 1 then fails := fails || coalesce('[D8a shift not awaiting review] ', '[sc_design_regression.sql:169 failure (message had a NULL part)]'); end if;
  v_j := public.sc_release_shift(v_shift);
  if v_j->>'route' is distinct from 'plan_managed' then fails := fails || coalesce('[D8b route ' || coalesce(v_j->>'route', 'null') || '] ', '[sc_design_regression.sql:171 failure (message had a NULL part)]'); end if;
  if coalesce((v_j->>'plan_manager_notified')::int, 0) <> 1 then fails := fails || coalesce('[D8d plan manager not notified] ', '[sc_design_regression.sql:172 failure (message had a NULL part)]'); end if;
  begin
    perform public.sc_release_shift(v_shift);
    fails := fails || coalesce('[D8c released twice] ', '[sc_design_regression.sql:175 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'already_released' then fails := fails || coalesce('[D8c unexpected: ' || sqlerrm || '] ', '[sc_design_regression.sql:176 failure (message had a NULL part)]'); end if; end;

  -- ---- D9: portal service requests ---------------------------------------------------------------------
  perform set_config('role', 'postgres', true);
  insert into public.portal_requests (tenant_id, client_id, requested_by, requester_role, request_type, message, status)
  values (v_t, v_p, v_fam, 'family', 'service', 'Extra community access Saturday', 'pending') returning id into v_pr;
  insert into public.portal_requests (tenant_id, client_id, requested_by, requester_role, request_type, message, status)
  values (v_t, v_p2, v_fam, 'family', 'service', 'Not my coordinator', 'pending') returning id into v_pr2;
  perform set_config('role', 'authenticated', true);
  select count(*) into v_n from public.get_sc_portal_requests() r where r.id = v_pr2;
  if v_n <> 0 then fails := fails || coalesce('[D9a sees unengaged request] ', '[sc_design_regression.sql:186 failure (message had a NULL part)]'); end if;
  begin
    perform public.sc_decide_portal_request(v_pr2, true, null);
    fails := fails || coalesce('[D9b decided unengaged request] ', '[sc_design_regression.sql:189 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_authorised' then fails := fails || coalesce('[D9b unexpected: ' || sqlerrm || '] ', '[sc_design_regression.sql:190 failure (message had a NULL part)]'); end if; end;
  begin
    perform public.sc_decide_portal_request(v_pr, false, ' ');
    fails := fails || coalesce('[D9c decline without reason] ', '[sc_design_regression.sql:193 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'reason_required' then fails := fails || coalesce('[D9c unexpected: ' || sqlerrm || '] ', '[sc_design_regression.sql:194 failure (message had a NULL part)]'); end if; end;
  perform public.sc_decide_portal_request(v_pr, true, null);
  select r.status into v_s from public.get_sc_portal_requests() r where r.id = v_pr;
  if v_s is distinct from 'approved' then fails := fails || coalesce('[D9d status ' || coalesce(v_s, 'null') || '] ', '[sc_design_regression.sql:197 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'postgres', true);
  select count(*) into v_n from public.notifications where user_id = v_fam and title = 'Your request was approved';
  perform set_config('role', 'authenticated', true);
  if v_n <> 1 then fails := fails || coalesce('[D9e requester not notified] ', '[sc_design_regression.sql:201 failure (message had a NULL part)]'); end if;

  -- ---- D10: an outsider firm reads and changes nothing ----------------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_out, 'role', 'authenticated')::text, true);
  if public.get_sc_participant_profile(v_p) is not null then fails := fails || coalesce('[D10a outsider profile] ', '[sc_design_regression.sql:205 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.get_sc_case_notes(v_p);
  if v_n <> 0 then fails := fails || coalesce('[D10b outsider notes] ', '[sc_design_regression.sql:207 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.get_sc_shift_reviews();
  if v_n <> 0 then fails := fails || coalesce('[D10c outsider shift reviews] ', '[sc_design_regression.sql:209 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.get_sc_participant_documents(v_p);
  if v_n <> 0 then fails := fails || coalesce('[D10d outsider documents] ', '[sc_design_regression.sql:211 failure (message had a NULL part)]'); end if;
  begin
    perform public.add_sc_case_note(v_p, 'Not mine', 10, true, null);
    fails := fails || coalesce('[D10e outsider wrote a note] ', '[sc_design_regression.sql:214 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_authorised' then fails := fails || coalesce('[D10e unexpected: ' || sqlerrm || '] ', '[sc_design_regression.sql:215 failure (message had a NULL part)]'); end if; end;
  select count(*) into v_n from public.sc_shift_reviews;
  if v_n <> 0 then fails := fails || coalesce('[D10f outsider reads review table] ', '[sc_design_regression.sql:217 failure (message had a NULL part)]'); end if;

  perform set_config('role', 'postgres', true);
  reset role;

  if fails is distinct from '' then
    raise exception 'SC DESIGN REGRESSION FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'sc design regression: all checks passed';
end $$;

rollback;

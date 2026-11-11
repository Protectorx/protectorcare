-- E2E bug #2 regression (20261019130000_subcontractor_owner_provider_routing.sql).
-- An approved care-provider subcontractor's owner landed on /entity (PM/SC partner portal) instead of
-- /provider-portal (its PRTCAS-managed space, BR-1): they kept the applicant-stage 'partner' role next to
-- 'provider', and the app checked 'partner' first. Approval and invite-entity-member now leave such an
-- owner with 'provider' only, while plan-management / support-coordination members (and applicants still
-- onboarding) keep 'partner'.

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_p uuid; v_mgr uuid; v_owner uuid; v_admin2 uuid; v_member uuid; v_pm_user uuid; v_sc_user uuid; v_dual uuid; v_stranger uuid;
  v_e uuid; v_pm uuid; v_sc uuid; v_prov uuid; v_s text; v_n int; v_b boolean;
  fails text := '';
  has_role_ text;
begin
  -- ---- fixtures ------------------------------------------------------------------------------------
  insert into public.tenants (name, slug, plan) values ('E2E2 PRTCAS', 'e2e2p-' || substr(md5(random()::text),1,8), 'business') returning id into v_p;
  update public.tenants set is_platform = false where is_platform and id <> v_p;
  update public.tenants set is_platform = true where id = v_p;

  v_mgr := gen_random_uuid(); v_owner := gen_random_uuid(); v_admin2 := gen_random_uuid(); v_member := gen_random_uuid();
  v_pm_user := gen_random_uuid(); v_sc_user := gen_random_uuid(); v_dual := gen_random_uuid(); v_stranger := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 'e2e2-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'
    from unnest(array[v_mgr, v_owner, v_admin2, v_member, v_pm_user, v_sc_user, v_dual, v_stranger]) u;
  insert into public.profiles (id, full_name) values (v_owner, 'Sunny Owner'), (v_admin2, 'Second Admin'), (v_member, 'Plain Member'),
    (v_pm_user, 'Priya PM'), (v_sc_user, 'Sid SC'), (v_dual, 'Dana Dual'), (v_stranger, 'Not A Member')
    on conflict (id) do update set tenant_id = null, full_name = excluded.full_name;
  insert into public.profiles (id, tenant_id, full_name) values (v_mgr, v_p, 'PRTCAS Manager')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role) values (v_mgr, 'manager') on conflict do nothing;

  -- A care-provider subcontractor and two PM / SC firms, all held by PRTCAS (as register-business-entity does).
  insert into public.business_entities (tenant_id, entity_type, legal_name, status) values (v_p, 'provider', 'Sunny Supports Pty Ltd', 'active') returning id into v_e;
  insert into public.business_entities (tenant_id, entity_type, legal_name, ndis_registration_id, status, onboarding_status)
    values (v_p, 'plan_management', 'Priya Plan Co', '4050011111', 'active', 'active') returning id into v_pm;
  insert into public.business_entities (tenant_id, entity_type, legal_name, ndis_registration_id, status, onboarding_status)
    values (v_p, 'support_coordination', 'Sid Coordination Co', '4050022222', 'active', 'active') returning id into v_sc;

  -- Applicant stage: register-business-entity links the contact as owner and grants 'partner'.
  insert into public.business_entity_members (entity_id, user_id, role, active) values
    (v_e, v_owner, 'owner', true), (v_e, v_dual, 'admin', true), (v_pm, v_pm_user, 'owner', true), (v_sc, v_sc_user, 'member', true),
    (v_pm, v_dual, 'member', true);
  insert into public.user_roles (user_id, role) values (v_owner, 'partner'), (v_dual, 'partner') on conflict do nothing;

  -- ---- R1: before approval, invite-entity-member keeps the applicant on the entity portal -------------
  select public.grant_entity_member_access(v_e, v_owner) into v_s;
  if v_s is distinct from 'partner' then fails := fails || coalesce('[R1 pre-approval applicant got ' || coalesce(v_s, 'null') || '] ', '[subcontractor_owner_routing_regression.sql:50 failure (message had a NULL part)]'); end if;
  if not exists (select 1 from public.user_roles where user_id = v_owner and role = 'partner') then fails := fails || coalesce('[R1b applicant lost partner before approval] ', '[subcontractor_owner_routing_regression.sql:51 failure (message had a NULL part)]'); end if;
  if exists (select 1 from public.user_roles where user_id = v_owner and role = 'provider') then fails := fails || coalesce('[R1c applicant got provider before approval] ', '[subcontractor_owner_routing_regression.sql:52 failure (message had a NULL part)]'); end if;

  -- ---- R2: PM / SC firm members always get 'partner' (own portal at /entity) -------------------------
  select public.grant_entity_member_access(v_pm, v_pm_user) into v_s;
  if v_s is distinct from 'partner' then fails := fails || coalesce('[R2 PM owner got ' || coalesce(v_s, 'null') || '] ', '[subcontractor_owner_routing_regression.sql:56 failure (message had a NULL part)]'); end if;
  select public.grant_entity_member_access(v_sc, v_sc_user) into v_s;
  if v_s is distinct from 'partner' then fails := fails || coalesce('[R2b SC member got ' || coalesce(v_s, 'null') || '] ', '[subcontractor_owner_routing_regression.sql:58 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.user_roles where user_id in (v_pm_user, v_sc_user) and role = 'partner';
  if v_n <> 2 then fails := fails || coalesce('[R2c PM/SC members without partner (' || v_n || ')] ', '[subcontractor_owner_routing_regression.sql:60 failure (message had a NULL part)]'); end if;
  if exists (select 1 from public.user_roles where user_id in (v_pm_user, v_sc_user) and role = 'provider') then fails := fails || coalesce('[R2d PM/SC member got provider] ', '[subcontractor_owner_routing_regression.sql:61 failure (message had a NULL part)]'); end if;

  -- ---- R3: PRTCAS approves the subcontractor → its owner holds 'provider' only ----------------------
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  perform public.record_onboarding_review(v_e, 'approve', null);
  perform set_config('role', 'postgres', true); reset role;
  select provider_id into v_prov from public.business_entities where id = v_e;
  select (space_activated_at is not null)::text || '|' || onboarding_status || '|' || (own_tenant_id is null)::text into v_s from public.business_entities where id = v_e;
  if v_s is distinct from 'true|active|true' then fails := fails || coalesce('[R3 approval did not open the space: ' || coalesce(v_s, 'null') || '] ', '[subcontractor_owner_routing_regression.sql:70 failure (message had a NULL part)]'); end if;
  if not exists (select 1 from public.user_roles where user_id = v_owner and role = 'provider') then fails := fails || coalesce('[R3b approved owner has no provider role] ', '[subcontractor_owner_routing_regression.sql:71 failure (message had a NULL part)]'); end if;
  if exists (select 1 from public.user_roles where user_id = v_owner and role = 'partner') then fails := fails || coalesce('[R3c approved owner still holds partner → /entity] ', '[subcontractor_owner_routing_regression.sql:72 failure (message had a NULL part)]'); end if;
  if not exists (select 1 from ndis.provider_users where user_id = v_owner and provider_id = v_prov) then fails := fails || coalesce('[R3d owner not linked to the provider] ', '[subcontractor_owner_routing_regression.sql:73 failure (message had a NULL part)]'); end if;
  select link into v_s from public.notifications where user_id = v_owner and type = 'onboarding_review' order by created_at desc limit 1;
  if v_s is distinct from '/provider-portal' then fails := fails || coalesce('[R3e approval notice links ' || coalesce(v_s, 'null') || '] ', '[subcontractor_owner_routing_regression.sql:75 failure (message had a NULL part)]'); end if;

  -- ---- R4: someone who is ALSO a PM firm member keeps 'partner' (needed for that portal) -------------
  if not exists (select 1 from public.user_roles where user_id = v_dual and role = 'provider') then fails := fails || coalesce('[R4 dual admin has no provider role] ', '[subcontractor_owner_routing_regression.sql:78 failure (message had a NULL part)]'); end if;
  if not exists (select 1 from public.user_roles where user_id = v_dual and role = 'partner') then fails := fails || coalesce('[R4b dual admin lost partner although a PM member] ', '[subcontractor_owner_routing_regression.sql:79 failure (message had a NULL part)]'); end if;
  -- PM / SC members were not touched by the subcontractor's approval.
  select count(*) into v_n from public.user_roles where user_id in (v_pm_user, v_sc_user) and role = 'partner';
  if v_n <> 2 then fails := fails || coalesce('[R4c approval touched PM/SC partners (' || v_n || ')] ', '[subcontractor_owner_routing_regression.sql:82 failure (message had a NULL part)]'); end if;

  -- ---- R5: invite-entity-member into an APPROVED subcontractor: admin → provider, never partner -------
  insert into public.business_entity_members (entity_id, user_id, role, active) values (v_e, v_admin2, 'admin', true);
  select public.grant_entity_member_access(v_e, v_admin2) into v_s;
  if v_s is distinct from 'provider' then fails := fails || coalesce('[R5 approved-subcontractor admin got ' || coalesce(v_s, 'null') || '] ', '[subcontractor_owner_routing_regression.sql:87 failure (message had a NULL part)]'); end if;
  if not exists (select 1 from ndis.provider_users where user_id = v_admin2 and provider_id = v_prov) then fails := fails || coalesce('[R5b admin not linked to the provider] ', '[subcontractor_owner_routing_regression.sql:88 failure (message had a NULL part)]'); end if;
  if not exists (select 1 from public.user_roles where user_id = v_admin2 and role = 'provider') then fails := fails || coalesce('[R5c admin has no provider role] ', '[subcontractor_owner_routing_regression.sql:89 failure (message had a NULL part)]'); end if;
  if exists (select 1 from public.user_roles where user_id = v_admin2 and role = 'partner') then fails := fails || coalesce('[R5d admin was given partner] ', '[subcontractor_owner_routing_regression.sql:90 failure (message had a NULL part)]'); end if;
  -- Idempotent: a second invite of the same admin changes nothing.
  select public.grant_entity_member_access(v_e, v_admin2) into v_s;
  select count(*) into v_n from ndis.provider_users where user_id = v_admin2 and provider_id = v_prov;
  if v_s is distinct from 'provider' or v_n <> 1 then fails := fails || coalesce('[R5e re-invite not idempotent: ' || coalesce(v_s, 'null') || '/' || v_n || '] ', '[subcontractor_owner_routing_regression.sql:94 failure (message had a NULL part)]'); end if;
  -- A plain member of the subcontractor has no space access (owner/admin only) and keeps the entity portal.
  insert into public.business_entity_members (entity_id, user_id, role, active) values (v_e, v_member, 'member', true);
  select public.grant_entity_member_access(v_e, v_member) into v_s;
  if v_s is distinct from 'partner' then fails := fails || coalesce('[R5f plain member got ' || coalesce(v_s, 'null') || '] ', '[subcontractor_owner_routing_regression.sql:98 failure (message had a NULL part)]'); end if;

  -- ---- R6: a login approved before this fix (both roles) is corrected; nobody is left without a role ---
  insert into public.user_roles (user_id, role) values (v_owner, 'partner') on conflict do nothing;
  select public._sync_partner_role(v_owner) into v_b;
  if v_b is distinct from true or exists (select 1 from public.user_roles where user_id = v_owner and role = 'partner') then fails := fails || coalesce('[R6 legacy both-roles owner not corrected] ', '[subcontractor_owner_routing_regression.sql:103 failure (message had a NULL part)]'); end if;
  -- never strips 'partner' from someone with no provider portal to go to
  select public._sync_partner_role(v_pm_user) into v_b;
  if v_b is distinct from false or not exists (select 1 from public.user_roles where user_id = v_pm_user and role = 'partner') then fails := fails || coalesce('[R6b PM member stripped of partner] ', '[subcontractor_owner_routing_regression.sql:106 failure (message had a NULL part)]'); end if;
  select public._sync_partner_role(v_member) into v_b;
  if v_b is distinct from false or not exists (select 1 from public.user_roles where user_id = v_member and role = 'partner') then fails := fails || coalesce('[R6c plain member stripped of partner] ', '[subcontractor_owner_routing_regression.sql:108 failure (message had a NULL part)]'); end if;
  select public._sync_partner_role(null) into v_b;
  if v_b is distinct from false then fails := fails || coalesce('[R6d null user] ', '[subcontractor_owner_routing_regression.sql:110 failure (message had a NULL part)]'); end if;

  -- ---- R7: refusals ---------------------------------------------------------------------------------
  begin
    perform public.grant_entity_member_access(v_e, v_stranger);
    fails := fails || coalesce('[R7 non-member granted access] ', '[subcontractor_owner_routing_regression.sql:115 failure (message had a NULL part)]');
  exception when others then if sqlerrm not like 'not_an_active_member%' then fails := fails || coalesce('[R7 unexpected: ' || sqlerrm || '] ', '[subcontractor_owner_routing_regression.sql:116 failure (message had a NULL part)]'); end if; end;
  begin
    perform public.grant_entity_member_access(gen_random_uuid(), v_owner);
    fails := fails || coalesce('[R7b unknown entity accepted] ', '[subcontractor_owner_routing_regression.sql:119 failure (message had a NULL part)]');
  exception when others then if sqlerrm not like 'entity_not_found%' then fails := fails || coalesce('[R7b unexpected: ' || sqlerrm || '] ', '[subcontractor_owner_routing_regression.sql:120 failure (message had a NULL part)]'); end if; end;

  -- ---- R8: privileges, volatility, search_path, auditor gate ------------------------------------------
  foreach has_role_ in array array['anon', 'authenticated'] loop
    if has_function_privilege(has_role_, 'public.grant_entity_member_access(uuid, uuid)', 'execute') then fails := fails || coalesce('[R8 ' || has_role_ || ' can call grant_entity_member_access] ', '[subcontractor_owner_routing_regression.sql:124 failure (message had a NULL part)]'); end if;
    if has_function_privilege(has_role_, 'public._sync_partner_role(uuid)', 'execute') then fails := fails || coalesce('[R8b ' || has_role_ || ' can call _sync_partner_role] ', '[subcontractor_owner_routing_regression.sql:125 failure (message had a NULL part)]'); end if;
    if has_function_privilege(has_role_, 'public._entity_member_needs_partner(uuid)', 'execute') then fails := fails || coalesce('[R8c ' || has_role_ || ' can call _entity_member_needs_partner] ', '[subcontractor_owner_routing_regression.sql:126 failure (message had a NULL part)]'); end if;
  end loop;
  if not has_function_privilege('service_role', 'public.grant_entity_member_access(uuid, uuid)', 'execute') then fails := fails || coalesce('[R8d service_role cannot call grant_entity_member_access] ', '[subcontractor_owner_routing_regression.sql:128 failure (message had a NULL part)]'); end if;
  if has_function_privilege('anon', 'public.record_onboarding_review(uuid, text, text)', 'execute') then fails := fails || coalesce('[R8e anon can call record_onboarding_review] ', '[subcontractor_owner_routing_regression.sql:129 failure (message had a NULL part)]'); end if;
  if not has_function_privilege('authenticated', 'public.record_onboarding_review(uuid, text, text)', 'execute') then fails := fails || coalesce('[R8f authenticated lost record_onboarding_review] ', '[subcontractor_owner_routing_regression.sql:130 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
   where ns.nspname = 'public' and p.proname in ('grant_entity_member_access', '_sync_partner_role', 'record_onboarding_review') and p.provolatile <> 'v';
  if v_n <> 0 then fails := fails || coalesce('[R8g ' || v_n || ' writing functions not VOLATILE] ', '[subcontractor_owner_routing_regression.sql:133 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
   where ns.nspname = 'public' and p.prosecdef
     and p.proname in ('grant_entity_member_access', '_sync_partner_role', '_entity_member_needs_partner', 'record_onboarding_review')
     and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%');
  if v_n <> 0 then fails := fails || coalesce('[R8h ' || v_n || ' definer functions without a pinned search_path] ', '[subcontractor_owner_routing_regression.sql:138 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public._tables_missing_auditor_write_trigger();
  if v_n <> 0 then fails := fails || coalesce('[R8i ' || v_n || ' tables missing the auditor write block] ', '[subcontractor_owner_routing_regression.sql:140 failure (message had a NULL part)]'); end if;

  if fails is distinct from '' then raise exception 'SUBCONTRACTOR OWNER ROUTING (E2E #2) REGRESSION FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>'); end if;
  raise notice 'subcontractor owner routing (E2E #2) regression: all checks passed';
end $$;

rollback;

-- BR-1 regression (20261002020600_subcontractor_unregistered_prtcas_only.sql, docs/business-rules.md).
-- Care-provider subcontractors are non-registered and operate under PRTCAS. Owner refinements covered:
-- any organisation may add one (held by PRTCAS, referrer recorded), no care until approved, register hard
-- stop, the 30-day transition out, and in-house coordination unlocking at 5 onboarded clients.
-- Owner decision 2: an approved subcontractor works in a PRTCAS-managed SPACE (no own tenant); a tenant is
-- created only at the end of the exit. Legacy own-tenant workspaces (built directly here) stay pinned.
-- Plan-management / support-coordination firms (own portal, own registration) must be untouched.

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_p uuid; v_o uuid; v_r uuid; v_fresh uuid; v_plain uuid;
  v_owner uuid; v_owner2 uuid; v_reg_admin uuid; v_mgr uuid; v_ref uuid; v_cli_user uuid; v_plain_admin uuid;
  v_e uuid; v_e2 uuid; v_e3 uuid; v_e4 uuid; v_pm uuid; v_sc uuid; v_ws uuid; v_prov uuid; v_prov2 uuid;
  v_c1 uuid; v_mirror uuid; v_tr uuid; v_ends timestamptz; v_cl uuid[] := '{}'; v_cid uuid; v_plain_client uuid;
  v_n int; v_s text; v_j jsonb; i int; r record; v_claims text;
  v_x uuid; v_wk uuid; v_wk2 uuid; v_leg_owner uuid; v_e5 uuid; v_leg uuid; v_ws2 uuid; v_sh uuid; v_tenants int; v_w2 uuid; v_wx uuid;
  v_cody uuid; v_sh5 uuid; v_sam uuid; v_sam_emp uuid; v_sh6 uuid; v_run uuid; v_prtcas_emp uuid; v_claim uuid; v_inv uuid; v_rem uuid; v_cli2 uuid; v_th uuid; v_fam uuid; v_asg uuid; v_cp uuid; v_goal uuid; v_sup uuid; v_prov4 uuid;
  fails text := '';
begin
  -- ---- fixtures ------------------------------------------------------------------------------------
  insert into public.tenants (name, slug, plan) values ('BR1 PRTCAS', 'br1p-' || substr(md5(random()::text),1,8), 'business') returning id into v_p;
  update public.tenants set is_platform = false where is_platform and id <> v_p;
  update public.tenants set is_platform = true where id = v_p;
  -- SEC6 (20261226060300): payroll's rows need payroll switched on; the platform organisation runs PRTCAS payroll.
  insert into public.tenant_modules (tenant_id, module_id, is_enabled) values (v_p, 'payroll', true)
  on conflict (tenant_id, module_id) do update set is_enabled = true;
  insert into public.tenants (name, slug, plan) values ('BR1 Referrer Co', 'br1o-' || substr(md5(random()::text),1,8), 'starter') returning id into v_o;
  insert into public.tenants (name, slug, plan) values ('BR1 Registered Co', 'br1r-' || substr(md5(random()::text),1,8), 'starter') returning id into v_r;
  insert into public.tenants (name, slug, plan) values ('BR1 Plain Co', 'br1n-' || substr(md5(random()::text),1,8), 'starter') returning id into v_plain;
  -- Existing organisations: they pre-date this transaction (not a freshly minted workspace).
  update public.tenants set created_at = now() - interval '30 days' where id in (v_o, v_r, v_plain);
  insert into public.tenant_registrations (tenant_id, program, status, registration_number, verified_at)
  values (v_r, 'ndis', 'registered', '4050077777', now());

  v_owner := gen_random_uuid(); v_owner2 := gen_random_uuid(); v_reg_admin := gen_random_uuid(); v_mgr := gen_random_uuid();
  v_ref := gen_random_uuid(); v_cli_user := gen_random_uuid(); v_plain_admin := gen_random_uuid();
  v_x := gen_random_uuid(); v_wk := gen_random_uuid(); v_wk2 := gen_random_uuid(); v_leg_owner := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 'br1-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'
    from unnest(array[v_owner, v_owner2, v_reg_admin, v_mgr, v_ref, v_cli_user, v_plain_admin, v_x, v_wk, v_wk2, v_leg_owner]) u;
  insert into public.profiles (id, full_name) values (v_owner, 'Sub Owner'), (v_owner2, 'Sub Owner Two'), (v_cli_user, 'Pat Participant'),
    (v_x, 'Other Sub Owner'), (v_wk, 'Wendy Worker'), (v_wk2, 'Cody Coordinator'), (v_leg_owner, 'Legacy Owner')
    on conflict (id) do update set tenant_id = null, full_name = excluded.full_name;
  insert into public.profiles (id, tenant_id, full_name) values
    (v_reg_admin, v_r, 'Registered Admin'), (v_mgr, v_p, 'PRTCAS Manager'), (v_ref, v_o, 'Referrer Admin'), (v_plain_admin, v_plain, 'Plain Admin')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role) values
    (v_reg_admin, 'company_admin'), (v_mgr, 'manager'), (v_ref, 'company_admin'), (v_cli_user, 'client'), (v_plain_admin, 'company_admin')
    on conflict do nothing;
  insert into public.clients (tenant_id, name, segment, status, user_id) values (v_p, 'Pat Participant', 'ndis', 'active', v_cli_user) returning id into v_c1;

  -- ---- S1: any organisation can add a subcontractor; PRTCAS holds it; the referrer is recorded --------
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_ref, 'role', 'authenticated')::text, true);
  v_e := public.refer_provider_subcontractor('GreenLeaf Pty Ltd', null, 'owner@greenleaf.example', 'GreenLeaf Gardens');
  perform set_config('role', 'postgres', true); reset role;
  select tenant_id::text || '|' || coalesce(referred_by_tenant_id::text, '-') || '|' || status into v_s from public.business_entities where id = v_e;
  if v_s is distinct from v_p::text || '|' || v_o::text || '|invited' then fails := fails || coalesce('[S1 referral not held by PRTCAS with referrer: ' || coalesce(v_s,'null') || '] ', '[subcontractor_rule_regression.sql:58 failure (message had a NULL part)]'); end if;
  -- a direct insert under another organisation is allocated to PRTCAS, keeping who added it
  insert into public.business_entities (tenant_id, entity_type, legal_name) values (v_o, 'provider', 'Direct Add Pty Ltd') returning id into v_e4;
  select tenant_id::text || '|' || coalesce(referred_by_tenant_id::text, '-') into v_s from public.business_entities where id = v_e4;
  if v_s is distinct from v_p::text || '|' || v_o::text then fails := fails || coalesce('[S1b direct add not allocated to PRTCAS: ' || coalesce(v_s,'null') || '] ', '[subcontractor_rule_regression.sql:62 failure (message had a NULL part)]'); end if;

  -- ---- S2: a care-provider subcontractor never holds a registration; PM / SC untouched --------------
  begin
    insert into public.business_entities (tenant_id, entity_type, legal_name, ndis_registration_id) values (v_p, 'provider', 'Registered Pty Ltd', '4050012345');
    fails := fails || coalesce('[S2 registered care-provider subcontractor accepted] ', '[subcontractor_rule_regression.sql:67 failure (message had a NULL part)]');
  exception when others then if sqlerrm not like 'subcontractor_registered_provider%' then fails := fails || coalesce('[S2 unexpected: ' || sqlerrm || '] ', '[subcontractor_rule_regression.sql:68 failure (message had a NULL part)]'); end if; end;
  insert into public.business_entities (tenant_id, entity_type, legal_name, ndis_registration_id) values (v_o, 'plan_management', 'Own Portal PM', '4050012345') returning id into v_pm;
  insert into public.business_entities (tenant_id, entity_type, legal_name, ndis_registration_id) values (v_o, 'support_coordination', 'Own Portal SC', '4050054321') returning id into v_sc;
  select count(*) into v_n from public.business_entities
   where id in (v_pm, v_sc) and tenant_id = v_o and referred_by_tenant_id is null and ndis_registration_id is not null;
  if v_n <> 2 then fails := fails || coalesce('[S2b PM/SC firm was changed by BR-1 (' || v_n || ')] ', '[subcontractor_rule_regression.sql:73 failure (message had a NULL part)]'); end if;
  insert into public.business_entities (tenant_id, entity_type, legal_name, ndis_registration_id) values (v_p, 'provider', 'Blank Reg Pty Ltd', '  ') returning id into v_e2;
  select ndis_registration_id into v_s from public.business_entities where id = v_e2;
  if v_s is not null then fails := fails || coalesce('[S2c blank registration stored] ', '[subcontractor_rule_regression.sql:76 failure (message had a NULL part)]'); end if;

  -- ---- S3: a subcontractor can't be moved to another organisation ---------------------------------
  begin
    update public.business_entities set tenant_id = v_o where id = v_e;
    fails := fails || coalesce('[S3 subcontractor moved off PRTCAS] ', '[subcontractor_rule_regression.sql:81 failure (message had a NULL part)]');
  exception when others then if sqlerrm not like 'subcontractor_prtcas_only%' then fails := fails || coalesce('[S3 unexpected: ' || sqlerrm || '] ', '[subcontractor_rule_regression.sql:82 failure (message had a NULL part)]'); end if; end;

  -- ---- S4: no care services until onboarded and approved -------------------------------------------
  insert into ndis.providers (entity_name) values ('Unapproved') returning id into v_prov2;
  update public.business_entities set provider_id = v_prov2 where id = v_e2;
  begin
    insert into ndis.provider_allocations (provider_id, participant_id, status) values (v_prov2, v_c1, 'active');
    fails := fails || coalesce('[S4 unapproved subcontractor allocated a client] ', '[subcontractor_rule_regression.sql:89 failure (message had a NULL part)]');
  exception when others then if sqlerrm not like 'subcontractor_not_onboarded%' then fails := fails || coalesce('[S4 unexpected: ' || sqlerrm || '] ', '[subcontractor_rule_regression.sql:90 failure (message had a NULL part)]'); end if; end;
  begin
    insert into public.subcontractor_shift_claims (tenant_id, participant_id, entity_id, provider_id, shift_id, subcontractor_tenant_id, mirror_client_id)
    values (v_p, v_c1, v_e2, v_prov2, gen_random_uuid(), v_p, v_c1);
    fails := fails || coalesce('[S4b unapproved subcontractor staged a claim] ', '[subcontractor_rule_regression.sql:94 failure (message had a NULL part)]');
  exception when others then if sqlerrm not like 'subcontractor_not_onboarded%' then fails := fails || coalesce('[S4b unexpected: ' || sqlerrm || '] ', '[subcontractor_rule_regression.sql:95 failure (message had a NULL part)]'); end if; end;

  -- approval: PRTCAS approves → a PRTCAS-managed space, NO tenant (owner decision 2) → allocation allowed
  insert into public.business_entity_members (entity_id, user_id, role, active) values (v_e, v_owner, 'owner', true);
  select count(*) into v_tenants from public.tenants;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  perform public.record_onboarding_review(v_e, 'approve', null);
  perform set_config('role', 'postgres', true); reset role;
  select (own_tenant_id is null)::text || '|' || (space_activated_at is not null)::text || '|' || status into v_s from public.business_entities where id = v_e;
  if v_s is distinct from 'true|true|active' then fails := fails || coalesce('[S4c approval did not open a space without a tenant: ' || v_s || '] ', '[subcontractor_rule_regression.sql:105 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.tenants;
  if v_n <> v_tenants then fails := fails || coalesce('[S4d approval created a tenant] ', '[subcontractor_rule_regression.sql:107 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.profiles where id = v_owner and tenant_id is null;
  if v_n <> 1 then fails := fails || coalesce('[S4e space owner was moved into a tenant] ', '[subcontractor_rule_regression.sql:109 failure (message had a NULL part)]'); end if;
  if exists (select 1 from public.user_roles where user_id = v_owner and role = 'company_admin') then fails := fails || coalesce('[S4f space owner made company_admin] ', '[subcontractor_rule_regression.sql:110 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.notifications where user_id = v_ref and type = 'subcontractor_referral';
  if v_n < 1 then fails := fails || coalesce('[S4g referrer not told of the approval] ', '[subcontractor_rule_regression.sql:112 failure (message had a NULL part)]'); end if;
  begin
    perform public.provision_subcontractor_workspace(v_e);
    fails := fails || coalesce('[S4h a tenant was minted for a space subcontractor] ', '[subcontractor_rule_regression.sql:115 failure (message had a NULL part)]');
  exception when others then if sqlerrm not like 'subcontractor_space_no_tenant%' then fails := fails || coalesce('[S4h unexpected: ' || sqlerrm || '] ', '[subcontractor_rule_regression.sql:116 failure (message had a NULL part)]'); end if; end;
  select provider_id into v_prov from public.business_entities where id = v_e;
  insert into ndis.provider_allocations (provider_id, participant_id, status) values (v_prov, v_c1, 'active');

  -- ---- S5: the space is partitioned and isolated -----------------------------------------------------
  -- a second approved space (the directly added one), with its own owner
  insert into public.business_entity_members (entity_id, user_id, role, active) values (v_e4, v_x, 'owner', true);
  update public.business_entities set status = 'active', onboarding_status = 'active' where id = v_e4;
  perform public.activate_subcontractor_space(v_e4);
  insert into public.employees (tenant_id, full_name, email, user_id, subcontractor_entity_id, is_active)
  values (v_p, 'Wendy Worker', 'wendy@example.test', v_wk, v_e, true) returning id into v_w2;
  insert into public.employees (tenant_id, full_name, subcontractor_entity_id, is_active) values (v_p, 'Other Worker', v_e4, true) returning id into v_wx;
  -- From 1 January 2027 a platform worker needs a current clearance for NDIS supports (20261223235300). These workers
  -- hold one, so the rules tested here are the subcontractor ones whatever the date.
  -- PRTCAS's manager records them (record_screening_verification); the session is put back as it was.
  v_claims := current_setting('request.jwt.claims', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  perform public.record_screening_verification(v_w2, 'cleared', '1-BR1-WEN', null, current_date + 1800);
  perform public.record_screening_verification(v_wx, 'cleared', '1-BR1-OTH', null, current_date + 1800);
  perform set_config('request.jwt.claims', v_claims, true);
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, subcontractor_entity_id)
  values (v_p, v_c1, v_w2, current_date + 3, '09:00', '11:00', v_e) returning id into v_sh;
  begin
    insert into public.client_shifts (tenant_id, client_id, shift_date, start_time, end_time, subcontractor_entity_id) values (v_p, v_c1, current_date + 4, '09:00', '10:00', v_e4);
    fails := fails || coalesce('[S5 shift for a client not allocated to that subcontractor] ', '[subcontractor_rule_regression.sql:132 failure (message had a NULL part)]');
  exception when others then if sqlerrm not like 'subcontractor_space_partition%' and sqlerrm not like 'subcontractor_not_onboarded%' then fails := fails || coalesce('[S5 unexpected: ' || sqlerrm || '] ', '[subcontractor_rule_regression.sql:133 failure (message had a NULL part)]'); end if; end;
  begin
    insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, subcontractor_entity_id) values (v_p, v_c1, v_wx, current_date + 4, '09:00', '10:00', v_e);
    fails := fails || coalesce('[S5b another subcontractor''s worker rostered] ', '[subcontractor_rule_regression.sql:136 failure (message had a NULL part)]');
  exception when others then if sqlerrm not like 'subcontractor_space_partition%' then fails := fails || coalesce('[S5b unexpected: ' || sqlerrm || '] ', '[subcontractor_rule_regression.sql:137 failure (message had a NULL part)]'); end if; end;
  begin
    insert into public.employees (tenant_id, full_name, subcontractor_entity_id) values (v_o, 'Elsewhere Worker', v_e);
    fails := fails || coalesce('[S5c space row outside the PRTCAS tenant] ', '[subcontractor_rule_regression.sql:140 failure (message had a NULL part)]');
  exception when others then if sqlerrm not like 'subcontractor_space_partition%' then fails := fails || coalesce('[S5c unexpected: ' || sqlerrm || '] ', '[subcontractor_rule_regression.sql:141 failure (message had a NULL part)]'); end if; end;
  begin
    update public.employees set subcontractor_entity_id = v_e4 where id = v_w2;
    fails := fails || coalesce('[S5d worker moved between spaces] ', '[subcontractor_rule_regression.sql:144 failure (message had a NULL part)]');
  exception when others then if sqlerrm not like 'subcontractor_space_partition%' then fails := fails || coalesce('[S5d unexpected: ' || sqlerrm || '] ', '[subcontractor_rule_regression.sql:145 failure (message had a NULL part)]'); end if; end;
  -- what each space sees
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.get_my_space_clients() c where c.client_id = v_c1;
  if v_n <> 1 then fails := fails || coalesce('[S5e space cannot see its allocated client] ', '[subcontractor_rule_regression.sql:150 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.get_my_space_workers() w where w.id = v_w2;
  select count(*) + v_n * 100 into v_n from public.get_my_space_workers();
  if v_n <> 101 then fails := fails || coalesce('[S5f space worker list wrong (' || v_n || ', expected its 1 worker)] ', '[subcontractor_rule_regression.sql:153 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.employees;
  if v_n <> 0 then fails := fails || coalesce('[S5f2 space reads PRTCAS employee rows directly] ', '[subcontractor_rule_regression.sql:155 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.client_shifts;
  if v_n <> 1 then fails := fails || coalesce('[S5g space sees ' || v_n || ' shifts (expected its 1)] ', '[subcontractor_rule_regression.sql:157 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.clients;
  if v_n <> 0 then fails := fails || coalesce('[S5h space reads PRTCAS client rows directly] ', '[subcontractor_rule_regression.sql:159 failure (message had a NULL part)]'); end if;
  v_j := public.get_my_space();
  if (v_j->>'clients')::int is distinct from 1 or (v_j->>'workers')::int is distinct from 1 or (v_j->>'upcoming_shifts')::int is distinct from 1 then fails := fails || coalesce('[S5i space overview wrong: ' || v_j::text || '] ', '[subcontractor_rule_regression.sql:161 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_x, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.get_my_space_clients();
  if v_n <> 0 then fails := fails || coalesce('[S5j another space sees our clients] ', '[subcontractor_rule_regression.sql:164 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.get_my_space_workers() w where w.id = v_w2;
  if v_n <> 0 then fails := fails || coalesce('[S5k another space sees our worker] ', '[subcontractor_rule_regression.sql:166 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.get_my_space_shifts(null);
  if v_n <> 0 then fails := fails || coalesce('[S5l another space sees our shifts] ', '[subcontractor_rule_regression.sql:168 failure (message had a NULL part)]'); end if;
  -- the worker sees their own row and shift, nobody else's
  perform set_config('request.jwt.claims', json_build_object('sub', v_wk, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.client_shifts where id = v_sh;
  if v_n <> 1 then fails := fails || coalesce('[S5m worker cannot see own shift] ', '[subcontractor_rule_regression.sql:172 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.get_my_space_workers() w where w.id = v_wx;
  if v_n <> 0 then fails := fails || coalesce('[S5n worker sees another space''s worker] ', '[subcontractor_rule_regression.sql:174 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.client_shifts;
  if v_n <> 1 then fails := fails || coalesce('[S5o worker sees ' || v_n || ' shifts (expected own 1)] ', '[subcontractor_rule_regression.sql:176 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'postgres', true); reset role;

  -- ---- S5x: a legacy own-tenant workspace (pre-space) stays pinned unregistered under PRTCAS ---------
  insert into public.tenants (name, slug, plan) values ('BR1 legacy ws', 'br1l-' || substr(md5(random()::text),1,8), 'starter') returning id into v_ws;
  insert into public.business_entities (tenant_id, entity_type, legal_name, status, own_tenant_id) values (v_p, 'provider', 'Legacy Sub Pty Ltd', 'active', v_ws) returning id into v_leg;
  update public.profiles set tenant_id = v_ws where id = v_leg_owner;
  insert into public.user_roles (user_id, role) values (v_leg_owner, 'company_admin') on conflict do nothing;
  insert into public.business_entity_members (entity_id, user_id, role, active) values (v_leg, v_leg_owner, 'owner', true);
  select count(*) into v_n from public.tenant_registrations
   where tenant_id = v_ws and status = 'unregistered' and umbrella_tenant_id = v_p and registration_number is null;
  if v_n <> 2 then fails := fails || coalesce('[S5x legacy workspace not declared unregistered under PRTCAS (' || v_n || ')] ', '[subcontractor_rule_regression.sql:187 failure (message had a NULL part)]'); end if;
  insert into public.tenants (name, slug, plan) values ('BR1 fresh', 'br1f-' || substr(md5(random()::text),1,8), 'starter') returning id into v_fresh;
  begin
    update public.business_entities set own_tenant_id = v_fresh where id = v_leg;
    fails := fails || coalesce('[S5x-b workspace re-pointed] ', '[subcontractor_rule_regression.sql:191 failure (message had a NULL part)]');
  exception when others then if sqlerrm not like 'subcontractor_workspace_locked%' then fails := fails || coalesce('[S5x-b unexpected: ' || sqlerrm || '] ', '[subcontractor_rule_regression.sql:192 failure (message had a NULL part)]'); end if; end;
  begin
    insert into public.business_entities (tenant_id, entity_type, legal_name, own_tenant_id) values (v_p, 'provider', 'Convert Me Pty Ltd', v_plain);
    fails := fails || coalesce('[S5x-c existing organisation converted into a subcontractor] ', '[subcontractor_rule_regression.sql:195 failure (message had a NULL part)]');
  exception when others then if sqlerrm not like 'subcontractor_workspace_locked%' then fails := fails || coalesce('[S5x-c unexpected: ' || sqlerrm || '] ', '[subcontractor_rule_regression.sql:196 failure (message had a NULL part)]'); end if; end;
  begin
    insert into public.business_entities (tenant_id, entity_type, legal_name, own_tenant_id) values (v_p, 'provider', 'Registered Co', v_r);
    fails := fails || coalesce('[S5x-d registered tenant made a subcontractor] ', '[subcontractor_rule_regression.sql:199 failure (message had a NULL part)]');
  exception when others then if sqlerrm not like 'subcontractor_registered_provider%' then fails := fails || coalesce('[S5x-d unexpected: ' || sqlerrm || '] ', '[subcontractor_rule_regression.sql:200 failure (message had a NULL part)]'); end if; end;
  begin
    insert into public.business_entities (tenant_id, entity_type, legal_name, own_tenant_id) values (v_p, 'provider', 'Self Pty Ltd', v_p);
    fails := fails || coalesce('[S5x-e PRTCAS tenant used as a workspace] ', '[subcontractor_rule_regression.sql:203 failure (message had a NULL part)]');
  exception when others then if sqlerrm not like 'subcontractor_workspace_locked%' then fails := fails || coalesce('[S5x-e unexpected: ' || sqlerrm || '] ', '[subcontractor_rule_regression.sql:204 failure (message had a NULL part)]'); end if; end;

  -- ---- S6: it can't declare itself registered or claim on its own ----------------------------------
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_leg_owner, 'role', 'authenticated')::text, true);
  begin
    perform public.set_tenant_registration('ndis', 'registered', '4050011111');
    fails := fails || coalesce('[S6 subcontractor self-declared registration] ', '[subcontractor_rule_regression.sql:211 failure (message had a NULL part)]');
  exception when others then if sqlerrm not like 'subcontractor_cannot_register%' then fails := fails || coalesce('[S6 unexpected: ' || sqlerrm || '] ', '[subcontractor_rule_regression.sql:212 failure (message had a NULL part)]'); end if; end;
  perform set_config('role', 'postgres', true); reset role;
  begin
    update public.tenant_registrations set status = 'registered', registration_number = '4050011111', verified_at = now() where tenant_id = v_ws and program = 'aged_care';
    fails := fails || coalesce('[S6b workspace registration flipped directly] ', '[subcontractor_rule_regression.sql:216 failure (message had a NULL part)]');
  exception when others then if sqlerrm not like 'subcontractor_cannot_register%' then fails := fails || coalesce('[S6b unexpected: ' || sqlerrm || '] ', '[subcontractor_rule_regression.sql:217 failure (message had a NULL part)]'); end if; end;
  if public.tenant_can_claim_directly(v_ws, 'ndis') or public.tenant_can_claim_directly(v_ws, 'aged_care') then
    fails := fails || coalesce('[S6c subcontractor workspace can claim directly] ', '[subcontractor_rule_regression.sql:219 failure (message had a NULL part)]');
  end if;
  -- a space has no tenant to declare on at all
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
  begin
    perform public.set_tenant_registration('ndis', 'registered', '4050011111');
    fails := fails || coalesce('[S6c2 space owner declared a registration] ', '[subcontractor_rule_regression.sql:226 failure (message had a NULL part)]');
  exception when others then null; end;
  perform set_config('role', 'postgres', true); reset role;
  begin
    update ndis.providers set ndis_registration_status = 'Registered' where id = v_prov;
    fails := fails || coalesce('[S6d subcontractor provider record marked registered] ', '[subcontractor_rule_regression.sql:231 failure (message had a NULL part)]');
  exception when others then if sqlerrm not like 'subcontractor_registered_provider%' then fails := fails || coalesce('[S6d unexpected: ' || sqlerrm || '] ', '[subcontractor_rule_regression.sql:232 failure (message had a NULL part)]'); end if; end;
  begin
    insert into public.business_entity_members (entity_id, user_id, role, active) values (v_e, v_reg_admin, 'admin', true);
    fails := fails || coalesce('[S6e registered provider admin made a subcontractor admin] ', '[subcontractor_rule_regression.sql:235 failure (message had a NULL part)]');
  exception when others then if sqlerrm not like 'subcontractor_registered_provider%' then fails := fails || coalesce('[S6e unexpected: ' || sqlerrm || '] ', '[subcontractor_rule_regression.sql:236 failure (message had a NULL part)]'); end if; end;

  -- ---- S7: onboarding refuses a registration and no longer requires one ----------------------------
  insert into public.business_entities (tenant_id, entity_type, legal_name, status, onboarding_status)
  values (v_p, 'provider', 'Sunrise Supports Pty Ltd', 'invited', 'onboarding') returning id into v_e3;
  insert into public.business_entity_members (entity_id, user_id, role, active) values (v_e3, v_owner2, 'owner', true);
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_owner2, 'role', 'authenticated')::text, true);
  begin
    perform public.update_my_onboarding(v_e3, '{"ndis_registration_id":"4050012345"}'::jsonb);
    fails := fails || coalesce('[S7 onboarding stored a registration] ', '[subcontractor_rule_regression.sql:246 failure (message had a NULL part)]');
  exception when others then if sqlerrm not like 'subcontractor_registered_provider%' then fails := fails || coalesce('[S7 unexpected: ' || sqlerrm || '] ', '[subcontractor_rule_regression.sql:247 failure (message had a NULL part)]'); end if; end;
  perform public.update_my_onboarding(v_e3, jsonb_build_object(
    'abn', '51824753556', 'registered_address', '1 Test St', 'contact_email', 'owner@example.test',
    'bank_account_name', 'Sunrise', 'bank_bsb', '062000', 'bank_account_number', '12345678'));
  perform set_config('role', 'postgres', true); reset role;
  for r in select doc_type from public.subcontractor_requirements where entity_type = 'provider' and is_required loop
    insert into public.business_entity_documents (entity_id, tenant_id, doc_type, file_path, expires_at)
    values (v_e3, v_p, r.doc_type, 'br1/' || r.doc_type || '.pdf', current_date + 365);
  end loop;
  select onboarding_status into v_s from public.business_entities where id = v_e3;
  if v_s is distinct from 'submitted' then fails := fails || coalesce('[S7b unregistered provider could not complete onboarding: ' || coalesce(v_s,'null') || '] ', '[subcontractor_rule_regression.sql:257 failure (message had a NULL part)]'); end if;

  -- ---- S8: register hard stop (NDIS by ABN, aged care by name, and re-checked at approval) ----------
  v_j := public.provider_register_screen('53004085616', 'Nobody Pty Ltd', null);
  if (v_j->'ndis'->>'register_loaded')::boolean or (v_j->'aged_care'->>'register_loaded')::boolean or (v_j->>'registered')::boolean then
    fails := fails || coalesce('[S8 empty registers reported as loaded or matched] ', '[subcontractor_rule_regression.sql:262 failure (message had a NULL part)]');
  end if;
  insert into public.provider_register (program, registration_number, legal_name, abn, status, source)
  values ('ndis', '4050088888', 'Harbour Registered Care Pty Ltd', '53 004 085 616', 'registered', 'BR1 test'),
         ('aged_care', 'AC-77', 'Late Find Pty Ltd', null, 'registered', 'BR1 test'),
         ('ndis', '4050099990', 'Lapsed Care Pty Ltd', '53004085648', 'revoked', 'BR1 test');
  begin
    insert into public.business_entities (tenant_id, entity_type, legal_name, abn) values (v_p, 'provider', 'Some Other Trading Name', '53004085616');
    fails := fails || coalesce('[S8b NDIS-registered ABN became a subcontractor] ', '[subcontractor_rule_regression.sql:270 failure (message had a NULL part)]');
  exception when others then if sqlerrm not like 'subcontractor_registered_provider: the NDIS provider register%' then fails := fails || coalesce('[S8b unexpected: ' || sqlerrm || '] ', '[subcontractor_rule_regression.sql:271 failure (message had a NULL part)]'); end if; end;
  begin
    insert into public.business_entities (tenant_id, entity_type, legal_name) values (v_p, 'provider', 'LATE FIND');
    fails := fails || coalesce('[S8c aged-care-registered name became a subcontractor] ', '[subcontractor_rule_regression.sql:274 failure (message had a NULL part)]');
  exception when others then if sqlerrm not like 'subcontractor_registered_provider: the aged care provider register%' then fails := fails || coalesce('[S8c unexpected: ' || sqlerrm || '] ', '[subcontractor_rule_regression.sql:275 failure (message had a NULL part)]'); end if; end;
  -- a revoked registration is not "registered"
  insert into public.business_entities (tenant_id, entity_type, legal_name, abn) values (v_p, 'provider', 'Lapsed Care Pty Ltd', '53004085648') returning id into v_e2;
  v_j := public.provider_register_screen(null, 'Harbour Registered Care', '4050088888');
  if not coalesce((v_j->>'registered')::boolean, false) or v_j->'ndis'->>'matched_on' is distinct from 'registration_number' then fails := fails || coalesce('[S8d screen did not match on number: ' || v_j::text || '] ', '[subcontractor_rule_regression.sql:279 failure (message had a NULL part)]'); end if;
  -- approval re-checks the register (registered after it applied)
  update public.provider_register set status = 'registered', effective_to = null where registration_number = '4050099990';
  begin
    update public.business_entities set status = 'active' where id = v_e2;
    fails := fails || coalesce('[S8e approved a business the register now lists] ', '[subcontractor_rule_regression.sql:284 failure (message had a NULL part)]');
  exception when others then if sqlerrm not like 'subcontractor_registered_provider%' then fails := fails || coalesce('[S8e unexpected: ' || sqlerrm || '] ', '[subcontractor_rule_regression.sql:285 failure (message had a NULL part)]'); end if; end;
  select count(*) into v_n from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
   where ns.nspname = 'public' and p.proname = 'provider_register_screen'
     and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'));
  if v_n <> 0 then fails := fails || coalesce('[S8f register screen callable by a client role] ', '[subcontractor_rule_regression.sql:289 failure (message had a NULL part)]'); end if;

  -- ---- S9: becoming registered → verify → choose a plan → 30 days' notice → own tenancy -------------
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
  v_j := public.subcontractor_declare_registration(v_e, 'ndis', '4050012121');   -- not on the register
  v_tr := (v_j->>'transition_id')::uuid;
  if v_j->>'status' is distinct from 'declared' then fails := fails || coalesce('[S9 unmatched declaration auto-verified] ', '[subcontractor_rule_regression.sql:296 failure (message had a NULL part)]'); end if;
  begin
    perform public.subcontractor_choose_plan(v_tr, 'professional');
    fails := fails || coalesce('[S9b plan chosen before verification] ', '[subcontractor_rule_regression.sql:299 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'registration_not_verified' then fails := fails || coalesce('[S9b unexpected: ' || sqlerrm || '] ', '[subcontractor_rule_regression.sql:300 failure (message had a NULL part)]'); end if; end;
  begin
    perform public.verify_subcontractor_transition(v_tr, true);
    fails := fails || coalesce('[S9c subcontractor verified its own registration] ', '[subcontractor_rule_regression.sql:303 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_authorised' then fails := fails || coalesce('[S9c unexpected: ' || sqlerrm || '] ', '[subcontractor_rule_regression.sql:304 failure (message had a NULL part)]'); end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  perform public.verify_subcontractor_transition(v_tr, true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
  v_ends := public.subcontractor_choose_plan(v_tr, 'professional');
  if v_ends::date is distinct from (now() + interval '30 days')::date then fails := fails || coalesce('[S9d notice is not 30 days] ', '[subcontractor_rule_regression.sql:309 failure (message had a NULL part)]'); end if;
  -- during notice: still a PRTCAS space with no tenant, so nothing to claim on
  perform set_config('role', 'postgres', true); reset role;
  select (own_tenant_id is null)::text into v_s from public.business_entities where id = v_e;
  if v_s is distinct from 'true' then fails := fails || coalesce('[S9f a tenant exists during the notice] ', '[subcontractor_rule_regression.sql:313 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.notifications where user_id = v_cli_user and type = 'subcontractor_transition';
  if v_n < 1 then fails := fails || coalesce('[S9g affected client not told] ', '[subcontractor_rule_regression.sql:315 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.notifications where user_id = v_ref and type = 'subcontractor_transition';
  if v_n < 1 then fails := fails || coalesce('[S9h referring organisation not told] ', '[subcontractor_rule_regression.sql:317 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.notifications where user_id = v_mgr and type = 'subcontractor_transition';
  if v_n < 1 then fails := fails || coalesce('[S9i PRTCAS not told] ', '[subcontractor_rule_regression.sql:319 failure (message had a NULL part)]'); end if;
  -- cancel path (withdraw during notice)
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
  perform public.cancel_subcontractor_transition(v_tr, 'Staying with PRTCAS for now');
  perform set_config('role', 'postgres', true); reset role;
  -- second attempt: the register lists the number → auto-verified
  insert into public.provider_register (program, registration_number, legal_name, status, source) values ('ndis', '4050012122', 'GreenLeaf Registered Entity', 'registered', 'BR1 test');
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
  v_j := public.subcontractor_declare_registration(v_e, 'ndis', '4050012122');
  v_tr := (v_j->>'transition_id')::uuid;
  if v_j->>'status' is distinct from 'verified' then fails := fails || coalesce('[S9j register match not auto-verified] ', '[subcontractor_rule_regression.sql:331 failure (message had a NULL part)]'); end if;
  perform public.subcontractor_choose_plan(v_tr, 'professional');
  perform set_config('role', 'postgres', true); reset role;
  if public.complete_due_subcontractor_transitions() <> 0 then fails := fails || coalesce('[S9k moved before the notice ended] ', '[subcontractor_rule_regression.sql:334 failure (message had a NULL part)]'); end if;
  update public.subcontractor_transitions set notice_started_at = now() - interval '31 days', notice_ends_at = now() - interval '1 day' where id = v_tr;
  if public.complete_due_subcontractor_transitions() <> 1 then fails := fails || coalesce('[S9l due transition not completed] ', '[subcontractor_rule_regression.sql:336 failure (message had a NULL part)]'); end if;
  select status || '|' || (exited_at is not null)::text || '|' || (own_tenant_id is not null)::text, own_tenant_id into v_s, v_ws2 from public.business_entities where id = v_e;
  if v_s is distinct from 'exited|true|true' then fails := fails || coalesce('[S9m subcontractor not closed with a new tenant: ' || v_s || '] ', '[subcontractor_rule_regression.sql:338 failure (message had a NULL part)]'); end if;
  if not coalesce(public.tenant_can_claim_directly(v_ws2, 'ndis'), false) then fails := fails || coalesce('[S9n own tenancy cannot claim under its registration] ', '[subcontractor_rule_regression.sql:339 failure (message had a NULL part)]'); end if;
  select umbrella_tenant_id::text into v_s from public.tenant_registrations where tenant_id = v_ws2 and program = 'ndis';
  if v_s is not null then fails := fails || coalesce('[S9o still under the PRTCAS umbrella] ', '[subcontractor_rule_regression.sql:341 failure (message had a NULL part)]'); end if;
  select plan::text into v_s from public.tenants where id = v_ws2;
  if v_s is distinct from 'professional' then fails := fails || coalesce('[S9p chosen plan not applied: ' || v_s || '] ', '[subcontractor_rule_regression.sql:343 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.profiles p join public.user_roles ur on ur.user_id = p.id and ur.role = 'company_admin'
   where p.id = v_owner and p.tenant_id = v_ws2;
  if v_n <> 1 then fails := fails || coalesce('[S9p2 owner not moved to the new tenant as company_admin] ', '[subcontractor_rule_regression.sql:346 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.employees where tenant_id = v_ws2 and user_id = v_wk and is_active;
  if v_n <> 1 then fails := fails || coalesce('[S9p3 worker not copied to the new tenant] ', '[subcontractor_rule_regression.sql:348 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.employees where id = v_w2 and is_active;
  if v_n <> 0 then fails := fails || coalesce('[S9p4 PRTCAS-held worker row still active] ', '[subcontractor_rule_regression.sql:350 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from ndis.provider_allocations where provider_id = v_prov and status = 'active';
  if v_n <> 0 then fails := fails || coalesce('[S9q PRTCAS allocations still active after exit] ', '[subcontractor_rule_regression.sql:352 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.clients where id = v_c1 and tenant_id = v_p;
  if v_n <> 1 then fails := fails || coalesce('[S9q2 client moved off PRTCAS] ', '[subcontractor_rule_regression.sql:354 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.clients where tenant_id = v_ws2;
  if v_n <> 0 then fails := fails || coalesce('[S9q3 clients copied to the leaving provider] ', '[subcontractor_rule_regression.sql:356 failure (message had a NULL part)]'); end if;
  select (employee_id is null and subcontractor_entity_id is null)::text into v_s from public.client_shifts where id = v_sh;
  if v_s is distinct from 'true' then fails := fails || coalesce('[S9q4 upcoming shift not released to PRTCAS] ', '[subcontractor_rule_regression.sql:358 failure (message had a NULL part)]'); end if;
  begin
    update public.business_entities set status = 'active' where id = v_e;
    fails := fails || coalesce('[S9r exited business reinstated as a subcontractor] ', '[subcontractor_rule_regression.sql:361 failure (message had a NULL part)]');
  exception when others then if sqlerrm not like 'subcontractor_exited%' then fails := fails || coalesce('[S9r unexpected: ' || sqlerrm || '] ', '[subcontractor_rule_regression.sql:362 failure (message had a NULL part)]'); end if; end;
  select count(*) into v_n from public.audit_logs where action in ('br1_transition_declared', 'br1_transition_verified', 'br1_transition_notice_started',
                                                                  'br1_transition_cancelled', 'br1_transition_completed');
  if v_n < 6 then fails := fails || coalesce('[S9s transition steps not all audit-logged (' || v_n || ')] ', '[subcontractor_rule_regression.sql:365 failure (message had a NULL part)]'); end if;

  -- ---- S10: in-house coordination unlocks at 5 clients the subcontractor onboarded -----------------
  -- An approved space with one of its workers (a would-be coordinator) in the PRTCAS tenant.
  insert into public.business_entities (tenant_id, entity_type, legal_name) values (v_p, 'provider', 'Coord Sub Pty Ltd') returning id into v_e5;
  delete from public.business_entity_members where entity_id = v_e3 and user_id = v_owner2;
  insert into public.business_entity_members (entity_id, user_id, role, active) values (v_e5, v_owner2, 'admin', true);
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  perform public.record_onboarding_review(v_e5, 'approve', null);
  perform set_config('role', 'postgres', true); reset role;
  select provider_id into v_prov from public.business_entities where id = v_e5;
  insert into public.employees (tenant_id, full_name, user_id, subcontractor_entity_id, is_active) values (v_p, 'Cody Coordinator', v_wk2, v_e5, true) returning id into v_cody;
  v_claims := current_setting('request.jwt.claims', true);   -- a current clearance, recorded by PRTCAS (see S5)
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  perform public.record_screening_verification(v_cody, 'cleared', '1-BR1-COD', null, current_date + 1800);
  perform set_config('request.jwt.claims', v_claims, true);
  insert into public.coordinator_designations (tenant_id, user_id) values (v_p, v_plain_admin) on conflict do nothing;   -- (not a space worker: unaffected)
  for i in 1..5 loop
    insert into public.clients (tenant_id, name, segment, status) values (v_p, 'Onboarded ' || i, 'ndis', 'active') returning id into v_cid;
    v_cl := v_cl || v_cid;
  end loop;
  insert into ndis.provider_allocations (provider_id, participant_id, status) values (v_prov, v_cl[1], 'active');
  -- the space onboards a client itself (Onboard client works without a tenant)
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_owner2, 'role', 'authenticated')::text, true);
  v_cid := public.submit_sub_client_onboarding('Onboarded via space', 'ndis', 'Personal care');
  perform set_config('role', 'postgres', true); reset role;
  select count(*) into v_n from public.sub_client_onboarding_requests where id = v_cid and entity_id = v_e5 and tenant_id = v_p;
  if v_n <> 1 then fails := fails || coalesce('[S10a space could not onboard a client] ', '[subcontractor_rule_regression.sql:390 failure (message had a NULL part)]'); end if;
  -- 4 activated + 1 still submitted = 4 onboarded
  for i in 1..5 loop
    insert into public.sub_client_onboarding_requests (entity_id, tenant_id, client_name, funding, service, created_by, status, client_id)
    values (v_e5, v_p, 'Onboarded ' || i, 'ndis', 'Personal care', v_owner2, case when i <= 4 then 'activated' else 'submitted' end, case when i <= 4 then v_cl[i] end);
  end loop;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_owner2, 'role', 'authenticated')::text, true);
  v_j := public.subcontractor_coordination_status(v_e5);
  if (v_j->>'onboarded_clients')::int is distinct from 4 or (v_j->>'unlocked')::boolean then fails := fails || coalesce('[S10 progress wrong below 5: ' || v_j::text || '] ', '[subcontractor_rule_regression.sql:399 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'postgres', true); reset role;
  begin
    insert into public.coordinator_assignments (tenant_id, user_id, client_id) values (v_p, v_wk2, v_cl[1]);
    fails := fails || coalesce('[S10b in-house coordination before 5 onboarded clients] ', '[subcontractor_rule_regression.sql:403 failure (message had a NULL part)]');
  exception when others then if sqlerrm not like 'subcontractor_coordination_locked%' then fails := fails || coalesce('[S10b unexpected: ' || sqlerrm || '] ', '[subcontractor_rule_regression.sql:404 failure (message had a NULL part)]'); end if; end;
  update public.sub_client_onboarding_requests set status = 'activated', client_id = v_cl[5] where entity_id = v_e5 and status = 'submitted' and client_name = 'Onboarded 5';
  insert into public.coordinator_assignments (tenant_id, user_id, client_id) values (v_p, v_wk2, v_cl[1]);
  select count(*) into v_n from public.coordinator_assignments where user_id = v_wk2 and ended_at is null;
  if v_n <> 1 then fails := fails || coalesce('[S10c coordination not allowed at 5] ', '[subcontractor_rule_regression.sql:408 failure (message had a NULL part)]'); end if;
  -- drops back below 5: the running assignment continues, nothing new (owner decision 1)
  update public.clients set status = 'inactive' where id = v_cl[2];
  select count(*) into v_n from public.coordinator_assignments where user_id = v_wk2 and ended_at is null;
  if v_n <> 1 then fails := fails || coalesce('[S10d existing assignment stopped when the count dropped] ', '[subcontractor_rule_regression.sql:412 failure (message had a NULL part)]'); end if;
  begin
    insert into public.coordinator_assignments (tenant_id, user_id, client_id, program_type) values (v_p, v_wk2, v_cl[1], 'hcp');
    fails := fails || coalesce('[S10e new coordination after the count dropped below 5] ', '[subcontractor_rule_regression.sql:415 failure (message had a NULL part)]');
  exception when others then if sqlerrm not like 'subcontractor_coordination_locked%' then fails := fails || coalesce('[S10e unexpected: ' || sqlerrm || '] ', '[subcontractor_rule_regression.sql:416 failure (message had a NULL part)]'); end if; end;
  -- PRTCAS's own coordination in its own tenant is not affected
  insert into public.coordinator_assignments (tenant_id, user_id, client_id, program_type) values (v_p, v_mgr, v_cl[3], 'ndis');
  -- an ordinary organisation's in-house coordination is not affected
  insert into public.clients (tenant_id, name, segment, status) values (v_plain, 'Plain Client', 'ndis', 'active') returning id into v_plain_client;
  insert into public.coordinator_assignments (tenant_id, user_id, client_id) values (v_plain, v_plain_admin, v_plain_client);

  -- ---- S12: the /provider-portal workspace reads work for a space (step 1) ----------------------------
  select id into v_cody from public.employees where user_id = v_wk2 and subcontractor_entity_id = v_e5;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, subcontractor_entity_id, service_type)
  values (v_p, v_cl[1], v_cody, current_date + 2, '10:00', '12:00', v_e5, 'Personal care') returning id into v_sh5;
  insert into public.shift_notes (tenant_id, shift_id, client_id, employee_id, content) values (v_p, v_sh5, v_cl[1], v_cody, 'Visit went well');
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_owner2, 'role', 'authenticated')::text, true);
  v_j := public.get_my_subcontractor_context();
  if v_j->>'mode' is distinct from 'space' or (v_j->>'entity_id')::uuid is distinct from v_e5 then fails := fails || coalesce('[S12 context wrong: ' || coalesce(v_j::text,'null') || '] ', '[subcontractor_rule_regression.sql:431 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.get_my_sub_clients() c where c.id = v_cl[1] and c.source_participant_id = v_cl[1];
  if v_n <> 1 then fails := fails || coalesce('[S12b space client list wrong] ', '[subcontractor_rule_regression.sql:433 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.get_my_sub_clients();
  if v_n <> 1 then fails := fails || coalesce('[S12c space sees ' || v_n || ' clients (expected 1)] ', '[subcontractor_rule_regression.sql:435 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.get_my_sub_workers() w where w.id = v_cody;
  if v_n <> 1 then fails := fails || coalesce('[S12d space worker missing] ', '[subcontractor_rule_regression.sql:437 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.get_my_sub_workers();
  if v_n <> 1 then fails := fails || coalesce('[S12e space sees ' || v_n || ' workers (expected 1)] ', '[subcontractor_rule_regression.sql:439 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.get_my_sub_shifts(array[v_cl[1]]);
  if v_n <> 1 then fails := fails || coalesce('[S12f space shifts wrong (' || v_n || ')] ', '[subcontractor_rule_regression.sql:441 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.get_my_sub_care_notes(null);
  if v_n <> 1 then fails := fails || coalesce('[S12g space care notes wrong (' || v_n || ')] ', '[subcontractor_rule_regression.sql:443 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.get_my_subcontractor_visits() v where v.shift_id = v_sh5;
  if v_n <> 1 then fails := fails || coalesce('[S12h space visits wrong] ', '[subcontractor_rule_regression.sql:445 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.get_my_sub_worker_logins();
  if v_n <> 1 then fails := fails || coalesce('[S12i space worker logins wrong] ', '[subcontractor_rule_regression.sql:447 failure (message had a NULL part)]'); end if;
  -- another space sees none of it
  perform set_config('request.jwt.claims', json_build_object('sub', v_x, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.get_my_sub_shifts(null) s where s.id = v_sh5;
  select count(*) + v_n into v_n from public.get_my_sub_care_notes(null) n where n.shift_id = v_sh5;
  select count(*) + v_n into v_n from public.get_my_sub_workers() w where w.id = v_cody;
  if v_n <> 0 then fails := fails || coalesce('[S12j another space sees our workspace data] ', '[subcontractor_rule_regression.sql:453 failure (message had a NULL part)]'); end if;
  -- a legacy workspace still resolves as one
  perform set_config('request.jwt.claims', json_build_object('sub', v_leg_owner, 'role', 'authenticated')::text, true);
  v_j := public.get_my_subcontractor_context();
  if v_j->>'mode' is distinct from 'tenant' then fails := fails || coalesce('[S12k legacy workspace not recognised] ', '[subcontractor_rule_regression.sql:457 failure (message had a NULL part)]'); end if;
  -- PRTCAS staff aren't a subcontractor
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  if public.get_my_subcontractor_context() is not null then fails := fails || coalesce('[S12l PRTCAS staff resolved as a subcontractor] ', '[subcontractor_rule_regression.sql:460 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'postgres', true); reset role;

  -- ---- S13: a space invites its workers; the worker app works for them, PRTCAS-wide parts refused (step 2) --
  v_sam := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  values (v_sam, 'br1-sam-' || substr(md5(random()::text),1,8) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated');
  insert into public.profiles (id, full_name) values (v_sam, 'Sam Space') on conflict (id) do update set tenant_id = null;
  v_s := public._provision_entity_worker(v_e5, v_sam, 'Sam Space', 'sam.space@example.test', null);
  if v_s is distinct from 'space_worker' then fails := fails || coalesce('[S13 space worker not provisioned: ' || coalesce(v_s,'null') || '] ', '[subcontractor_rule_regression.sql:469 failure (message had a NULL part)]'); end if;
  select id into v_sam_emp from public.employees where user_id = v_sam and subcontractor_entity_id = v_e5 and tenant_id = v_p and is_active;
  if v_sam_emp is null then fails := fails || coalesce('[S13b space worker row missing] ', '[subcontractor_rule_regression.sql:471 failure (message had a NULL part)]'); end if;
  if exists (select 1 from public.profiles where id = v_sam and tenant_id is not null) then fails := fails || coalesce('[S13c space worker joined a tenant] ', '[subcontractor_rule_regression.sql:472 failure (message had a NULL part)]'); end if;
  if exists (select 1 from public.user_roles where user_id = v_sam and role = 'employee') then fails := fails || coalesce('[S13d space worker given the staff employee role] ', '[subcontractor_rule_regression.sql:473 failure (message had a NULL part)]'); end if;
  if not exists (select 1 from public.user_roles where user_id = v_sam and role = 'provider') then fails := fails || coalesce('[S13e space worker missing the portal role] ', '[subcontractor_rule_regression.sql:474 failure (message had a NULL part)]'); end if;
  -- worker app session for the space worker
  insert into public.worker_mobile_sessions (tenant_id, employee_id, session_token_hash, expires_at)
  values (v_p, v_cody, encode(digest('tok-br1-space', 'sha256'), 'hex'), now() + interval '1 day');
  perform set_config('role', 'anon', true);
  select count(*) into v_n from public.worker_mobile_get_today_shifts('tok-br1-space');   -- own shifts: allowed
  begin
    perform public.worker_mobile_chat_overview('tok-br1-space');
    fails := fails || coalesce('[S13f space worker reached PRTCAS team chat] ', '[subcontractor_rule_regression.sql:482 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_available_in_subcontractor_space' then fails := fails || coalesce('[S13f unexpected: ' || sqlerrm || '] ', '[subcontractor_rule_regression.sql:483 failure (message had a NULL part)]'); end if; end;
  begin
    perform public.worker_mobile_kb_library('tok-br1-space');
    fails := fails || coalesce('[S13g space worker reached the PRTCAS knowledge base] ', '[subcontractor_rule_regression.sql:486 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_available_in_subcontractor_space' then fails := fails || coalesce('[S13g unexpected: ' || sqlerrm || '] ', '[subcontractor_rule_regression.sql:487 failure (message had a NULL part)]'); end if; end;
  begin
    perform public.worker_mobile_request_leave('tok-br1-space', 'annual', current_date + 10, current_date + 11, null);
    fails := fails || coalesce('[S13h space worker filed leave with PRTCAS] ', '[subcontractor_rule_regression.sql:490 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_available_in_subcontractor_space' then fails := fails || coalesce('[S13h unexpected: ' || sqlerrm || '] ', '[subcontractor_rule_regression.sql:491 failure (message had a NULL part)]'); end if; end;
  begin
    perform public.worker_mobile_chat_overview('tok-not-a-session');
    fails := fails || coalesce('[S13i invalid session accepted] ', '[subcontractor_rule_regression.sql:494 failure (message had a NULL part)]');
  exception when others then if sqlerrm = 'not_available_in_subcontractor_space' then fails := fails || coalesce('[S13i guard masked the session error] ', '[subcontractor_rule_regression.sql:495 failure (message had a NULL part)]'); end if; end;
  perform set_config('role', 'postgres', true); reset role;
  select count(*) into v_n from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
   where ns.nspname = 'public' and p.proname like 'worker_mobile_%__pre_br1'
     and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'));
  if v_n <> 0 then fails := fails || coalesce('[S13j ' || v_n || ' unguarded originals still client-callable] ', '[subcontractor_rule_regression.sql:500 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
   where ns.nspname = 'public' and p.proname like 'worker_mobile_%__pre_br1';
  if v_n < 20 then fails := fails || coalesce('[S13k only ' || v_n || ' worker-app functions guarded] ', '[subcontractor_rule_regression.sql:503 failure (message had a NULL part)]'); end if;
  -- screening is handed to PRTCAS, not recorded by the space
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_owner2, 'role', 'authenticated')::text, true);
  perform public.sub_submit_worker_screening(v_sam_emp, '1-ABC-123', current_date + 900);
  perform set_config('request.jwt.claims', json_build_object('sub', v_x, 'role', 'authenticated')::text, true);
  begin
    perform public.sub_submit_worker_screening(v_sam_emp, '1-ABC-123', current_date + 900);
    fails := fails || coalesce('[S13l another space handled our worker''s screening] ', '[subcontractor_rule_regression.sql:511 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_authorised' then fails := fails || coalesce('[S13l unexpected: ' || sqlerrm || '] ', '[subcontractor_rule_regression.sql:512 failure (message had a NULL part)]'); end if; end;
  perform set_config('role', 'postgres', true); reset role;
  select count(*) into v_n from public.notifications where user_id = v_mgr and title = 'Worker screening to verify';
  if v_n < 1 then fails := fails || coalesce('[S13m PRTCAS not asked to verify the screening] ', '[subcontractor_rule_regression.sql:515 failure (message had a NULL part)]'); end if;

  -- ---- S14: the space books and changes its own visits (step 3) -------------------------------------
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_owner2, 'role', 'authenticated')::text, true);
  v_sh6 := public.sub_book_shift(v_cl[1], v_cody, current_date + 5, '09:00', '11:00', 'Personal care');
  select count(*) into v_n from public.client_shifts where id = v_sh6 and subcontractor_entity_id = v_e5 and tenant_id = v_p and status = 'scheduled';
  if v_n <> 1 then fails := fails || coalesce('[S14 space booking not in its partition] ', '[subcontractor_rule_regression.sql:522 failure (message had a NULL part)]'); end if;
  begin
    perform public.sub_book_shift(v_cl[3], v_cody, current_date + 5, '09:00', '11:00', 'Personal care');
    fails := fails || coalesce('[S14b booked a client not allocated to the space] ', '[subcontractor_rule_regression.sql:525 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'client_not_yours' then fails := fails || coalesce('[S14b unexpected: ' || sqlerrm || '] ', '[subcontractor_rule_regression.sql:526 failure (message had a NULL part)]'); end if; end;
  begin
    perform public.sub_book_shift(v_cl[1], v_wx, current_date + 5, '09:00', '11:00', 'Personal care');
    fails := fails || coalesce('[S14c booked another space''s worker] ', '[subcontractor_rule_regression.sql:529 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'worker_not_yours' then fails := fails || coalesce('[S14c unexpected: ' || sqlerrm || '] ', '[subcontractor_rule_regression.sql:530 failure (message had a NULL part)]'); end if; end;
  begin
    perform public.sub_book_shift(v_cl[1], v_cody, current_date - 1, '09:00', '11:00', 'Personal care');
    fails := fails || coalesce('[S14d booked in the past] ', '[subcontractor_rule_regression.sql:533 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'date_in_past' then fails := fails || coalesce('[S14d unexpected: ' || sqlerrm || '] ', '[subcontractor_rule_regression.sql:534 failure (message had a NULL part)]'); end if; end;
  perform public.sub_change_shift(v_sh6, current_date + 6, '10:00', '12:00');
  select count(*) into v_n from public.client_shifts where id = v_sh6 and shift_date = current_date + 6 and start_time = '10:00';
  if v_n <> 1 then fails := fails || coalesce('[S14e reschedule not applied] ', '[subcontractor_rule_regression.sql:537 failure (message had a NULL part)]'); end if;
  begin
    perform public.sub_change_shift(v_sh6, _cancel => true);
    fails := fails || coalesce('[S14f cancelled without a reason] ', '[subcontractor_rule_regression.sql:540 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'reason_required' then fails := fails || coalesce('[S14f unexpected: ' || sqlerrm || '] ', '[subcontractor_rule_regression.sql:541 failure (message had a NULL part)]'); end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_x, 'role', 'authenticated')::text, true);
  begin
    perform public.sub_change_shift(v_sh6, _cancel => true, _reason => 'not mine');
    fails := fails || coalesce('[S14g another space changed our visit] ', '[subcontractor_rule_regression.sql:545 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'shift_not_yours' then fails := fails || coalesce('[S14g unexpected: ' || sqlerrm || '] ', '[subcontractor_rule_regression.sql:546 failure (message had a NULL part)]'); end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_owner2, 'role', 'authenticated')::text, true);
  perform public.sub_change_shift(v_sh6, _cancel => true, _reason => 'Client in hospital');
  select count(*) into v_n from public.client_shifts where id = v_sh6 and status = 'cancelled';
  if v_n <> 1 then fails := fails || coalesce('[S14h cancel not applied] ', '[subcontractor_rule_regression.sql:550 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_leg_owner, 'role', 'authenticated')::text, true);
  begin
    perform public.sub_book_shift(v_cl[1], v_cody, current_date + 5, '09:00', '11:00', 'Personal care');
    fails := fails || coalesce('[S14i legacy workspace used the space booking path] ', '[subcontractor_rule_regression.sql:554 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'legacy_workspace_books_in_its_tenant' then fails := fails || coalesce('[S14i unexpected: ' || sqlerrm || '] ', '[subcontractor_rule_regression.sql:555 failure (message had a NULL part)]'); end if; end;
  perform set_config('role', 'postgres', true); reset role;
  -- PRTCAS can't roster a space worker onto its own shifts, nor pay them
  begin
    insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time) values (v_p, v_cl[4], v_cody, current_date + 7, '09:00', '10:00');
    fails := fails || coalesce('[S14j space worker rostered on a PRTCAS shift] ', '[subcontractor_rule_regression.sql:560 failure (message had a NULL part)]');
  exception when others then if sqlerrm not like 'subcontractor_space_partition%' then fails := fails || coalesce('[S14j unexpected: ' || sqlerrm || '] ', '[subcontractor_rule_regression.sql:561 failure (message had a NULL part)]'); end if; end;
  insert into public.payroll_runs (tenant_id, run_number, period_start, period_end) values (v_p, 'BR1-RUN', current_date - 14, current_date) returning id into v_run;
  begin
    insert into public.payroll_entries (tenant_id, payroll_run_id, employee_id) values (v_p, v_run, v_cody);
    fails := fails || coalesce('[S14k space worker paid through PRTCAS payroll] ', '[subcontractor_rule_regression.sql:565 failure (message had a NULL part)]');
  exception when others then if sqlerrm not like 'subcontractor_space_worker_not_prtcas_payroll%' then fails := fails || coalesce('[S14k unexpected: ' || sqlerrm || '] ', '[subcontractor_rule_regression.sql:566 failure (message had a NULL part)]'); end if; end;

  -- ---- S15: claims, invoices, remittance and accounting keyed by the space (step 4) ------------------
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, subcontractor_entity_id, service_type)
  values (v_p, v_cl[1], v_cody, current_date - 1, '09:00', '11:00', v_e5, 'Personal care') returning id into v_sh6;
  update public.client_shifts set status = 'completed' where id = v_sh6;
  select c.id, c.sub_invoice_id into v_claim, v_inv from public.subcontractor_shift_claims c where c.shift_id = v_sh6;
  if v_claim is null then fails := fails || coalesce('[S15 completed space visit not staged as a claim] ', '[subcontractor_rule_regression.sql:573 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.subcontractor_shift_claims c join public.subcontractor_invoices si on si.id = c.sub_invoice_id
   where c.id = v_claim and c.entity_id = v_e5 and c.participant_id = v_cl[1] and c.tenant_id = v_p and c.subcontractor_tenant_id is null
     and si.entity_id = v_e5 and si.subcontractor_tenant_id is null and si.status = 'draft';
  if v_n <> 1 then fails := fails || coalesce('[S15b claim / draft invoice not keyed by the space] ', '[subcontractor_rule_regression.sql:577 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_owner2, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.get_my_subcontractor_invoices() i where i.id = v_inv;
  if v_n <> 1 then fails := fails || coalesce('[S15c space cannot see its invoice to PRTCAS] ', '[subcontractor_rule_regression.sql:581 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'postgres', true); reset role;
  -- PRTCAS prices the visit and pays: the space's own accounting connection posts it
  insert into public.provider_remittances (tenant_id, provider_id, gross_amount, platform_fee_amount, remittance_amount, status, shift_id, paid_at)
  values (v_p, v_prov, 100, 18, 82, 'paid', v_sh6, now()) returning id into v_rem;
  update public.subcontractor_shift_claims set status = 'authorized', remittance_id = v_rem where id = v_claim;
  update public.subcontractor_invoices set status = 'submitted', submitted_at = now() where id = v_inv;
  insert into public.accounting_connections (tenant_id, provider, status, external_org_id) values (v_p, 'xero', 'connected', 'prtcas-org');
  insert into public.accounting_connections (subcontractor_entity_id, provider, status, external_org_id) values (v_e5, 'xero', 'connected', 'space-org');
  begin
    insert into public.accounting_connections (tenant_id, subcontractor_entity_id, provider) values (v_p, v_e5, 'myob');
    fails := fails || coalesce('[S15d connection with two owners accepted] ', '[subcontractor_rule_regression.sql:592 failure (message had a NULL part)]');
  exception when others then null; end;
  select count(*) into v_n from public.accounting_subcontractor_invoices_to_push(v_e5, 25) x where x.id = v_inv;
  if v_n <> 1 then fails := fails || coalesce('[S15e space invoice not queued for its accounting] ', '[subcontractor_rule_regression.sql:595 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.accounting_subcontractor_invoices_to_push(v_p, 25) x where x.id = v_inv;
  if v_n <> 0 then fails := fails || coalesce('[S15f space invoice queued to PRTCAS''s own accounting] ', '[subcontractor_rule_regression.sql:597 failure (message had a NULL part)]'); end if;
  perform public.mark_subcontractor_invoice_synced(v_inv, 'XERO-INV-1', 'xero');
  select count(*) into v_n from public.accounting_subcontractor_remittances_to_post(v_e5, 'xero', 25) x where x.remittance_id = v_rem;
  if v_n <> 1 then fails := fails || coalesce('[S15g space remittance not queued] ', '[subcontractor_rule_regression.sql:600 failure (message had a NULL part)]'); end if;
  v_s := public.record_subcontractor_remittance_sync(v_e5, v_rem, 'xero', 'posted', 'XERO-PAY-1', 'XERO-CN-1', true, null);
  select count(*) into v_n from public.subcontractor_remittance_syncs where remittance_id = v_rem and tenant_id = v_p and status = 'posted';
  if v_s is distinct from 'posted' or v_n <> 1 then fails := fails || coalesce('[S15h space remittance sync not recorded] ', '[subcontractor_rule_regression.sql:603 failure (message had a NULL part)]'); end if;
  begin
    perform public.record_subcontractor_remittance_sync(v_e4, v_rem, 'xero', 'posted', 'X', null, null, null);
    fails := fails || coalesce('[S15i another space recorded our remittance] ', '[subcontractor_rule_regression.sql:606 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_found' then fails := fails || coalesce('[S15i unexpected: ' || sqlerrm || '] ', '[subcontractor_rule_regression.sql:607 failure (message had a NULL part)]'); end if; end;
  -- the space sees its own connection and mapping, PRTCAS sees its own
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_owner2, 'role', 'authenticated')::text, true);
  v_j := public.accounting_connection_status();
  if jsonb_array_length(v_j) is distinct from 1 then fails := fails || coalesce('[S15j space connection status wrong: ' || v_j::text || '] ', '[subcontractor_rule_regression.sql:612 failure (message had a NULL part)]'); end if;
  perform public.set_accounting_account_mapping('xero', '090', '404');
  select count(*) into v_n from public.get_my_accounting_account_mapping('xero') m where m.bank_account = '090' and m.retention_account = '404';
  if v_n <> 1 then fails := fails || coalesce('[S15k space mapping not stored] ', '[subcontractor_rule_regression.sql:615 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.get_my_accounting_account_mapping('xero');
  if v_n <> 0 then fails := fails || coalesce('[S15l PRTCAS reads the space''s account mapping] ', '[subcontractor_rule_regression.sql:618 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'postgres', true); reset role;
  select count(*) into v_n from public.accounting_owner_mapping(v_e5, 'xero');
  if v_n <> 1 then fails := fails || coalesce('[S15m sync cannot read the space mapping] ', '[subcontractor_rule_regression.sql:621 failure (message had a NULL part)]'); end if;

  -- ---- S16: messages and family access for the space (step 5) ---------------------------------------
  v_cli2 := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  values (v_cli2, 'br1-cli2-' || substr(md5(random()::text),1,8) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated');
  insert into public.profiles (id, full_name) values (v_cli2, 'Onboarded One') on conflict (id) do update set tenant_id = null;
  update public.clients set user_id = v_cli2 where id = v_cl[1];
  insert into public.family_portal_users (tenant_id, client_id, name, email, is_active, approval_status, verified_at)
  values (v_p, v_cl[1], 'Fran Family', 'fran@example.test', true, 'approved', now()) returning id into v_fam;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_owner2, 'role', 'authenticated')::text, true);
  v_th := public.start_subcontractor_worker_thread(v_sam_emp, 'Can you cover Friday?');
  perform set_config('role', 'postgres', true); reset role;
  select count(*) into v_n from public.message_threads where id = v_th and subcontractor_entity_id = v_e5 and tenant_id = v_p;
  if v_n <> 1 then fails := fails || coalesce('[S16 space worker thread not partitioned] ', '[subcontractor_rule_regression.sql:636 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_owner2, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.get_my_subcontractor_threads() t where t.id = v_th and t.from_kind = 'worker';
  if v_n <> 1 then fails := fails || coalesce('[S16b space worker thread not listed as worker] ', '[subcontractor_rule_regression.sql:640 failure (message had a NULL part)]'); end if;
  v_th := public.start_subcontractor_client_thread(v_cl[1], 'See you Tuesday');
  perform set_config('role', 'postgres', true); reset role;
  select count(*) into v_n from public.message_threads where id = v_th and subcontractor_entity_id = v_e5 and client_id = v_cl[1];
  if v_n <> 1 then fails := fails || coalesce('[S16c space client thread wrong] ', '[subcontractor_rule_regression.sql:644 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_owner2, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.get_my_subcontractor_threads() t where t.id = v_th and t.from_kind = 'client';
  if v_n <> 1 then fails := fails || coalesce('[S16d space client thread not listed as client] ', '[subcontractor_rule_regression.sql:648 failure (message had a NULL part)]'); end if;
  v_th := public.send_subcontractor_message(null, 'A question for PRTCAS');
  select count(*) into v_n from public.get_my_subcontractor_threads() t where t.id = v_th and t.from_kind = 'prtcas';
  if v_n <> 1 then fails := fails || coalesce('[S16e PRTCAS operations thread not labelled] ', '[subcontractor_rule_regression.sql:651 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'postgres', true); reset role;
  if not exists (select 1 from public.thread_participants where thread_id = v_th and user_id = v_mgr) then fails := fails || coalesce('[S16f PRTCAS not in the operations thread] ', '[subcontractor_rule_regression.sql:653 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_owner2, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.get_my_subcontractor_portal_users() u where u.kind = 'client' and u.client_id = v_cl[1];
  select count(*) + v_n * 10 into v_n from public.get_my_subcontractor_portal_users() u where u.kind = 'family' and u.ref_id = v_fam;
  if v_n <> 11 then fails := fails || coalesce('[S16g space portal users wrong (' || v_n || ')] ', '[subcontractor_rule_regression.sql:658 failure (message had a NULL part)]'); end if;
  perform public.set_subcontractor_family_access(v_fam, false);
  -- another space sees none of it and can't touch the family login
  perform set_config('request.jwt.claims', json_build_object('sub', v_x, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.get_my_subcontractor_threads() t where t.from_kind in ('worker', 'client');
  if v_n <> 0 then fails := fails || coalesce('[S16h another space sees our conversations] ', '[subcontractor_rule_regression.sql:663 failure (message had a NULL part)]'); end if;
  begin
    perform public.set_subcontractor_family_access(v_fam, true);
    fails := fails || coalesce('[S16i another space changed our client''s family access] ', '[subcontractor_rule_regression.sql:666 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_authorised' then fails := fails || coalesce('[S16i unexpected: ' || sqlerrm || '] ', '[subcontractor_rule_regression.sql:667 failure (message had a NULL part)]'); end if; end;
  -- the client's phone portal sees the space conversation
  perform set_config('role', 'postgres', true); reset role;
  if (select is_active from public.family_portal_users where id = v_fam) then fails := fails || coalesce('[S16j family access not suspended] ', '[subcontractor_rule_regression.sql:670 failure (message had a NULL part)]'); end if;
  if jsonb_array_length(public._mportal_sub_threads(v_cli2, v_cl[1])) is distinct from 1 then fails := fails || coalesce('[S16k client portal does not show the space thread] ', '[subcontractor_rule_regression.sql:671 failure (message had a NULL part)]'); end if;
  -- a space worker's "message my managers" reaches the subcontractor, not PRTCAS
  insert into public.worker_mobile_sessions (tenant_id, employee_id, session_token_hash, expires_at)
  values (v_p, v_sam_emp, encode(digest('tok-br1-sam', 'sha256'), 'hex'), now() + interval '1 day');
  perform set_config('role', 'anon', true);
  v_th := public.worker_mobile_send_message('tok-br1-sam', null, 'Running late');
  perform set_config('role', 'postgres', true); reset role;
  if not exists (select 1 from public.thread_participants where thread_id = v_th and user_id = v_owner2) then fails := fails || coalesce('[S16l worker message did not reach the subcontractor] ', '[subcontractor_rule_regression.sql:678 failure (message had a NULL part)]'); end if;
  if exists (select 1 from public.thread_participants where thread_id = v_th and user_id = v_mgr) then fails := fails || coalesce('[S16m worker message went to PRTCAS staff] ', '[subcontractor_rule_regression.sql:679 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.message_threads where id = v_th and subcontractor_entity_id = v_e5;
  if v_n <> 1 then fails := fails || coalesce('[S16n worker thread not partitioned] ', '[subcontractor_rule_regression.sql:681 failure (message had a NULL part)]'); end if;

  -- ---- S17: in-house coordination scoped to the space (step 6) -------------------------------------
  update public.clients set status = 'active' where id = v_cl[2];   -- back to 5 onboarded
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_owner2, 'role', 'authenticated')::text, true);
  v_j := public.get_my_space_coordination();
  if not coalesce((v_j->>'unlocked')::boolean, false) or coalesce(jsonb_array_length(v_j->'candidates'), 0) < 2 then fails := fails || coalesce('[S17 space coordination state wrong: ' || v_j::text || '] ', '[subcontractor_rule_regression.sql:688 failure (message had a NULL part)]'); end if;
  v_asg := public.space_assign_coordinator(v_cl[1], v_sam_emp, null, null, 'Primary coordinator');
  begin
    perform public.space_assign_coordinator(v_cl[3], v_sam_emp);
    fails := fails || coalesce('[S17b coordinator assigned to a client not in the space] ', '[subcontractor_rule_regression.sql:692 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'client_not_yours' then fails := fails || coalesce('[S17b unexpected: ' || sqlerrm || '] ', '[subcontractor_rule_regression.sql:693 failure (message had a NULL part)]'); end if; end;
  v_j := public.get_my_space_coordination();
  if not exists (select 1 from jsonb_array_elements(v_j->'assignments') x where (x->>'id')::uuid = v_asg) then fails := fails || coalesce('[S17c assignment not listed] ', '[subcontractor_rule_regression.sql:695 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_sam, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.get_my_space_caseload() c where c.client_id = v_cl[1];
  if v_n <> 1 then fails := fails || coalesce('[S17d space coordinator cannot see their caseload] ', '[subcontractor_rule_regression.sql:698 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_x, 'role', 'authenticated')::text, true);
  begin
    perform public.space_end_coordinator_assignment(v_asg, 'not mine');
    fails := fails || coalesce('[S17e another space ended our coordinator] ', '[subcontractor_rule_regression.sql:702 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'assignment_not_yours' then fails := fails || coalesce('[S17e unexpected: ' || sqlerrm || '] ', '[subcontractor_rule_regression.sql:703 failure (message had a NULL part)]'); end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_owner2, 'role', 'authenticated')::text, true);
  perform public.space_end_coordinator_assignment(v_asg, 'Client moved');
  perform set_config('role', 'postgres', true); reset role;
  select count(*) into v_n from public.coordinator_assignments where id = v_asg and ended_at is not null;
  if v_n <> 1 then fails := fails || coalesce('[S17f assignment not ended] ', '[subcontractor_rule_regression.sql:708 failure (message had a NULL part)]'); end if;
  if not coalesce(public._coordinator_eligible_core(v_p, v_sam), false) then fails := fails || coalesce('[S17g space worker not an eligible coordinator] ', '[subcontractor_rule_regression.sql:709 failure (message had a NULL part)]'); end if;
  -- PRTCAS's own coordination can't hand a space worker a PRTCAS client outside the space
  begin
    insert into public.coordinator_assignments (tenant_id, user_id, client_id) values (v_p, v_sam, v_cl[3]);
    fails := fails || coalesce('[S17h space worker made coordinator of a PRTCAS client] ', '[subcontractor_rule_regression.sql:713 failure (message had a NULL part)]');
  exception when others then if sqlerrm not like 'subcontractor_space_partition%' then fails := fails || coalesce('[S17h unexpected: ' || sqlerrm || '] ', '[subcontractor_rule_regression.sql:714 failure (message had a NULL part)]'); end if; end;

  -- ---- S18: a space coordinator amends care plans, goals and funded supports for its own clients ------
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, plan_start_date, plan_end_date, total_budget)
  values (v_p, v_cl[1], 'ndis', 'ndis', current_date - 30, current_date + 335, 20000) returning id into v_cp;
  select provider_id into v_prov4 from public.business_entities where id = v_e4;
  insert into ndis.provider_allocations (provider_id, participant_id, status) values (v_prov4, v_cl[4], 'active');   -- another space's client
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_owner2, 'role', 'authenticated')::text, true);
  v_asg := public.space_assign_coordinator(v_cl[1], v_sam_emp);
  perform set_config('request.jwt.claims', json_build_object('sub', v_sam, 'role', 'authenticated')::text, true);
  v_j := public.space_coord_get_plans(v_cl[1]);
  if jsonb_array_length(v_j->'plans') is distinct from 1 then fails := fails || coalesce('[S18 coordinator cannot read the plan] ', '[subcontractor_rule_regression.sql:726 failure (message had a NULL part)]'); end if;
  perform public.space_coord_save_plan(v_cl[1], v_cp, '{"notes":"Reviewed with family","total_budget":"21000"}'::jsonb);
  v_goal := public.space_coord_save_goal(v_cp, null, '{"category":"daily_living","goal_text":"Cook two meals a week"}'::jsonb);
  v_sup := public.space_coord_save_support(v_cp, null, '{"support_category":"Core","allocated_amount":"5000","item_code":"01_011_0107_1_1"}'::jsonb);
  perform public.space_coord_save_support(v_cp, v_sup, '{"allocated_amount":"5500"}'::jsonb);
  begin
    perform public.space_coord_save_goal(v_cp, v_goal, '{"review_status":"active"}'::jsonb);
    fails := fails || coalesce('[S18b coordinator changed review status] ', '[subcontractor_rule_regression.sql:733 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'care_plan_review_requires_manager' then fails := fails || coalesce('[S18b unexpected: ' || sqlerrm || '] ', '[subcontractor_rule_regression.sql:734 failure (message had a NULL part)]'); end if; end;
  begin
    perform public.space_coord_get_plans(v_cl[4]);
    fails := fails || coalesce('[S18c coordinator read another space''s client] ', '[subcontractor_rule_regression.sql:737 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_your_participant' then fails := fails || coalesce('[S18c unexpected: ' || sqlerrm || '] ', '[subcontractor_rule_regression.sql:738 failure (message had a NULL part)]'); end if; end;
  begin
    perform public.space_coord_save_plan(v_cl[3], null, '{"notes":"x"}'::jsonb);
    fails := fails || coalesce('[S18d coordinator wrote a PRTCAS-only client''s plan] ', '[subcontractor_rule_regression.sql:741 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_your_participant' then fails := fails || coalesce('[S18d unexpected: ' || sqlerrm || '] ', '[subcontractor_rule_regression.sql:742 failure (message had a NULL part)]'); end if; end;
  delete from public.care_plan_goals where id = v_goal;   -- amend, never delete
  perform set_config('role', 'postgres', true); reset role;
  select count(*) into v_n from public.care_plans where id = v_cp and total_budget = 21000 and notes = 'Reviewed with family';
  if v_n <> 1 then fails := fails || coalesce('[S18e plan amendment not applied] ', '[subcontractor_rule_regression.sql:746 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.care_plan_supports where id = v_sup and allocated_amount = 5500;
  if v_n <> 1 then fails := fails || coalesce('[S18f support amendment not applied] ', '[subcontractor_rule_regression.sql:748 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.care_plan_goals where id = v_goal;
  if v_n <> 1 then fails := fails || coalesce('[S18g coordinator deleted a goal] ', '[subcontractor_rule_regression.sql:750 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.audit_logs where action like 'space_coordinator_%' and user_id = v_sam;
  if v_n < 4 then fails := fails || coalesce('[S18h amendments not audit-logged (' || v_n || ')] ', '[subcontractor_rule_regression.sql:752 failure (message had a NULL part)]'); end if;
  -- same approval chain: under a plan awaiting approval, a new goal waits too
  perform set_config('request.jwt.claims', '', true);   -- a manager/system context for the review status
  update public.care_plans set review_status = 'pending_review' where id = v_cp;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_sam, 'role', 'authenticated')::text, true);
  v_goal := public.space_coord_save_goal(v_cp, null, '{"goal_text":"Join a community group"}'::jsonb);
  perform set_config('role', 'postgres', true); reset role;
  if (select review_status from public.care_plan_goals where id = v_goal) is distinct from 'pending_review' then fails := fails || coalesce('[S18i goal under a pending plan not pending] ', '[subcontractor_rule_regression.sql:760 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', '', true);   -- a manager/system context for the review status
  update public.care_plans set review_status = 'active' where id = v_cp;
  -- below 5: the existing assignment keeps writing; a NEW assignment is refused
  update public.clients set status = 'inactive' where id = v_cl[2];
  insert into ndis.provider_allocations (provider_id, participant_id, status) values (v_prov, v_cl[5], 'active');
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_sam, 'role', 'authenticated')::text, true);
  perform public.space_coord_save_goal(v_cp, v_goal, '{"progress_notes":"First session booked"}'::jsonb);
  perform set_config('request.jwt.claims', json_build_object('sub', v_owner2, 'role', 'authenticated')::text, true);
  begin
    perform public.space_assign_coordinator(v_cl[5], v_cody);
    fails := fails || coalesce('[S18j new coordination below 5] ', '[subcontractor_rule_regression.sql:772 failure (message had a NULL part)]');
  exception when others then if sqlerrm not like 'subcontractor_coordination_locked%' then fails := fails || coalesce('[S18j unexpected: ' || sqlerrm || '] ', '[subcontractor_rule_regression.sql:773 failure (message had a NULL part)]'); end if; end;
  perform set_config('role', 'postgres', true); reset role;
  if (select progress_notes from public.care_plan_goals where id = v_goal) is distinct from 'First session booked' then
    fails := fails || coalesce('[S18k existing coordinator lost write access below 5] ', '[subcontractor_rule_regression.sql:776 failure (message had a NULL part)]');
  end if;

  -- ---- S11: house rules for the functions this migration added -------------------------------------
  select count(*) into v_n from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
   where ns.nspname = 'public' and p.prosecdef
     and (p.proname like '%subcontractor%' or p.proname in ('_my_space_entity', '_is_space_admin', 'get_my_space', 'get_my_space_clients',
          'get_my_space_shifts', 'get_my_space_workers', 'get_my_sub_clients', 'get_my_sub_shifts', 'get_my_sub_workers',
          'get_my_sub_care_notes', 'get_my_sub_worker_logins', 'sub_book_shift', 'sub_change_shift', '_my_space_entity_for_writes',
          'tg_payroll_entries_no_space_workers', 'tg_stage_subcontractor_claim', 'accounting_owner_mapping', 'accounting_connection_status',
          'set_accounting_account_mapping', 'get_my_accounting_account_mapping', 'record_subcontractor_remittance_sync',
          'start_subcontractor_worker_thread', 'start_subcontractor_client_thread', 'mportal_send_sub_message', 'worker_mobile_send_message',
          'set_subcontractor_family_access', 'get_my_space_coordination', 'space_assign_coordinator', 'space_end_coordinator_assignment',
          'get_my_space_caseload', '_coordinator_eligible_core', '_space_coordinator_can_write', '_space_coordinator_gate',
          'space_coord_get_plans', 'space_coord_save_plan', 'space_coord_save_goal', 'space_coord_save_support', '_provision_entity_worker', '_worker_mobile_space_guard', '_sub_client_pairs', '_sub_shift_ids', '_sub_worker_ids', '_my_space_worker_ids', '_my_onboarding_subcontractor', '_prtcas_tenant_id', '_is_prtcas_staff', 'provider_register_screen',
          'tg_tenant_registrations_subcontractor_unregistered', 'tg_provider_allocations_onboarded', 'recompute_entity_onboarding', 'update_my_onboarding'))
     and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%');
  if v_n <> 0 then fails := fails || coalesce('[S11 ' || v_n || ' SECURITY DEFINER functions without a pinned search_path] ', '[subcontractor_rule_regression.sql:793 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
   where ns.nspname = 'public' and p.provolatile <> 'v'
     and p.proname in ('tg_business_entities_prtcas_only', 'tg_business_entities_workspace_unregistered', 'tg_business_entities_notify_referrer',
                       'tg_tenant_registrations_subcontractor_unregistered', 'tg_ndis_providers_subcontractor_unregistered',
                       'tg_business_entity_members_not_registered', 'tg_provider_allocations_onboarded', 'tg_subcontractor_claims_onboarded',
                       'recompute_entity_onboarding', 'update_my_onboarding', 'refer_provider_subcontractor', 'subcontractor_declare_registration',
                       'verify_subcontractor_transition', 'subcontractor_choose_plan', 'cancel_subcontractor_transition',
                       'complete_due_subcontractor_transitions', 'tg_subcontractor_coordination_unlock',
                       '_notify_subcontractor_transition', '_notify_subcontractor_clients', 'space_coord_save_plan', 'space_coord_save_goal', 'space_coord_save_support', 'tg_subcontractor_space_rows',
                       'activate_subcontractor_space', 'record_onboarding_review', 'provision_subcontractor_workspace',
                       'submit_sub_client_onboarding', 'withdraw_sub_client_onboarding');
  if v_n <> 0 then fails := fails || coalesce('[S11b ' || v_n || ' writing functions not VOLATILE] ', '[subcontractor_rule_regression.sql:805 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public._tables_missing_auditor_write_trigger() t where t.tablename = 'subcontractor_transitions';
  if v_n <> 0 then fails := fails || coalesce('[S11c auditor write block missing on subcontractor_transitions] ', '[subcontractor_rule_regression.sql:807 failure (message had a NULL part)]'); end if;

  if fails is distinct from '' then raise exception 'SUBCONTRACTOR RULE (BR-1) REGRESSION FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>'); end if;
  raise notice 'subcontractor rule (BR-1) regression: all checks passed';
end $$;

rollback;

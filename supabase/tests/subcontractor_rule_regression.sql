-- BR-1 regression (20261002020600_subcontractor_unregistered_prtcas_only.sql, docs/business-rules.md).
-- Care-provider subcontractors are non-registered and operate under PRTCAS. Owner refinements covered:
-- any organisation may add one (held by PRTCAS, referrer recorded), no care until approved, register hard
-- stop, the 30-day transition out, and in-house coordination unlocking at 5 onboarded clients.
-- Plan-management / support-coordination firms (own portal, own registration) must be untouched.

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_p uuid; v_o uuid; v_r uuid; v_fresh uuid; v_plain uuid;
  v_owner uuid; v_owner2 uuid; v_reg_admin uuid; v_mgr uuid; v_ref uuid; v_cli_user uuid; v_plain_admin uuid;
  v_e uuid; v_e2 uuid; v_e3 uuid; v_e4 uuid; v_pm uuid; v_sc uuid; v_ws uuid; v_prov uuid; v_prov2 uuid;
  v_c1 uuid; v_mirror uuid; v_tr uuid; v_ends timestamptz; v_cl uuid[] := '{}'; v_cid uuid; v_plain_client uuid;
  v_n int; v_s text; v_j jsonb; i int; r record;
  fails text := '';
begin
  -- ---- fixtures ------------------------------------------------------------------------------------
  insert into public.tenants (name, slug, plan) values ('BR1 PRTCAS', 'br1p-' || substr(md5(random()::text),1,8), 'business') returning id into v_p;
  update public.tenants set is_platform = false where is_platform and id <> v_p;
  update public.tenants set is_platform = true where id = v_p;
  insert into public.tenants (name, slug, plan) values ('BR1 Referrer Co', 'br1o-' || substr(md5(random()::text),1,8), 'starter') returning id into v_o;
  insert into public.tenants (name, slug, plan) values ('BR1 Registered Co', 'br1r-' || substr(md5(random()::text),1,8), 'starter') returning id into v_r;
  insert into public.tenants (name, slug, plan) values ('BR1 Plain Co', 'br1n-' || substr(md5(random()::text),1,8), 'starter') returning id into v_plain;
  -- Existing organisations: they pre-date this transaction (not a freshly minted workspace).
  update public.tenants set created_at = now() - interval '30 days' where id in (v_o, v_r, v_plain);
  insert into public.tenant_registrations (tenant_id, program, status, registration_number, verified_at)
  values (v_r, 'ndis', 'registered', '4050077777', now());

  v_owner := gen_random_uuid(); v_owner2 := gen_random_uuid(); v_reg_admin := gen_random_uuid(); v_mgr := gen_random_uuid();
  v_ref := gen_random_uuid(); v_cli_user := gen_random_uuid(); v_plain_admin := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 'br1-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'
    from unnest(array[v_owner, v_owner2, v_reg_admin, v_mgr, v_ref, v_cli_user, v_plain_admin]) u;
  insert into public.profiles (id, full_name) values (v_owner, 'Sub Owner'), (v_owner2, 'Sub Owner Two'), (v_cli_user, 'Pat Participant')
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
  if v_s is distinct from v_p::text || '|' || v_o::text || '|invited' then fails := fails || '[S1 referral not held by PRTCAS with referrer: ' || coalesce(v_s,'null') || '] '; end if;
  -- a direct insert under another organisation is allocated to PRTCAS, keeping who added it
  insert into public.business_entities (tenant_id, entity_type, legal_name) values (v_o, 'provider', 'Direct Add Pty Ltd') returning id into v_e4;
  select tenant_id::text || '|' || coalesce(referred_by_tenant_id::text, '-') into v_s from public.business_entities where id = v_e4;
  if v_s is distinct from v_p::text || '|' || v_o::text then fails := fails || '[S1b direct add not allocated to PRTCAS: ' || coalesce(v_s,'null') || '] '; end if;

  -- ---- S2: a care-provider subcontractor never holds a registration; PM / SC untouched --------------
  begin
    insert into public.business_entities (tenant_id, entity_type, legal_name, ndis_registration_id) values (v_p, 'provider', 'Registered Pty Ltd', '4050012345');
    fails := fails || '[S2 registered care-provider subcontractor accepted] ';
  exception when others then if sqlerrm not like 'subcontractor_registered_provider%' then fails := fails || '[S2 unexpected: ' || sqlerrm || '] '; end if; end;
  insert into public.business_entities (tenant_id, entity_type, legal_name, ndis_registration_id) values (v_o, 'plan_management', 'Own Portal PM', '4050012345') returning id into v_pm;
  insert into public.business_entities (tenant_id, entity_type, legal_name, ndis_registration_id) values (v_o, 'support_coordination', 'Own Portal SC', '4050054321') returning id into v_sc;
  select count(*) into v_n from public.business_entities
   where id in (v_pm, v_sc) and tenant_id = v_o and referred_by_tenant_id is null and ndis_registration_id is not null;
  if v_n <> 2 then fails := fails || '[S2b PM/SC firm was changed by BR-1 (' || v_n || ')] '; end if;
  insert into public.business_entities (tenant_id, entity_type, legal_name, ndis_registration_id) values (v_p, 'provider', 'Blank Reg Pty Ltd', '  ') returning id into v_e2;
  select ndis_registration_id into v_s from public.business_entities where id = v_e2;
  if v_s is not null then fails := fails || '[S2c blank registration stored] '; end if;

  -- ---- S3: a subcontractor can't be moved to another organisation ---------------------------------
  begin
    update public.business_entities set tenant_id = v_o where id = v_e;
    fails := fails || '[S3 subcontractor moved off PRTCAS] ';
  exception when others then if sqlerrm not like 'subcontractor_prtcas_only%' then fails := fails || '[S3 unexpected: ' || sqlerrm || '] '; end if; end;

  -- ---- S4: no care services until onboarded and approved -------------------------------------------
  insert into ndis.providers (entity_name) values ('Unapproved') returning id into v_prov2;
  update public.business_entities set provider_id = v_prov2 where id = v_e2;
  begin
    insert into ndis.provider_allocations (provider_id, participant_id, status) values (v_prov2, v_c1, 'active');
    fails := fails || '[S4 unapproved subcontractor allocated a client] ';
  exception when others then if sqlerrm not like 'subcontractor_not_onboarded%' then fails := fails || '[S4 unexpected: ' || sqlerrm || '] '; end if; end;
  begin
    insert into public.subcontractor_shift_claims (tenant_id, participant_id, entity_id, provider_id, shift_id, subcontractor_tenant_id, mirror_client_id)
    values (v_p, v_c1, v_e2, v_prov2, gen_random_uuid(), v_p, v_c1);
    fails := fails || '[S4b unapproved subcontractor staged a claim] ';
  exception when others then if sqlerrm not like 'subcontractor_not_onboarded%' then fails := fails || '[S4b unexpected: ' || sqlerrm || '] '; end if; end;

  -- approval: PRTCAS approves the completed pack → workspace → allocation allowed
  insert into public.business_entity_members (entity_id, user_id, role, active) values (v_e, v_owner, 'owner', true);
  update public.business_entities set status = 'active', onboarding_status = 'active' where id = v_e;
  select count(*) into v_n from public.notifications where user_id = v_ref and type = 'subcontractor_referral';
  if v_n < 1 then fails := fails || '[S4c referrer not told of the approval] '; end if;
  v_ws := public.provision_subcontractor_workspace(v_e);
  select provider_id into v_prov from public.business_entities where id = v_e;
  insert into ndis.provider_allocations (provider_id, participant_id, status) values (v_prov, v_c1, 'active');
  select id into v_mirror from public.clients where tenant_id = v_ws and source_participant_id = v_c1;
  if v_mirror is null then fails := fails || '[S4d approved subcontractor did not receive the client] '; end if;

  -- ---- S5: the workspace is declared unregistered under PRTCAS, and locked --------------------------
  select count(*) into v_n from public.tenant_registrations
   where tenant_id = v_ws and status = 'unregistered' and umbrella_tenant_id = v_p and registration_number is null;
  if v_n <> 2 then fails := fails || '[S5 workspace not declared unregistered under PRTCAS (' || v_n || ')] '; end if;
  insert into public.tenants (name, slug, plan) values ('BR1 fresh', 'br1f-' || substr(md5(random()::text),1,8), 'starter') returning id into v_fresh;
  begin
    update public.business_entities set own_tenant_id = v_fresh where id = v_e;
    fails := fails || '[S5b workspace re-pointed] ';
  exception when others then if sqlerrm not like 'subcontractor_workspace_locked%' then fails := fails || '[S5b unexpected: ' || sqlerrm || '] '; end if; end;
  begin
    insert into public.business_entities (tenant_id, entity_type, legal_name, own_tenant_id) values (v_p, 'provider', 'Convert Me Pty Ltd', v_plain);
    fails := fails || '[S5c existing organisation converted into a subcontractor] ';
  exception when others then if sqlerrm not like 'subcontractor_workspace_locked%' then fails := fails || '[S5c unexpected: ' || sqlerrm || '] '; end if; end;
  begin
    insert into public.business_entities (tenant_id, entity_type, legal_name, own_tenant_id) values (v_p, 'provider', 'Registered Co', v_r);
    fails := fails || '[S5d registered tenant made a subcontractor] ';
  exception when others then if sqlerrm not like 'subcontractor_registered_provider%' then fails := fails || '[S5d unexpected: ' || sqlerrm || '] '; end if; end;
  begin
    insert into public.business_entities (tenant_id, entity_type, legal_name, own_tenant_id) values (v_p, 'provider', 'Self Pty Ltd', v_p);
    fails := fails || '[S5e PRTCAS tenant used as a workspace] ';
  exception when others then if sqlerrm not like 'subcontractor_workspace_locked%' then fails := fails || '[S5e unexpected: ' || sqlerrm || '] '; end if; end;

  -- ---- S6: it can't declare itself registered or claim on its own ----------------------------------
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
  begin
    perform public.set_tenant_registration('ndis', 'registered', '4050011111');
    fails := fails || '[S6 subcontractor self-declared registration] ';
  exception when others then if sqlerrm not like 'subcontractor_cannot_register%' then fails := fails || '[S6 unexpected: ' || sqlerrm || '] '; end if; end;
  perform set_config('role', 'postgres', true); reset role;
  begin
    update public.tenant_registrations set status = 'registered', registration_number = '4050011111', verified_at = now() where tenant_id = v_ws and program = 'aged_care';
    fails := fails || '[S6b workspace registration flipped directly] ';
  exception when others then if sqlerrm not like 'subcontractor_cannot_register%' then fails := fails || '[S6b unexpected: ' || sqlerrm || '] '; end if; end;
  if public.tenant_can_claim_directly(v_ws, 'ndis') or public.tenant_can_claim_directly(v_ws, 'aged_care') then
    fails := fails || '[S6c subcontractor workspace can claim directly] ';
  end if;
  begin
    update ndis.providers set ndis_registration_status = 'Registered' where id = v_prov;
    fails := fails || '[S6d subcontractor provider record marked registered] ';
  exception when others then if sqlerrm not like 'subcontractor_registered_provider%' then fails := fails || '[S6d unexpected: ' || sqlerrm || '] '; end if; end;
  begin
    insert into public.business_entity_members (entity_id, user_id, role, active) values (v_e, v_reg_admin, 'admin', true);
    fails := fails || '[S6e registered provider admin made a subcontractor admin] ';
  exception when others then if sqlerrm not like 'subcontractor_registered_provider%' then fails := fails || '[S6e unexpected: ' || sqlerrm || '] '; end if; end;

  -- ---- S7: onboarding refuses a registration and no longer requires one ----------------------------
  insert into public.business_entities (tenant_id, entity_type, legal_name, status, onboarding_status)
  values (v_p, 'provider', 'Sunrise Supports Pty Ltd', 'invited', 'onboarding') returning id into v_e3;
  insert into public.business_entity_members (entity_id, user_id, role, active) values (v_e3, v_owner2, 'owner', true);
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_owner2, 'role', 'authenticated')::text, true);
  begin
    perform public.update_my_onboarding(v_e3, '{"ndis_registration_id":"4050012345"}'::jsonb);
    fails := fails || '[S7 onboarding stored a registration] ';
  exception when others then if sqlerrm not like 'subcontractor_registered_provider%' then fails := fails || '[S7 unexpected: ' || sqlerrm || '] '; end if; end;
  perform public.update_my_onboarding(v_e3, jsonb_build_object(
    'abn', '51824753556', 'registered_address', '1 Test St', 'contact_email', 'owner@example.test',
    'bank_account_name', 'Sunrise', 'bank_bsb', '062000', 'bank_account_number', '12345678'));
  perform set_config('role', 'postgres', true); reset role;
  for r in select doc_type from public.subcontractor_requirements where entity_type = 'provider' and is_required loop
    insert into public.business_entity_documents (entity_id, tenant_id, doc_type, file_path, expires_at)
    values (v_e3, v_p, r.doc_type, 'br1/' || r.doc_type || '.pdf', current_date + 365);
  end loop;
  select onboarding_status into v_s from public.business_entities where id = v_e3;
  if v_s is distinct from 'submitted' then fails := fails || '[S7b unregistered provider could not complete onboarding: ' || coalesce(v_s,'null') || '] '; end if;

  -- ---- S8: register hard stop (NDIS by ABN, aged care by name, and re-checked at approval) ----------
  v_j := public.provider_register_screen('53004085616', 'Nobody Pty Ltd', null);
  if (v_j->'ndis'->>'register_loaded')::boolean or (v_j->'aged_care'->>'register_loaded')::boolean or (v_j->>'registered')::boolean then
    fails := fails || '[S8 empty registers reported as loaded or matched] ';
  end if;
  insert into public.provider_register (program, registration_number, legal_name, abn, status, source)
  values ('ndis', '4050088888', 'Harbour Registered Care Pty Ltd', '53 004 085 616', 'registered', 'BR1 test'),
         ('aged_care', 'AC-77', 'Late Find Pty Ltd', null, 'registered', 'BR1 test'),
         ('ndis', '4050099990', 'Lapsed Care Pty Ltd', '53004085648', 'revoked', 'BR1 test');
  begin
    insert into public.business_entities (tenant_id, entity_type, legal_name, abn) values (v_p, 'provider', 'Some Other Trading Name', '53004085616');
    fails := fails || '[S8b NDIS-registered ABN became a subcontractor] ';
  exception when others then if sqlerrm not like 'subcontractor_registered_provider: the NDIS provider register%' then fails := fails || '[S8b unexpected: ' || sqlerrm || '] '; end if; end;
  begin
    insert into public.business_entities (tenant_id, entity_type, legal_name) values (v_p, 'provider', 'LATE FIND');
    fails := fails || '[S8c aged-care-registered name became a subcontractor] ';
  exception when others then if sqlerrm not like 'subcontractor_registered_provider: the aged care provider register%' then fails := fails || '[S8c unexpected: ' || sqlerrm || '] '; end if; end;
  -- a revoked registration is not "registered"
  insert into public.business_entities (tenant_id, entity_type, legal_name, abn) values (v_p, 'provider', 'Lapsed Care Pty Ltd', '53004085648') returning id into v_e2;
  v_j := public.provider_register_screen(null, 'Harbour Registered Care', '4050088888');
  if not (v_j->>'registered')::boolean or v_j->'ndis'->>'matched_on' <> 'registration_number' then fails := fails || '[S8d screen did not match on number: ' || v_j::text || '] '; end if;
  -- approval re-checks the register (registered after it applied)
  update public.provider_register set status = 'registered', effective_to = null where registration_number = '4050099990';
  begin
    update public.business_entities set status = 'active' where id = v_e2;
    fails := fails || '[S8e approved a business the register now lists] ';
  exception when others then if sqlerrm not like 'subcontractor_registered_provider%' then fails := fails || '[S8e unexpected: ' || sqlerrm || '] '; end if; end;
  select count(*) into v_n from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
   where ns.nspname = 'public' and p.proname = 'provider_register_screen'
     and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'));
  if v_n <> 0 then fails := fails || '[S8f register screen callable by a client role] '; end if;

  -- ---- S9: becoming registered → verify → choose a plan → 30 days' notice → own tenancy -------------
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
  v_j := public.subcontractor_declare_registration(v_e, 'ndis', '4050012121');   -- not on the register
  v_tr := (v_j->>'transition_id')::uuid;
  if v_j->>'status' <> 'declared' then fails := fails || '[S9 unmatched declaration auto-verified] '; end if;
  begin
    perform public.subcontractor_choose_plan(v_tr, 'professional');
    fails := fails || '[S9b plan chosen before verification] ';
  exception when others then if sqlerrm <> 'registration_not_verified' then fails := fails || '[S9b unexpected: ' || sqlerrm || '] '; end if; end;
  begin
    perform public.verify_subcontractor_transition(v_tr, true);
    fails := fails || '[S9c subcontractor verified its own registration] ';
  exception when others then if sqlerrm <> 'not_authorised' then fails := fails || '[S9c unexpected: ' || sqlerrm || '] '; end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  perform public.verify_subcontractor_transition(v_tr, true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
  v_ends := public.subcontractor_choose_plan(v_tr, 'professional');
  if v_ends::date <> (now() + interval '30 days')::date then fails := fails || '[S9d notice is not 30 days] '; end if;
  -- during notice: still under PRTCAS, can't claim on its own
  begin
    perform public.set_tenant_registration('ndis', 'registered', '4050012121');
    fails := fails || '[S9e claimed registration during notice] ';
  exception when others then if sqlerrm not like 'subcontractor_cannot_register%' then fails := fails || '[S9e unexpected: ' || sqlerrm || '] '; end if; end;
  perform set_config('role', 'postgres', true); reset role;
  if public.tenant_can_claim_directly(v_ws, 'ndis') then fails := fails || '[S9f can claim directly during notice] '; end if;
  select count(*) into v_n from public.notifications where user_id = v_cli_user and type = 'subcontractor_transition';
  if v_n < 1 then fails := fails || '[S9g affected client not told] '; end if;
  select count(*) into v_n from public.notifications where user_id = v_ref and type = 'subcontractor_transition';
  if v_n < 1 then fails := fails || '[S9h referring organisation not told] '; end if;
  select count(*) into v_n from public.notifications where user_id = v_mgr and type = 'subcontractor_transition';
  if v_n < 1 then fails := fails || '[S9i PRTCAS not told] '; end if;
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
  if v_j->>'status' <> 'verified' then fails := fails || '[S9j register match not auto-verified] '; end if;
  perform public.subcontractor_choose_plan(v_tr, 'professional');
  perform set_config('role', 'postgres', true); reset role;
  if public.complete_due_subcontractor_transitions() <> 0 then fails := fails || '[S9k moved before the notice ended] '; end if;
  update public.subcontractor_transitions set notice_started_at = now() - interval '31 days', notice_ends_at = now() - interval '1 day' where id = v_tr;
  if public.complete_due_subcontractor_transitions() <> 1 then fails := fails || '[S9l due transition not completed] '; end if;
  select status || '|' || (exited_at is not null)::text into v_s from public.business_entities where id = v_e;
  if v_s <> 'exited|true' then fails := fails || '[S9m subcontractor not closed: ' || v_s || '] '; end if;
  if not public.tenant_can_claim_directly(v_ws, 'ndis') then fails := fails || '[S9n own tenancy cannot claim under its registration] '; end if;
  select umbrella_tenant_id::text into v_s from public.tenant_registrations where tenant_id = v_ws and program = 'ndis';
  if v_s is not null then fails := fails || '[S9o still under the PRTCAS umbrella] '; end if;
  select plan::text into v_s from public.tenants where id = v_ws;
  if v_s <> 'professional' then fails := fails || '[S9p chosen plan not applied: ' || v_s || '] '; end if;
  select count(*) into v_n from ndis.provider_allocations where provider_id = v_prov and status = 'active';
  if v_n <> 0 then fails := fails || '[S9q PRTCAS allocations still active after exit] '; end if;
  begin
    update public.business_entities set status = 'active' where id = v_e;
    fails := fails || '[S9r exited business reinstated as a subcontractor] ';
  exception when others then if sqlerrm not like 'subcontractor_exited%' then fails := fails || '[S9r unexpected: ' || sqlerrm || '] '; end if; end;
  select count(*) into v_n from public.audit_logs where action in ('br1_transition_declared', 'br1_transition_verified', 'br1_transition_notice_started',
                                                                  'br1_transition_cancelled', 'br1_transition_completed');
  if v_n < 6 then fails := fails || '[S9s transition steps not all audit-logged (' || v_n || ')] '; end if;

  -- ---- S10: in-house coordination unlocks at 5 clients the subcontractor onboarded -----------------
  insert into public.business_entities (tenant_id, entity_type, legal_name) values (v_p, 'provider', 'Coord Sub Pty Ltd') returning id into v_e4;
  delete from public.business_entity_members where entity_id = v_e3 and user_id = v_owner2;
  update public.profiles set tenant_id = null where id = v_owner2;
  insert into public.business_entity_members (entity_id, user_id, role, active) values (v_e4, v_owner2, 'admin', true);
  update public.business_entities set status = 'active', onboarding_status = 'active' where id = v_e4;
  v_ws := public.provision_subcontractor_workspace(v_e4);
  select provider_id into v_prov from public.business_entities where id = v_e4;
  for i in 1..5 loop
    insert into public.clients (tenant_id, name, segment, status) values (v_p, 'Onboarded ' || i, 'ndis', 'active') returning id into v_cid;
    v_cl := v_cl || v_cid;
  end loop;
  insert into ndis.provider_allocations (provider_id, participant_id, status) values (v_prov, v_cl[1], 'active');
  select id into v_mirror from public.clients where tenant_id = v_ws and source_participant_id = v_cl[1];
  -- 4 activated + 1 still submitted = 4 onboarded
  for i in 1..5 loop
    insert into public.sub_client_onboarding_requests (entity_id, tenant_id, client_name, funding, service, created_by, status, client_id)
    values (v_e4, v_p, 'Onboarded ' || i, 'ndis', 'Personal care', v_owner2, case when i <= 4 then 'activated' else 'submitted' end, case when i <= 4 then v_cl[i] end);
  end loop;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_owner2, 'role', 'authenticated')::text, true);
  v_j := public.subcontractor_coordination_status(v_e4);
  if (v_j->>'onboarded_clients')::int <> 4 or (v_j->>'unlocked')::boolean then fails := fails || '[S10 progress wrong below 5: ' || v_j::text || '] '; end if;
  perform set_config('role', 'postgres', true); reset role;
  begin
    insert into public.coordinator_assignments (tenant_id, user_id, client_id) values (v_ws, v_owner2, v_mirror);
    fails := fails || '[S10b in-house coordination before 5 onboarded clients] ';
  exception when others then if sqlerrm not like 'subcontractor_coordination_locked%' then fails := fails || '[S10b unexpected: ' || sqlerrm || '] '; end if; end;
  update public.sub_client_onboarding_requests set status = 'activated', client_id = v_cl[5] where entity_id = v_e4 and status = 'submitted';
  insert into public.coordinator_assignments (tenant_id, user_id, client_id) values (v_ws, v_owner2, v_mirror);
  select count(*) into v_n from public.coordinator_assignments where tenant_id = v_ws and ended_at is null;
  if v_n <> 1 then fails := fails || '[S10c coordination not allowed at 5] '; end if;
  -- drops back below 5: the running assignment continues, nothing new
  update public.clients set status = 'inactive' where id = v_cl[2];
  select count(*) into v_n from public.coordinator_assignments where tenant_id = v_ws and ended_at is null;
  if v_n <> 1 then fails := fails || '[S10d existing assignment stopped when the count dropped] '; end if;
  begin
    insert into public.coordinator_assignments (tenant_id, user_id, client_id, program_type) values (v_ws, v_owner2, v_mirror, 'hcp');
    fails := fails || '[S10e new coordination after the count dropped below 5] ';
  exception when others then if sqlerrm not like 'subcontractor_coordination_locked%' then fails := fails || '[S10e unexpected: ' || sqlerrm || '] '; end if; end;
  -- an ordinary organisation's in-house coordination is not affected
  insert into public.clients (tenant_id, name, segment, status) values (v_plain, 'Plain Client', 'ndis', 'active') returning id into v_plain_client;
  insert into public.coordinator_assignments (tenant_id, user_id, client_id) values (v_plain, v_plain_admin, v_plain_client);

  -- ---- S11: house rules for the functions this migration added -------------------------------------
  select count(*) into v_n from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
   where ns.nspname = 'public' and p.prosecdef
     and (p.proname like '%subcontractor%' or p.proname in ('_prtcas_tenant_id', '_is_prtcas_staff', 'provider_register_screen',
          'tg_tenant_registrations_subcontractor_unregistered', 'tg_provider_allocations_onboarded', 'recompute_entity_onboarding', 'update_my_onboarding'))
     and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%');
  if v_n <> 0 then fails := fails || '[S11 ' || v_n || ' SECURITY DEFINER functions without a pinned search_path] '; end if;
  select count(*) into v_n from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
   where ns.nspname = 'public' and p.provolatile <> 'v'
     and p.proname in ('tg_business_entities_prtcas_only', 'tg_business_entities_workspace_unregistered', 'tg_business_entities_notify_referrer',
                       'tg_tenant_registrations_subcontractor_unregistered', 'tg_ndis_providers_subcontractor_unregistered',
                       'tg_business_entity_members_not_registered', 'tg_provider_allocations_onboarded', 'tg_subcontractor_claims_onboarded',
                       'recompute_entity_onboarding', 'update_my_onboarding', 'refer_provider_subcontractor', 'subcontractor_declare_registration',
                       'verify_subcontractor_transition', 'subcontractor_choose_plan', 'cancel_subcontractor_transition',
                       'complete_due_subcontractor_transitions', 'tg_subcontractor_coordination_unlock',
                       '_notify_subcontractor_transition', '_notify_subcontractor_clients');
  if v_n <> 0 then fails := fails || '[S11b ' || v_n || ' writing functions not VOLATILE] '; end if;
  select count(*) into v_n from public._tables_missing_auditor_write_trigger() t where t.tablename = 'subcontractor_transitions';
  if v_n <> 0 then fails := fails || '[S11c auditor write block missing on subcontractor_transitions] '; end if;

  if fails <> '' then raise exception 'SUBCONTRACTOR RULE (BR-1) REGRESSION FAILED: %', fails; end if;
  raise notice 'subcontractor rule (BR-1) regression: all checks passed';
end $$;

rollback;

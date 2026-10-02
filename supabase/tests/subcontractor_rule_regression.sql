-- BR-1 regression (20261002020600_subcontractor_unregistered_prtcas_only.sql, docs/business-rules.md).
-- Owner rule, no exceptions: a subcontractor signs up and operates only under PRTCAS, as a provider that is
-- NOT NDIS- or aged-care-registered. Every assertion is a refusal the database must make on its own,
-- whatever the caller and whatever the UI did.

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_p uuid; v_o uuid; v_r uuid; v_fresh uuid;
  v_owner uuid; v_owner2 uuid; v_reg_admin uuid;
  v_e uuid; v_e2 uuid; v_e3 uuid; v_ws uuid; v_prov uuid;
  v_n int; v_s text; r record;
  fails text := '';
begin
  -- ---- fixtures ------------------------------------------------------------------------------------
  insert into public.tenants (name, slug, plan) values ('BR1 PRTCAS', 'br1p-' || substr(md5(random()::text),1,8), 'business') returning id into v_p;
  update public.tenants set is_platform = false where is_platform and id <> v_p;
  update public.tenants set is_platform = true where id = v_p;
  insert into public.tenants (name, slug, plan) values ('BR1 Independent Co', 'br1o-' || substr(md5(random()::text),1,8), 'starter') returning id into v_o;
  insert into public.tenants (name, slug, plan) values ('BR1 Registered Co', 'br1r-' || substr(md5(random()::text),1,8), 'starter') returning id into v_r;
  -- Both pre-date this transaction: they are somebody's existing tenancy, not a freshly minted workspace.
  update public.tenants set created_at = now() - interval '30 days' where id in (v_o, v_r);
  insert into public.tenant_registrations (tenant_id, program, status, registration_number, verified_at)
  values (v_r, 'ndis', 'registered', '4050077777', now());

  v_owner := gen_random_uuid(); v_owner2 := gen_random_uuid(); v_reg_admin := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 'br1-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'
    from unnest(array[v_owner, v_owner2, v_reg_admin]) u;
  insert into public.profiles (id, full_name) values (v_owner, 'Sub Owner'), (v_owner2, 'Sub Owner Two')
    on conflict (id) do update set tenant_id = null, full_name = excluded.full_name;
  insert into public.profiles (id, tenant_id, full_name) values (v_reg_admin, v_r, 'Registered Admin')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role) values (v_reg_admin, 'company_admin') on conflict do nothing;

  -- ---- S1: only the PRTCAS platform tenant can hold a subcontractor ------------------------------
  begin
    insert into public.business_entities (tenant_id, entity_type, legal_name) values (v_o, 'provider', 'Elsewhere Pty Ltd');
    fails := fails || '[S1 another tenant created a subcontractor] ';
  exception when others then if sqlerrm not like 'subcontractor_prtcas_only%' then fails := fails || '[S1 unexpected: ' || sqlerrm || '] '; end if; end;

  -- ---- S2: a subcontractor can't declare an NDIS registration --------------------------------------
  begin
    insert into public.business_entities (tenant_id, entity_type, legal_name, ndis_registration_id) values (v_p, 'provider', 'Registered Pty Ltd', '4050012345');
    fails := fails || '[S2 registered subcontractor accepted] ';
  exception when others then if sqlerrm not like 'subcontractor_registered_provider%' then fails := fails || '[S2 unexpected: ' || sqlerrm || '] '; end if; end;
  begin
    insert into public.business_entities (tenant_id, entity_type, legal_name, ndis_registration_id) values (v_p, 'plan_management', 'Registered PM', '4050012345');
    fails := fails || '[S2b registered PM subcontractor accepted] ';
  exception when others then if sqlerrm not like 'subcontractor_registered_provider%' then fails := fails || '[S2b unexpected: ' || sqlerrm || '] '; end if; end;

  -- S3: the happy path — PRTCAS-held, unregistered (a blank registration is stored as NULL)
  insert into public.business_entities (tenant_id, entity_type, legal_name, ndis_registration_id, status, onboarding_status)
  values (v_p, 'provider', 'GreenLeaf Pty Ltd', '  ', 'invited', 'submitted') returning id into v_e;
  select ndis_registration_id into v_s from public.business_entities where id = v_e;
  if v_s is not null then fails := fails || '[S3 blank registration stored as ' || v_s || '] '; end if;
  select count(*) into v_n from pg_constraint where conname = 'business_entities_never_registered';
  if v_n <> 1 then fails := fails || '[S3b CHECK constraint missing] '; end if;

  -- ---- S4: a subcontractor can't be moved to another tenant ----------------------------------------
  begin
    update public.business_entities set tenant_id = v_o where id = v_e;
    fails := fails || '[S4 subcontractor moved to another tenant] ';
  exception when others then if sqlerrm not like 'subcontractor_prtcas_only%' then fails := fails || '[S4 unexpected: ' || sqlerrm || '] '; end if; end;

  -- ---- S5: approval provisions a workspace declared unregistered-under-PRTCAS for both programs ----
  insert into public.business_entity_members (entity_id, user_id, role, active) values (v_e, v_owner, 'owner', true);
  v_ws := public.provision_subcontractor_workspace(v_e);
  select count(*) into v_n from public.tenant_registrations
   where tenant_id = v_ws and status = 'unregistered' and umbrella_tenant_id = v_p and registration_number is null;
  if v_n <> 2 then fails := fails || '[S5 workspace not declared unregistered under PRTCAS (' || v_n || ')] '; end if;
  select provider_id into v_prov from public.business_entities where id = v_e;

  -- ---- S6: the workspace is locked — not moved, not detached ---------------------------------------
  insert into public.tenants (name, slug, plan) values ('BR1 fresh', 'br1f-' || substr(md5(random()::text),1,8), 'starter') returning id into v_fresh;
  begin
    update public.business_entities set own_tenant_id = v_fresh where id = v_e;
    fails := fails || '[S6 workspace re-pointed] ';
  exception when others then if sqlerrm not like 'subcontractor_workspace_locked%' then fails := fails || '[S6 unexpected: ' || sqlerrm || '] '; end if; end;
  begin
    update public.business_entities set own_tenant_id = null where id = v_e;
    fails := fails || '[S6b workspace detached] ';
  exception when others then if sqlerrm not like 'subcontractor_workspace_locked%' then fails := fails || '[S6b unexpected: ' || sqlerrm || '] '; end if; end;

  -- ---- S7: an existing tenancy can't be converted into a subcontractor ----------------------------
  begin
    insert into public.business_entities (tenant_id, entity_type, legal_name, own_tenant_id) values (v_p, 'provider', 'Convert Me Pty Ltd', v_o);
    fails := fails || '[S7 existing tenant converted into a subcontractor] ';
  exception when others then if sqlerrm not like 'subcontractor_workspace_locked%' then fails := fails || '[S7 unexpected: ' || sqlerrm || '] '; end if; end;

  -- ---- S8: a registered provider's tenancy can't be made a subcontractor ---------------------------
  begin
    insert into public.business_entities (tenant_id, entity_type, legal_name, own_tenant_id) values (v_p, 'provider', 'Registered Co', v_r);
    fails := fails || '[S8 registered tenant made a subcontractor] ';
  exception when others then if sqlerrm not like 'subcontractor_registered_provider%' then fails := fails || '[S8 unexpected: ' || sqlerrm || '] '; end if; end;
  -- … even a freshly created one that has declared a registration
  insert into public.tenant_registrations (tenant_id, program, status, registration_number) values (v_fresh, 'aged_care', 'registered', 'AC-1');
  begin
    insert into public.business_entities (tenant_id, entity_type, legal_name, own_tenant_id) values (v_p, 'provider', 'Fresh Registered', v_fresh);
    fails := fails || '[S8b registered fresh tenant made a subcontractor] ';
  exception when others then if sqlerrm not like 'subcontractor_registered_provider%' then fails := fails || '[S8b unexpected: ' || sqlerrm || '] '; end if; end;

  -- ---- S9: PRTCAS's own tenant is never a subcontractor workspace; workspaces are never shared ----
  begin
    insert into public.business_entities (tenant_id, entity_type, legal_name, own_tenant_id) values (v_p, 'provider', 'Self Pty Ltd', v_p);
    fails := fails || '[S9 PRTCAS tenant used as a workspace] ';
  exception when others then if sqlerrm not like 'subcontractor_workspace_locked%' then fails := fails || '[S9 unexpected: ' || sqlerrm || '] '; end if; end;
  begin
    insert into public.business_entities (tenant_id, entity_type, legal_name, own_tenant_id) values (v_p, 'provider', 'Share Pty Ltd', v_ws);
    fails := fails || '[S9b workspace shared between two subcontractors] ';
  exception when others then null; end;

  -- ---- S10: the subcontractor can't switch to operating independently -----------------------------
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
  if public.get_user_tenant_id(v_owner) is distinct from v_ws then fails := fails || '[S10 fixture: owner not in workspace] '; end if;
  begin
    perform public.set_tenant_registration('ndis', 'registered', '4050011111');
    fails := fails || '[S10 subcontractor self-declared NDIS registration] ';
  exception when others then if sqlerrm not like 'subcontractor_cannot_register%' then fails := fails || '[S10 unexpected: ' || sqlerrm || '] '; end if; end;
  begin
    perform public.set_tenant_registration('aged_care', 'registered', 'AC-2');
    fails := fails || '[S10b subcontractor self-declared aged-care registration] ';
  exception when others then if sqlerrm not like 'subcontractor_cannot_register%' then fails := fails || '[S10b unexpected: ' || sqlerrm || '] '; end if; end;
  perform public.set_tenant_registration('ndis', 'unregistered');   -- declaring unregistered is fine
  perform set_config('role', 'postgres', true); reset role;
  begin
    update public.tenant_registrations set status = 'registered', registration_number = '4050011111', verified_at = now()
     where tenant_id = v_ws and program = 'ndis';
    fails := fails || '[S10c workspace registration flipped directly] ';
  exception when others then if sqlerrm not like 'subcontractor_cannot_register%' then fails := fails || '[S10c unexpected: ' || sqlerrm || '] '; end if; end;
  if public.tenant_can_claim_directly(v_ws, 'ndis') or public.tenant_can_claim_directly(v_ws, 'aged_care') then
    fails := fails || '[S10d subcontractor workspace can claim directly] ';
  end if;
  select umbrella_tenant_id::text into v_s from public.tenant_registrations where tenant_id = v_ws and program = 'ndis';
  if v_s is distinct from v_p::text then fails := fails || '[S10e workspace umbrella is not PRTCAS] '; end if;

  -- ---- S11: the linked NDIS provider record can't claim registration -------------------------------
  if v_prov is null then
    fails := fails || '[S11 fixture: provider link missing] ';
  else
    begin
      update ndis.providers set ndis_registration_status = 'Registered' where id = v_prov;
      fails := fails || '[S11 subcontractor provider marked registered] ';
    exception when others then if sqlerrm not like 'subcontractor_registered_provider%' then fails := fails || '[S11 unexpected: ' || sqlerrm || '] '; end if; end;
    update ndis.providers set ndis_registration_status = 'unregistered' where id = v_prov;
  end if;

  -- ---- S12: a registered provider's login can't run a subcontractor --------------------------------
  begin
    insert into public.business_entity_members (entity_id, user_id, role, active) values (v_e, v_reg_admin, 'admin', true);
    fails := fails || '[S12 registered provider admin made a subcontractor admin] ';
  exception when others then if sqlerrm not like 'subcontractor_registered_provider%' then fails := fails || '[S12 unexpected: ' || sqlerrm || '] '; end if; end;

  -- ---- S13: onboarding refuses a registration and no longer requires one ---------------------------
  insert into public.business_entities (tenant_id, entity_type, legal_name, status, onboarding_status)
  values (v_p, 'provider', 'Sunrise Supports Pty Ltd', 'invited', 'onboarding') returning id into v_e3;
  insert into public.business_entity_members (entity_id, user_id, role, active) values (v_e3, v_owner2, 'owner', true);
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_owner2, 'role', 'authenticated')::text, true);
  begin
    perform public.update_my_onboarding(v_e3, '{"ndis_registration_id":"4050012345"}'::jsonb);
    fails := fails || '[S13 onboarding stored a registration] ';
  exception when others then if sqlerrm not like 'subcontractor_registered_provider%' then fails := fails || '[S13 unexpected: ' || sqlerrm || '] '; end if; end;
  perform public.update_my_onboarding(v_e3, jsonb_build_object(
    'abn', '51824753556', 'registered_address', '1 Test St', 'contact_email', 'owner@example.test',
    'bank_account_name', 'Sunrise', 'bank_bsb', '062000', 'bank_account_number', '12345678'));
  perform set_config('role', 'postgres', true); reset role;
  for r in select doc_type from public.subcontractor_requirements where entity_type = 'provider' and is_required loop
    insert into public.business_entity_documents (entity_id, tenant_id, doc_type, file_path, expires_at)
    values (v_e3, v_p, r.doc_type, 'br1/' || r.doc_type || '.pdf', current_date + 365);
  end loop;
  select onboarding_status into v_s from public.business_entities where id = v_e3;
  if v_s is distinct from 'submitted' then fails := fails || '[S13b unregistered provider could not complete onboarding: ' || coalesce(v_s,'null') || '] '; end if;

  -- ---- S14: house rules for the functions this migration added -------------------------------------
  select count(*) into v_n from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
   where ns.nspname = 'public' and p.prosecdef
     and p.proname in ('_prtcas_tenant_id','_prtcas_ndis_registration_number','tg_business_entities_prtcas_only',
                       'tg_business_entities_workspace_unregistered','tg_tenant_registrations_subcontractor_unregistered',
                       'tg_ndis_providers_subcontractor_unregistered','tg_business_entity_members_not_registered',
                       'recompute_entity_onboarding','update_my_onboarding','pm_export_ndia_claims','pm_reexport_ndia_batch')
     and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%');
  if v_n <> 0 then fails := fails || '[S14 ' || v_n || ' SECURITY DEFINER functions without a pinned search_path] '; end if;
  select count(*) into v_n from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
   where ns.nspname = 'public' and p.provolatile <> 'v'
     and p.proname in ('tg_business_entities_prtcas_only','tg_business_entities_workspace_unregistered',
                       'tg_tenant_registrations_subcontractor_unregistered','tg_ndis_providers_subcontractor_unregistered',
                       'tg_business_entity_members_not_registered','recompute_entity_onboarding','update_my_onboarding',
                       'pm_export_ndia_claims','pm_reexport_ndia_batch');
  if v_n <> 0 then fails := fails || '[S14b ' || v_n || ' writing functions not VOLATILE] '; end if;
  select count(*) into v_n from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
   where ns.nspname = 'public' and p.proname in ('_prtcas_tenant_id','_prtcas_ndis_registration_number','_claims_registration')
     and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'));
  if v_n <> 0 then fails := fails || '[S14c internal helper callable by a client role] '; end if;

  if fails <> '' then raise exception 'SUBCONTRACTOR RULE (BR-1) REGRESSION FAILED: %', fails; end if;
  raise notice 'subcontractor rule (BR-1) regression: all checks passed';
end $$;

rollback;

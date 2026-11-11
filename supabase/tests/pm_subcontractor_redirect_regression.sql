-- A PRTCAS subcontractor must bill through PRTCAS. Runs in CI against a database built from migrations.
--
-- When the provider is on PRTCAS's subcontractor list, PRTCAS takes its umbrella fee — so a plan
-- manager must never approve, pay or NDIA-claim that subcontractor's DIRECT invoice. PRTCAS's own
-- invoice for the same work, and any independent provider's invoice, go through untouched.

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_p uuid; v_e uuid; v_sub uuid; v_sub_provider uuid; v_admin uuid;
  v_direct uuid; v_via uuid; v_indep uuid; v_batch uuid; v_n int; v_b boolean;
  fails text := '';
begin
  -- ---- fixtures ----------------------------------------------------------------------------------
  insert into public.tenants (name, slug, plan) values ('PRTCAS test', 'rdr-' || substr(md5(random()::text),1,8), 'starter') returning id into v_t;
  -- BR-1 (20261002020600): only the PRTCAS platform tenant may hold subcontractors — this scratch
  -- umbrella plays PRTCAS for the length of the (rolled-back) transaction.
  update public.tenants set is_platform = false where is_platform and id <> v_t;
  update public.tenants set is_platform = true where id = v_t;
  v_admin := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  values (v_admin, 'rdr-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated');
  insert into public.profiles (id, tenant_id, full_name) values (v_admin, null, 'PM Admin') on conflict (id) do update set tenant_id = null;

  insert into public.clients (tenant_id, name, segment, status) values (v_t, 'RDR Participant', 'ndis', 'active') returning id into v_p;
  insert into public.business_entities (tenant_id, entity_type, legal_name, status) values (v_t, 'plan_management', 'Independent PM', 'active') returning id into v_e;
  insert into public.business_entity_members (entity_id, user_id, role, active) values (v_e, v_admin, 'owner', true);
  insert into public.participant_engagements (tenant_id, participant_id, entity_id, service_kind, status) values (v_t, v_p, v_e, 'pm', 'active');

  -- A PRTCAS subcontractor (provider entity on the subcontractor list).
  insert into ndis.providers (entity_name) values ('GreenLeaf Gardens') returning id into v_sub_provider;
  insert into public.business_entities (tenant_id, entity_type, legal_name, abn, status, provider_id)
  values (v_t, 'provider', 'GreenLeaf Gardens Pty Ltd', '51 824 753 556', 'active', v_sub_provider) returning id into v_sub;

  -- 1) the subcontractor invoicing the plan manager directly
  insert into public.invoices (tenant_id, invoice_number, subtotal, total, invoice_type) values (v_t, 'GL-DIRECT-1', 200, 200, 'payable') returning id into v_direct;
  insert into public.pm_invoice_reviews (tenant_id, invoice_id, participant_id, entity_id, provider_id, decision)
  values (v_t, v_direct, v_p, v_e, v_sub_provider, 'pending')
  on conflict (invoice_id) do update set provider_id = excluded.provider_id, entity_id = excluded.entity_id, participant_id = excluded.participant_id, decision = 'pending';
  -- 2) PRTCAS's own invoice for the subcontracted work (the legitimate route)
  insert into public.invoices (tenant_id, invoice_number, subtotal, total, invoice_type, source_type, source_id)
  values (v_t, 'PRT-SC-1', 200, 200, 'invoice', 'subcontractor_claim', gen_random_uuid()) returning id into v_via;
  insert into public.pm_invoice_reviews (tenant_id, invoice_id, participant_id, entity_id, provider_id, decision)
  values (v_t, v_via, v_p, v_e, v_sub_provider, 'pending')
  on conflict (invoice_id) do update set provider_id = excluded.provider_id, entity_id = excluded.entity_id, participant_id = excluded.participant_id, decision = 'pending';
  -- 3) an independent provider
  insert into public.invoices (tenant_id, invoice_number, subtotal, total, invoice_type) values (v_t, 'IND-1', 150, 150, 'payable') returning id into v_indep;
  insert into public.pm_invoice_reviews (tenant_id, invoice_id, participant_id, entity_id, decision)
  values (v_t, v_indep, v_p, v_e, 'pending')
  on conflict (invoice_id) do update set provider_id = null, entity_id = excluded.entity_id, participant_id = excluded.participant_id, decision = 'pending';

  -- ---- S1: a subcontractor's direct invoice cannot be approved -----------------------------------
  begin
    update public.pm_invoice_reviews set decision = 'approved' where invoice_id = v_direct;
    fails := fails || coalesce('[S1 direct subcontractor invoice approved] ', '[pm_subcontractor_redirect_regression.sql:57 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'subcontractor_must_bill_via_prtcas' then fails := fails || coalesce('[S1 unexpected: ' || sqlerrm || '] ', '[pm_subcontractor_redirect_regression.sql:58 failure (message had a NULL part)]'); end if; end;

  -- ---- S2: it can be sent back ---------------------------------------------------------------------
  update public.pm_invoice_reviews set decision = 'rejected', reasoning = 'PRTCAS subcontractor — bill through PRTCAS' where invoice_id = v_direct;

  -- ---- S3: PRTCAS's invoice for the same work, and an independent provider's, approve normally -----
  update public.pm_invoice_reviews set decision = 'approved' where invoice_id in (v_via, v_indep);
  select count(*) into v_n from public.pm_invoice_reviews where invoice_id in (v_via, v_indep) and decision = 'approved';
  if v_n <> 2 then fails := fails || coalesce('[S3 legitimate invoices not approvable] ', '[pm_subcontractor_redirect_regression.sql:66 failure (message had a NULL part)]'); end if;

  -- ---- S4: the plan manager is told who to pay, and which invoice must be redirected --------------
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  select must_bill_via_prtcas into v_b from public.get_pm_invoice_payees(v_e) where invoice_id = v_direct;
  if v_b is distinct from true then fails := fails || coalesce('[S4a direct subcontractor invoice not flagged] ', '[pm_subcontractor_redirect_regression.sql:72 failure (message had a NULL part)]'); end if;
  select via_prtcas_subcontractor and not must_bill_via_prtcas into v_b from public.get_pm_invoice_payees(v_e) where invoice_id = v_via;
  if v_b is distinct from true then fails := fails || coalesce('[S4b PRTCAS invoice not marked pay-PRTCAS] ', '[pm_subcontractor_redirect_regression.sql:74 failure (message had a NULL part)]'); end if;
  select not via_prtcas_subcontractor and not must_bill_via_prtcas into v_b from public.get_pm_invoice_payees(v_e) where invoice_id = v_indep;
  if v_b is distinct from true then fails := fails || coalesce('[S4c independent provider not marked pay-in-full] ', '[pm_subcontractor_redirect_regression.sql:76 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'postgres', true);

  -- ---- S5: an invoice approved before this rule still can't be claimed or paid --------------------
  set local session_replication_role = replica;      -- simulate a pre-rule approval
  update public.pm_invoice_reviews set decision = 'approved' where invoice_id = v_direct;
  set local session_replication_role = origin;
  begin
    insert into public.pm_ndia_claims (entity_id, tenant_id, invoice_id, participant_id, claim_reference, support_item_number,
      delivered_from, delivered_to, hours, unit_price, total, created_by)
    values (v_e, v_t, v_direct, v_p, 'GL-DIRECT-1-1', '01_011_0107_1_1', '2026-08-12', '2026-08-12', 2, 60, 120, v_admin);
    fails := fails || coalesce('[S5a NDIA claim created for a direct subcontractor invoice] ', '[pm_subcontractor_redirect_regression.sql:87 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'subcontractor_must_bill_via_prtcas' then fails := fails || coalesce('[S5a unexpected: ' || sqlerrm || '] ', '[pm_subcontractor_redirect_regression.sql:88 failure (message had a NULL part)]'); end if; end;

  insert into public.pm_payment_batches (tenant_id, entity_id, batch_number) values (v_t, v_e, 'RDR-1') returning id into v_batch;
  begin
    insert into public.pm_payment_batch_items (batch_id, tenant_id, invoice_id, amount) values (v_batch, v_t, v_direct, 200);
    fails := fails || coalesce('[S5b direct subcontractor invoice put in a payment run] ', '[pm_subcontractor_redirect_regression.sql:93 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'subcontractor_must_bill_via_prtcas' then fails := fails || coalesce('[S5b unexpected: ' || sqlerrm || '] ', '[pm_subcontractor_redirect_regression.sql:94 failure (message had a NULL part)]'); end if; end;
  insert into public.pm_payment_batch_items (batch_id, tenant_id, invoice_id, amount) values (v_batch, v_t, v_via, 200);   -- paying PRTCAS is fine

  reset role;
  if fails is distinct from '' then
    raise exception 'SUBCONTRACTOR REDIRECT REGRESSION FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'subcontractor redirect regression: all checks passed';
end $$;

rollback;

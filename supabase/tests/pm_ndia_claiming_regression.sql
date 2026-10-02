-- Plan-manager NDIA claiming regression. Runs in CI against a database built from migrations.
--
-- The PM firm is a PRTCAS subcontractor and claims under PRTCAS's NDIS registration (BR-1). The assertions are refusals:
-- only the firm's admins act; nothing is claimed before approval, above the price cap, beyond the
-- invoice, or twice; NDIS numbers leave the database only through export; PRTCAS staff can't see
-- the firm's claims.

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_other_t uuid; v_p uuid; v_inv uuid; v_e uuid; v_e2 uuid;
  v_admin uuid; v_member uuid; v_x uuid; v_staff uuid; v_rev uuid;
  v_n int; v_ids uuid[]; v_res jsonb; v_txt text; v_claim1 uuid; v_claim2 uuid;
  fails text := '';
begin
  -- ---- fixtures ----------------------------------------------------------------------------------
  insert into public.tenants (name, slug, plan) values ('PMC Umbrella', 'pmc-' || substr(md5(random()::text),1,8), 'starter') returning id into v_t;
  -- BR-1 (20261002020600): only the PRTCAS platform tenant may hold subcontractors — this scratch
  -- umbrella plays PRTCAS for the length of the (rolled-back) transaction.
  update public.tenants set is_platform = false where is_platform and id <> v_t;
  update public.tenants set is_platform = true where id = v_t;
  insert into public.tenants (name, slug, plan) values ('PMC Other', 'pmo-' || substr(md5(random()::text),1,8), 'starter') returning id into v_other_t;

  v_admin := gen_random_uuid(); v_member := gen_random_uuid(); v_x := gen_random_uuid(); v_staff := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 'pmc-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'
    from unnest(array[v_admin, v_member, v_x, v_staff]) u;
  insert into public.profiles (id, tenant_id, full_name) values
    (v_admin, null, 'PM Admin'), (v_member, null, 'PM Member'), (v_x, v_other_t, 'Other PM Admin'), (v_staff, v_t, 'PRTCAS Staff')
    on conflict (id) do update set tenant_id = excluded.tenant_id;
  insert into public.user_roles (user_id, role) values (v_staff, 'company_admin') on conflict do nothing;

  insert into public.clients (tenant_id, name, segment, status, ndis_number) values (v_t, 'PMC Participant', 'ndis', 'active', '431234567')
    returning id into v_p;
  -- Encrypted-at-rest trigger may already have moved the number; make sure the ciphertext exists either way.
  update public.clients set ndis_number_enc = coalesce(ndis_number_enc, pgp_sym_encrypt('431234567', public._pii_key())), ndis_number = null where id = v_p;

  insert into public.business_entities (tenant_id, entity_type, legal_name, status)
  values (v_t, 'plan_management', 'Precision PM Pty Ltd', 'active') returning id into v_e;
  insert into public.business_entities (tenant_id, entity_type, legal_name, status)
  values (v_t, 'plan_management', 'Other PM Pty Ltd', 'active') returning id into v_e2;
  insert into public.business_entity_members (entity_id, user_id, role, active) values
    (v_e, v_admin, 'owner', true), (v_e, v_member, 'member', true), (v_e2, v_x, 'owner', true);
  insert into public.participant_engagements (tenant_id, participant_id, entity_id, service_kind, status) values (v_t, v_p, v_e, 'pm', 'active');

  -- The national catalogue may already hold this item; the test item is private to the run.
  insert into ndis.papl_catalogue (item_number, item_name, unit, price_national, price_remote, effective_from)
  values ('99_PMC_TEST_1', 'PMC regression item', 'H', 67.56, 94.58, '2020-07-01');

  insert into public.invoices (tenant_id, invoice_number, subtotal, total, invoice_type)
  values (v_t, 'INV-PMC-1', 500, 500, 'payable') returning id into v_inv;
  insert into public.pm_invoice_reviews (tenant_id, invoice_id, participant_id, entity_id, decision)
  values (v_t, v_inv, v_p, v_e, 'pending') on conflict (invoice_id) do update set decision = 'pending', entity_id = excluded.entity_id, participant_id = excluded.participant_id
  returning id into v_rev;

  perform set_config('role', 'authenticated', true);

  -- ---- P1: another firm's admin cannot claim this firm's invoice ----------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_x, 'role', 'authenticated')::text, true);
  begin
    perform public.pm_draft_ndia_claims(v_inv, '[{"support_item_number":"99_PMC_TEST_1","delivered_from":"2026-08-12","hours":3,"unit_price":67.56}]');
    fails := fails || '[P1 another firm drafted a claim] ';
  exception when others then if sqlerrm <> 'not_authorised' then fails := fails || '[P1 unexpected: ' || sqlerrm || '] '; end if; end;

  -- ---- P2: a plain member cannot claim ------------------------------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_member, 'role', 'authenticated')::text, true);
  begin
    perform public.pm_draft_ndia_claims(v_inv, '[{"support_item_number":"99_PMC_TEST_1","delivered_from":"2026-08-12","hours":3,"unit_price":67.56}]');
    fails := fails || '[P2 a non-admin member drafted a claim] ';
  exception when others then if sqlerrm <> 'not_authorised' then fails := fails || '[P2 unexpected: ' || sqlerrm || '] '; end if; end;

  -- ---- P3: nothing is claimed before the invoice is approved -------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  begin
    perform public.pm_draft_ndia_claims(v_inv, '[{"support_item_number":"99_PMC_TEST_1","delivered_from":"2026-08-12","hours":3,"unit_price":67.56}]');
    fails := fails || '[P3 claimed an unapproved invoice] ';
  exception when others then if sqlerrm <> 'invoice_not_approved' then fails := fails || '[P3 unexpected: ' || sqlerrm || '] '; end if; end;

  perform set_config('role', 'postgres', true);
  update public.pm_invoice_reviews set decision = 'approved' where id = v_rev;
  perform set_config('role', 'authenticated', true);

  -- ---- P4: over the price cap is refused ----------------------------------------------------------
  begin
    perform public.pm_draft_ndia_claims(v_inv, '[{"support_item_number":"99_PMC_TEST_1","delivered_from":"2026-08-12","hours":3,"unit_price":80}]');
    fails := fails || '[P4 over-cap line accepted] ';
  exception when others then if sqlerrm not like 'over_price_cap:%' then fails := fails || '[P4 unexpected: ' || sqlerrm || '] '; end if; end;

  -- ---- P5: lines may not claim more than the invoice ----------------------------------------------
  begin
    perform public.pm_draft_ndia_claims(v_inv, '[{"support_item_number":"99_PMC_TEST_1","delivered_from":"2026-08-12","hours":10,"unit_price":67.56}]');
    fails := fails || '[P5 claimed beyond the invoice total] ';
  exception when others then if sqlerrm not like 'claims_exceed_invoice:%' then fails := fails || '[P5 unexpected: ' || sqlerrm || '] '; end if; end;

  -- ---- P6: quantity XOR hours ---------------------------------------------------------------------
  begin
    perform public.pm_draft_ndia_claims(v_inv, '[{"support_item_number":"99_PMC_TEST_1","delivered_from":"2026-08-12","hours":1,"quantity":1,"unit_price":10}]');
    fails := fails || '[P6 quantity and hours both accepted] ';
  exception when others then if sqlerrm <> 'quantity_or_hours' then fails := fails || '[P6 unexpected: ' || sqlerrm || '] '; end if; end;

  -- ---- P7: a valid claim drafts every line, atomically -------------------------------------------
  v_n := public.pm_draft_ndia_claims(v_inv, '[
    {"support_item_number":"99_PMC_TEST_1","delivered_from":"2026-08-12","hours":3,"unit_price":67.56},
    {"support_item_number":"99_PMC_TEST_1","delivered_from":"2026-08-13","delivered_to":"2026-08-13","hours":4,"unit_price":67.56}]');
  if v_n <> 2 then fails := fails || '[P7a expected 2 drafted lines, got ' || v_n || '] '; end if;
  select array_agg(id order by claim_reference) into v_ids from public.get_pm_ndia_claims(v_e) where status = 'draft';
  if coalesce(cardinality(v_ids), 0) <> 2 then fails := fails || '[P7b drafts not readable by the firm] '; end if;
  v_claim1 := v_ids[1]; v_claim2 := v_ids[2];

  -- ---- P8: an invoice can't be claimed twice ------------------------------------------------------
  begin
    perform public.pm_draft_ndia_claims(v_inv, '[{"support_item_number":"99_PMC_TEST_1","delivered_from":"2026-08-14","hours":1,"unit_price":20}]');
    fails := fails || '[P8 double claim accepted] ';
  exception when others then if sqlerrm <> 'already_claimed' then fails := fails || '[P8 unexpected: ' || sqlerrm || '] '; end if; end;

  -- ---- P9: export needs PRTCAS's NDIS registration (the firm holds none — BR-1) -------------------
  begin
    perform * from public.pm_export_ndia_claims(v_e, v_ids);
    fails := fails || '[P9 exported without a registration number] ';
  exception when others then if sqlerrm <> 'registration_number_missing' then fails := fails || '[P9 unexpected: ' || sqlerrm || '] '; end if; end;
  perform set_config('role', 'postgres', true);
  insert into public.tenant_registrations (tenant_id, program, status, registration_number, verified_at)
  values (v_t, 'ndis', 'registered', '4050012345', now())
  on conflict (tenant_id, program) do update set status = 'registered', registration_number = excluded.registration_number, verified_at = now();
  perform set_config('role', 'authenticated', true);

  -- ---- P10: export marks lines exported and returns the decrypted NDIS number ---------------------
  select count(*), min(ndis_number) || '|' || min(registration_number) into v_n, v_txt from public.pm_export_ndia_claims(v_e, v_ids);
  if v_n <> 2 then fails := fails || '[P10a export returned ' || v_n || ' rows] '; end if;
  if v_txt is distinct from '431234567|4050012345' then fails := fails || '[P10b wrong NDIS/registration in export: ' || coalesce(v_txt,'null') || '] '; end if;
  begin
    perform * from public.pm_export_ndia_claims(v_e, v_ids);
    fails := fails || '[P10c the same lines exported twice] ';
  exception when others then if sqlerrm <> 'claims_not_exportable' then fails := fails || '[P10c unexpected: ' || sqlerrm || '] '; end if; end;

  -- ---- P11: outcomes update only this firm's exported lines ----------------------------------------
  v_res := public.pm_record_ndia_outcomes(v_e, '[
    {"claim_reference":"INV-PMC-1-1","status":"paid","amount":202.68},
    {"claim_reference":"INV-PMC-1-2","status":"rejected","reject_code":"PC0002","reject_reason":"Price exceeds limit"},
    {"claim_reference":"NOPE-1","status":"paid"}]');
  if (v_res->>'matched')::int <> 2 or v_res->'unmatched' <> '["NOPE-1"]'::jsonb then
    fails := fails || '[P11 outcome matching wrong: ' || v_res::text || '] '; end if;

  -- ---- P12: cancel rules --------------------------------------------------------------------------
  begin
    perform public.pm_cancel_ndia_claim(v_claim1, 'paid already');
    fails := fails || '[P12a a paid line was cancelled] ';
  exception when others then if sqlerrm <> 'not_cancellable' then fails := fails || '[P12a unexpected: ' || sqlerrm || '] '; end if; end;
  perform public.pm_cancel_ndia_claim(v_claim2, 'Provider re-invoicing at the capped rate');

  -- ---- P13: status history is recorded for every move ---------------------------------------------
  perform set_config('role', 'postgres', true);
  select count(*) into v_n from public.pm_ndia_claim_events where claim_id = v_claim2;
  if v_n <> 4 then fails := fails || '[P13 expected 4 events (draft/exported/rejected/cancelled), got ' || v_n || '] '; end if;
  perform set_config('role', 'authenticated', true);

  -- ---- P14: nobody writes the tables around the functions -----------------------------------------
  begin
    update public.pm_ndia_claims set status = 'paid' where id = v_claim2;
    get diagnostics v_n = row_count;
    if v_n > 0 then fails := fails || '[P14 direct update succeeded] '; end if;
  exception when insufficient_privilege then null; end;

  -- ---- P15: the independent firm's claims are invisible to PRTCAS staff and other firms -----------
  perform set_config('request.jwt.claims', json_build_object('sub', v_staff, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.pm_ndia_claims;
  if v_n <> 0 then fails := fails || '[P15a PRTCAS staff can read the firm''s claims] '; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_x, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.get_pm_ndia_claims(v_e);
  if v_n <> 0 then fails := fails || '[P15b another firm read this firm''s claims] '; end if;

  -- ---- P16: PRTCAS takes no cut on an independent provider's plan-managed claim ------------------
  -- The umbrella fee exists only in the subcontractor remittance path; plan-manager claiming never
  -- creates a remittance or fee, and a non-subcontractor invoice is payable to the provider in full.
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.get_pm_invoice_payees(v_e) where invoice_id = v_inv and not via_prtcas_subcontractor;
  if v_n <> 1 then fails := fails || '[P16a independent-provider invoice not marked pay-provider-in-full] '; end if;
  perform set_config('role', 'postgres', true);
  select count(*) into v_n from public.provider_remittances where client_id = v_p;
  if v_n <> 0 then fails := fails || '[P16b PM claiming created a PRTCAS remittance/fee] '; end if;

  reset role;
  if fails <> '' then
    raise exception 'PM NDIA CLAIMING REGRESSION FAILED: %', fails;
  end if;
  raise notice 'pm ndia claiming regression: all checks passed';
end $$;

rollback;

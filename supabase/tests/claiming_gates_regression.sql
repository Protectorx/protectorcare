-- Claiming gates (Phase 5). Runs in CI against a database built from migrations.
--
-- Every assertion here is about REFUSAL. ndis_price_cap() was correctly built and had zero callers
-- for months while marketing said "if a line exceeds the cap, we don't pay it" — so the only test
-- worth writing is one that fails when the cap stops blocking.

\set ON_ERROR_STOP on
begin;
-- These pins exercise the single-approver path; the Tier 2 dual-approval path (MFA + a second
-- approver, 20261002050000) is pinned in tier2_dual_approval_regression.sql. Paying a remittance needs
-- an MFA (aal2) session in both modes (20261002050300), so the payer's claims carry aal2. Rolled back below.
update public.platform_policies set value = 'false'::jsonb where key = 'dual_factor_override';

do $$
declare
  v_tenant uuid; v_client uuid; v_prov uuid; v_prov2 uuid; v_admin uuid;
  v_item text; v_cap numeric; v_id uuid; v_rem uuid;
  v_verified boolean; v_status text; v_pa date; n int; fails text := '';
begin
  -- A real catalogue item. If the catalogue is empty the gate is inert whatever the config says,
  -- so this doubles as a check that the PAPL load actually happened.
  select item_number, price_national into v_item, v_cap
    from ndis.papl_catalogue
   where price_national > 0 and effective_from <= current_date
     and (effective_to is null or effective_to >= current_date)
   order by price_national desc limit 1;
  if v_item is null then
    raise exception 'CLAIMING GATES: the PAPL catalogue has no current priced item — the cap gate cannot work';
  end if;

  -- ---- fixtures ----------------------------------------------------------
  insert into public.tenants (name, slug, plan)
  values ('Claim Gate Co', 'cg-'||substr(md5(random()::text),1,8), 'starter') returning id into v_tenant;

  -- The pre-existing registration gate refuses claims from unverified providers; satisfy it so we
  -- are testing the PRICE gate rather than that one.
  insert into public.tenant_registrations (tenant_id, program, status, verified_at)
  values (v_tenant, 'ndis', 'registered', now());

  v_admin := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,
                          raw_app_meta_data,raw_user_meta_data,aud,role)
  values (v_admin,'cg-'||substr(md5(random()::text),1,8)||'@example.test',
          crypt('x',gen_salt('bf')),now(),'{}'::jsonb,'{}'::jsonb,'authenticated','authenticated');
  insert into public.profiles (id,tenant_id,full_name) values (v_admin,v_tenant,'CG Admin')
    on conflict (id) do update set tenant_id=excluded.tenant_id;
  insert into public.user_roles (user_id,role) values (v_admin,'company_admin') on conflict do nothing;

  insert into public.clients (tenant_id,name,segment,status)
  values (v_tenant,'Claim Gate Participant','ndis','active') returning id into v_client;
  insert into public.business_entities (tenant_id, legal_name, entity_type)
  values (v_tenant,'Clean Sub','subcontractor') returning id into v_prov;
  insert into public.business_entities (tenant_id, legal_name, entity_type)
  values (v_tenant,'Faulty Sub','subcontractor') returning id into v_prov2;
  insert into public.contractor_compliance_faults (tenant_id, provider_id, fault_type, detail, detected_at)
  values (v_tenant, v_prov2, 'schads_underpayment','one',now()),
         (v_tenant, v_prov2, 'unauthorized_delivery','two',now());

  -- ---- P1: a claim AT the cap is allowed and marked verified --------------
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price,
                                  total, claim_date, status, supports_delivered_from)
  values (v_tenant, v_client, v_item, 1, v_cap, v_cap, current_date, 'draft', current_date - 3)
  returning id into v_id;
  select price_cap_verified into v_verified from public.ndis_claims where id = v_id;
  if not coalesce(v_verified,false) then
    fails := fails || coalesce('[P1 a claim at the cap was not recorded as cap-verified] ', '[claiming_gates_regression.sql:66 failure (message had a NULL part)]'); end if;

  -- ---- P2: over-cap behaviour follows the MODE ---------------------------
  -- Default (A2 posture) is 'warn': 2026-27 prices are a recommended maximum,
  -- so one cent over is ACCEPTED but loudly unverified. Under 'enforce' the
  -- same claim is refused. (Verification-pass fix: this block predated A2's
  -- warn default and asserted the old always-refuse behaviour.)
  begin
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price,
                                    total, claim_date, status, supports_delivered_from)
    values (v_tenant, v_client, v_item, 1, v_cap + 0.01, v_cap + 0.01, current_date, 'draft', current_date - 3)
    returning id into v_id;
    select price_cap_verified into v_verified from public.ndis_claims where id = v_id;
    if coalesce(v_verified, true) then
      fails := fails || coalesce('[P2 warn mode accepted an over-cap claim WITHOUT flagging it unverified] ', '[claiming_gates_regression.sql:80 failure (message had a NULL part)]');
    end if;
  exception when others then
    fails := fails || coalesce(format('[P2 warn (default) mode refused an over-cap claim — it must record, not block: %s] ', sqlerrm), '[claiming_gates_regression.sql:83 failure (message had a NULL part)]');
  end;

  insert into public.claim_gate_config (tenant_id, price_cap_mode) values (v_tenant, 'enforce')
  on conflict (tenant_id) do update set price_cap_mode = 'enforce';
  begin
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price,
                                    total, claim_date, status, supports_delivered_from)
    values (v_tenant, v_client, v_item, 1, v_cap + 0.01, v_cap + 0.01, current_date, 'draft', current_date - 3);
    fails := fails || coalesce('[P2b enforce mode accepted a claim ABOVE the published cap] ', '[claiming_gates_regression.sql:92 failure (message had a NULL part)]');
  exception when others then null; end;
  delete from public.claim_gate_config where tenant_id = v_tenant;

  -- ---- P3: an item with no cap is allowed, but NOT called verified --------
  -- Quoted and stated supports genuinely have no published cap. Blocking them would stop lawful
  -- claims; pretending they were checked would be a lie.
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price,
                                  total, claim_date, status, supports_delivered_from)
  values (v_tenant, v_client, 'ZZ_no_such_item', 1, 9999, 9999, current_date, 'draft', current_date - 3)
  returning id into v_id;
  select price_cap_verified into v_verified from public.ndis_claims where id = v_id;
  if coalesce(v_verified,true) then
    fails := fails || coalesce('[P3 an unpriceable item was reported as cap-verified] ', '[claiming_gates_regression.sql:105 failure (message had a NULL part)]'); end if;

  -- ---- P4: strict mode refuses what it cannot verify ---------------------
  insert into public.claim_gate_config (tenant_id, price_cap_mode) values (v_tenant, 'strict');
  begin
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price,
                                    total, claim_date, status, supports_delivered_from)
    values (v_tenant, v_client, 'ZZ_still_fake', 1, 10, 10, current_date, 'draft', current_date - 3);
    fails := fails || coalesce('[P4 strict mode accepted an unverifiable claim] ', '[claiming_gates_regression.sql:113 failure (message had a NULL part)]');
  exception when others then null; end;
  update public.claim_gate_config set price_cap_mode = 'enforce' where tenant_id = v_tenant;

  -- ---- P5: the claim window --------------------------------------------
  -- P5a: an organisational NARROWING (30 days) refuses a 45-day-old service.
  update public.claim_gate_config set claim_window_days = 30 where tenant_id = v_tenant;
  begin
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price,
                                    total, claim_date, status, supports_delivered_from)
    values (v_tenant, v_client, v_item, 1, v_cap, v_cap, current_date, 'draft', current_date - 45);
    fails := fails || coalesce('[P5a a 45-day-old service was claimable inside a 30-day narrowing] ', '[claiming_gates_regression.sql:124 failure (message had a NULL part)]');
  exception when others then null; end;

  -- P5b: with no narrowing (0), the STATUTORY window governs — a 45-day-old
  -- pre-Dec-2026 service is lawfully claimable (730 days) and must be accepted.
  update public.claim_gate_config set claim_window_days = 0 where tenant_id = v_tenant;
  begin
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price,
                                    total, claim_date, status, supports_delivered_from)
    values (v_tenant, v_client, v_item, 1, v_cap, v_cap, current_date, 'draft', current_date - 45);
  exception when others then
    fails := fails || coalesce('[P5b the statutory 730-day window refused a lawful claim] ', '[claiming_gates_regression.sql:135 failure (message had a NULL part)]'); end;

  -- P5c: the statutory arithmetic itself (Act No. 66 of 2026). The 90-day
  -- branch cannot fire on live dates until Dec 2026, so assert the pure
  -- function the trigger calls.
  if public.statutory_claim_window_days(date '2026-11-30') is distinct from 730
     or public.statutory_claim_window_days(date '2026-12-01') is distinct from 90 then
    fails := fails || coalesce('[P5c statutory window arithmetic is wrong] ', '[claiming_gates_regression.sql:142 failure (message had a NULL part)]');
  end if;

  -- ---- P6: turning the cap off means off ---------------------------------
  update public.claim_gate_config set price_cap_mode = 'off' where tenant_id = v_tenant;
  begin
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price,
                                    total, claim_date, status, supports_delivered_from)
    values (v_tenant, v_client, v_item, 1, v_cap + 50, v_cap + 50, current_date, 'draft', current_date - 3);
  exception when others then
    fails := fails || coalesce('[P6 mode=off still blocked — the config is not respected] ', '[claiming_gates_regression.sql:152 failure (message had a NULL part)]'); end;
  update public.claim_gate_config set price_cap_mode = 'enforce' where tenant_id = v_tenant;

  -- ---- R1: two-strike hold applies wherever the remittance came from -----
  -- review_subcontractor_claim hard-codes 'pending' and never asks. Asking on the TABLE means it
  -- cannot forget.
  insert into public.provider_remittances (tenant_id, provider_id, client_id, gross_amount,
    platform_fee_pct, platform_fee_amount, remittance_amount, status)
  values (v_tenant, v_prov2, v_client, 100, 18, 18, 82, 'pending') returning id into v_rem;
  select status into v_status from public.provider_remittances where id = v_rem;
  if v_status is distinct from 'held' then
    fails := fails || coalesce(format('[R1 an on-hold subcontractor got a %s remittance] ', v_status), '[claiming_gates_regression.sql:163 failure (message had a NULL part)]'); end if;

  begin
    perform public.mark_remittance_paid(v_rem);
    fails := fails || coalesce('[R2 a HELD remittance was paid out] ', '[claiming_gates_regression.sql:167 failure (message had a NULL part)]');
  exception when others then null; end;

  -- ---- R3: payment follows the funder, not the invoice -------------------
  update public.claim_gate_config set require_funder_payment_before_remittance = true
   where tenant_id = v_tenant;
  insert into public.provider_remittances (tenant_id, provider_id, client_id, gross_amount,
    platform_fee_pct, platform_fee_amount, remittance_amount, status)
  values (v_tenant, v_prov, v_client, 100, 18, 18, 82, 'pending') returning id into v_rem;

  perform set_config('role','authenticated',true);
  perform set_config('request.jwt.claims',
                     json_build_object('sub',v_admin,'role','authenticated','aal','aal2')::text, true);

  -- Nobody rewrites the funder-payment date by hand; the definer RPC is the only path. Since
  -- 20261028160000 authenticated holds no UPDATE on the table at all, so the write is refused outright.
  begin
    update public.provider_remittances set funder_paid_at = now() - interval '99 days' where id = v_rem;
    get diagnostics n = row_count;
    if n <> 0 then fails := fails || coalesce('[R3a funder_paid_at was writable directly] ', '[claiming_gates_regression.sql:186 failure (message had a NULL part)]'); end if;
  exception when insufficient_privilege then null; end;

  begin
    perform public.mark_remittance_paid(v_rem);
    fails := fails || coalesce('[R3b paid before the funder paid] ', '[claiming_gates_regression.sql:191 failure (message had a NULL part)]');
  exception when others then null; end;

  perform public.record_funder_payment(v_rem, now());
  select payable_after into v_pa from public.provider_remittances where id = v_rem;
  if v_pa is distinct from current_date + 7 then
    fails := fails || coalesce(format('[R3c payable_after should be today+7, got %s] ', v_pa), '[claiming_gates_regression.sql:197 failure (message had a NULL part)]'); end if;
  begin
    perform public.mark_remittance_paid(v_rem);
    fails := fails || coalesce('[R3d paid inside the 7-day window] ', '[claiming_gates_regression.sql:200 failure (message had a NULL part)]');
  exception when others then null; end;

  perform public.record_funder_payment(v_rem, now() - interval '8 days');
  perform public.mark_remittance_paid(v_rem);
  select status into v_status from public.provider_remittances where id = v_rem;
  if v_status is distinct from 'paid' then
    fails := fails || coalesce(format('[R3e still not payable 8 days after the funder paid: %s] ', v_status), '[claiming_gates_regression.sql:207 failure (message had a NULL part)]'); end if;

  reset role;
  if fails is distinct from '' then
    raise exception 'CLAIMING GATES REGRESSION FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'claiming gates regression: all checks passed';
end $$;

rollback;

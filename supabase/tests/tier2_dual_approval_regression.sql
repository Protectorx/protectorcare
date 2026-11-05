-- G2 Tier 2 rule (20261002050000). Runs in CI against a database built from migrations; rolled back.
--
-- Pins, with the dual-factor override ON:
--   T1  remittance: mark paid without a request is refused; a request at aal1 is refused
--   T2  remittance: the requester can't approve their own request; aal1 approval is refused
--   T3  remittance: a different Tier 2 user at aal2 pays it; paid_by / audit recorded
--   T4  remittance: a forged payment request on INSERT is stripped
--   T5  adjusted shift: a request covers every open row; a re-post after the request clears it
--   T6  bank change: aal1 approval refused; first approval keeps it pending (no cooling-off);
--       the same approver can't give the second; a different approver at aal2 starts the cooling-off
--   T7  super change follows the same rule; reject is a single action
--   T8  a worker can't insert a change request already approved; an admin can't approve by UPDATE
--   T9  with the override OFF: a remittance is paid by one Tier 2 user but only at aal2 (aal1 and no aal
--       are refused, 20261002050300); bank and super approvals at aal1 are still refused (MFA is always
--       required, 20261002050200) and one approver at aal2 approves without a second; emergency contact
--       applies on one aal1 approval in both modes
--   T10 a platform_admin of ANOTHER tenant (a PRTCAS operator, read-only here per the RBAC matrix) can't
--       request, approve (pay) or withdraw a remittance payment, with the override on or off
--   T11 audit exports with the override OFF: a request at aal1 is refused, a request at aal2 is approved
--       on creation (single approver), the export at aal1 is refused and at aal2 runs and is counted

\set ON_ERROR_STOP on
begin;

insert into public.platform_policies (key, value, updated_at) values ('dual_factor_override', 'true'::jsonb, now())
  on conflict (key) do update set value = 'true'::jsonb;

do $$
declare
  v_t uuid; v_m1 uuid; v_m2 uuid; v_adm uuid; v_wuser uuid; v_plat uuid; v_ops uuid; v_xreq uuid; v_prov uuid; v_e_sub uuid; v_e_w uuid;
  v_a uuid; v_pa uuid; v_item text := '01_011_0107_1_1'; w2 date;
  s1 uuid; s2 uuid; inv uuid; j jsonb; v_txt text; n int;
  r_single uuid; r1 uuid; r2_orig uuid; r2_re uuid; v_forged uuid;
  pcr uuid; pcr2 uuid; pcr_s uuid; pcr_e uuid; pcr_e2 uuid;
  fails text := '';
begin
  insert into public.tenants (name, slug) values ('T2D', 't2d-' || substr(md5(random()::text),1,8)) returning id into v_t;
  update public.tenants set timezone = 'UTC' where id = v_t;
  insert into public.tenant_registrations (tenant_id, program, status, verified_at) values (v_t, 'ndis', 'registered', now());
  v_m1 := gen_random_uuid(); v_m2 := gen_random_uuid(); v_adm := gen_random_uuid(); v_wuser := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 't2d-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'
    from unnest(array[v_m1, v_m2, v_adm, v_wuser]) u;
  insert into public.profiles (id, tenant_id, full_name) values
    (v_m1, v_t, 'Manager One'), (v_m2, v_t, 'Manager Two'), (v_adm, v_t, 'Tenant Admin'), (v_wuser, v_t, 'Web Worker')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role) values (v_m1, 'manager'), (v_m2, 'manager'), (v_adm, 'company_admin'), (v_wuser, 'employee')
    on conflict do nothing;
  -- a PRTCAS operator: platform_admin whose own tenant is the platform tenant, not v_t
  select id into v_plat from public.tenants where is_platform is true limit 1;
  if v_plat is null then
    insert into public.tenants (name, slug, plan, is_platform) values ('PRTCAS', 'prtcas-' || substr(md5(random()::text),1,8), 'enterprise', true) returning id into v_plat;
  end if;
  v_ops := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  values (v_ops, 't2d-ops-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated');
  insert into public.profiles (id, tenant_id, full_name) values (v_ops, v_plat, 'T2D Ops')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role) values (v_ops, 'platform_admin') on conflict do nothing;

  w2 := public.billing_week_start(current_date) - 14;
  insert into ndis.providers (entity_name) values ('T2D Subcontractor') returning id into v_prov;
  insert into public.employees (tenant_id, full_name, is_active, provider_id) values (v_t, 'T2D Sub Worker', true, v_prov) returning id into v_e_sub;
  insert into public.employees (tenant_id, user_id, full_name, is_active, bank_bsb, super_fund_name)
  values (v_t, v_wuser, 'T2D Web Worker', true, '000-000', 'Old Fund') returning id into v_e_w;
  insert into public.clients (tenant_id, name, segment, plan_management_type) values (v_t, 'T2D Alice', 'ndis', 'ndia_managed') returning id into v_a;
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, plan_start_date, plan_end_date, total_budget)
  values (v_t, v_a, 'ndis', 'ndis', 'active', w2 - 30, current_date + 300, 100000) returning id into v_pa;
  insert into public.engagement_classifications (tenant_id, care_plan_id, client_id, version, config_key, program, management_type, status, effective_from, reason)
  values (v_t, v_pa, v_a, 1, 'ndis.ndia_managed', 'ndis', 'ndia_managed', 'active', w2 - 30, 'regression fixture');
  insert into public.funding_buckets (tenant_id, client_id, segment, category_name, category_code, allocated_amount, is_active)
  values (v_t, v_a, 'ndis', 'Core', public.ndis_item_bucket_code(v_item), 100000, true);
  update public.claim_gate_config set require_funder_payment_before_remittance = false, remittance_days_after_funder_payment = 0 where tenant_id = v_t;
  if not found then
    insert into public.claim_gate_config (tenant_id, require_funder_payment_before_remittance, remittance_days_after_funder_payment) values (v_t, false, 0);
  end if;

  -- a plain remittance (no shift) and two billed subcontractor shifts
  insert into public.provider_remittances (tenant_id, provider_id, client_id, gross_amount, platform_fee_pct, platform_fee_amount, remittance_amount, status)
  values (v_t, v_prov, v_a, 100, 18, 18, 82, 'pending') returning id into r_single;
  -- (both legs recorded, by two different people: since 20261029120000 round 8 (D25) an authorised status alone,
  -- with no leg timestamps, is not a sign-off and bills nothing for a subcontractor's shift)
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, employee_id, shift_date, start_time, end_time, status,
                                    unit_price, segment, ndis_support_item_number, authorization_status,
                                    coordinator_authorized_by, coordinator_authorized_at, provider_authorized_by, provider_authorized_at)
  values (v_t, v_a, v_pa, v_e_sub, w2, '09:00', '11:00', 'completed', 100, 'ndis', v_item, 'authorized', v_m1, now(), v_ops, now()) returning id into s1;
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, employee_id, shift_date, start_time, end_time, status,
                                    unit_price, segment, ndis_support_item_number, authorization_status,
                                    coordinator_authorized_by, coordinator_authorized_at, provider_authorized_by, provider_authorized_at)
  values (v_t, v_a, v_pa, v_e_sub, w2 + 1, '09:00', '11:00', 'completed', 100, 'ndis', v_item, 'authorized', v_m1, now(), v_ops, now()) returning id into s2;
  j := public.bill_completed_shift(s1, null);
  if not coalesce((j->>'remittance_created')::boolean, false) then raise exception 'fixture: s1 has no remittance: %', j; end if;
  j := public.bill_completed_shift(s2, null);
  if not coalesce((j->>'remittance_created')::boolean, false) then raise exception 'fixture: s2 has no remittance: %', j; end if;
  inv := (j->>'invoice_id')::uuid;
  select id into r1 from public.provider_remittances where shift_id = s1 and entry_kind = 'original';
  select id into r2_orig from public.provider_remittances where shift_id = s2 and entry_kind = 'original';

  -- ── T4 forged request on insert ──────────────────────────────────────────────────────────────
  insert into public.provider_remittances (tenant_id, provider_id, gross_amount, platform_fee_amount, remittance_amount, status,
                                           payment_requested_by, payment_requested_at)
  values (v_t, v_prov, 10, 1.8, 8.2, 'pending', v_m2, now()) returning id into v_forged;
  if (select payment_requested_by from public.provider_remittances where id = v_forged) is not null then
    fails := fails || '[T4 forged payment request kept on insert] ';
  end if;

  perform set_config('role', 'authenticated', true);

  -- ── T1 ────────────────────────────────────────────────────────────────────────────────────────
  perform set_config('request.jwt.claims', json_build_object('sub', v_m1, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  begin perform public.mark_remittance_paid(r_single); fails := fails || '[T1a paid without a request] ';
  exception when others then if sqlerrm <> 'payment_request_required' then fails := fails || '[T1a ' || sqlerrm || '] '; end if; end;
  begin perform public.mark_remittance_paid(v_forged); fails := fails || '[T1b forged-request row paid] ';
  exception when others then if sqlerrm <> 'payment_request_required' then fails := fails || '[T1b ' || sqlerrm || '] '; end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_m1, 'role', 'authenticated', 'aal', 'aal1')::text, true);
  begin perform public.request_remittance_payment(r_single); fails := fails || '[T1c request at aal1] ';
  exception when others then if sqlerrm <> 'mfa_required' then fails := fails || '[T1c ' || sqlerrm || '] '; end if; end;

  -- ── T2 ────────────────────────────────────────────────────────────────────────────────────────
  perform set_config('request.jwt.claims', json_build_object('sub', v_m1, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  v_txt := public.request_remittance_payment(r_single);
  if v_txt <> 'payment_requested' then fails := fails || '[T2a request: ' || v_txt || '] '; end if;
  begin perform public.mark_remittance_paid(r_single); fails := fails || '[T2b requester approved own request] ';
  exception when others then if sqlerrm <> 'second_approver_required' then fails := fails || '[T2b ' || sqlerrm || '] '; end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_m2, 'role', 'authenticated')::text, true);
  begin perform public.mark_remittance_paid(r_single); fails := fails || '[T2c approved at aal1] ';
  exception when others then if sqlerrm <> 'mfa_required' then fails := fails || '[T2c ' || sqlerrm || '] '; end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_wuser, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  begin perform public.mark_remittance_paid(r_single); fails := fails || '[T2d worker paid] ';
  exception when others then if sqlerrm <> 'forbidden' then fails := fails || '[T2d ' || sqlerrm || '] '; end if; end;

  -- ── T3 ────────────────────────────────────────────────────────────────────────────────────────
  perform set_config('request.jwt.claims', json_build_object('sub', v_m2, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  v_txt := public.mark_remittance_paid(r_single);
  perform set_config('role', 'postgres', true); reset role;
  if v_txt <> 'paid' or (select status from public.provider_remittances where id = r_single) <> 'paid'
     or (select paid_by from public.provider_remittances where id = r_single) is distinct from v_m2 then
    fails := fails || '[T3a not paid by the second approver] ';
  end if;
  if not exists (select 1 from public.audit_logs where entity_id = r_single and action = 'remittance_paid'
                  and user_id = v_m2 and new_data->>'requested_by' = v_m1::text) then
    fails := fails || '[T3b no audit of the two approvers] ';
  end if;

  -- ── T5 adjusted shift ────────────────────────────────────────────────────────────────────────
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_m1, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  perform public.request_remittance_payment(r2_orig);
  perform set_config('request.jwt.claims', json_build_object('sub', v_m2, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  perform public.mark_remittance_paid(r2_orig);
  perform set_config('role', 'postgres', true); reset role;
  update public.invoice_line_items set quantity = 1 where invoice_id = inv and shift_id = s2;   -- correction after payment
  select id into r2_re from public.provider_remittances where shift_id = s2 and entry_kind = 'rebill';
  if r2_re is null then raise exception 'fixture: no re-post after the correction'; end if;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_m1, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  perform public.request_remittance_payment(r2_re);
  select count(*) into n from public.provider_remittances
   where shift_id = s2 and status in ('pending', 'approved') and payment_requested_by is null;
  if n <> 0 then fails := fails || '[T5a request left ' || n || ' open rows of the shift unrequested] '; end if;
  -- a row the request didn't cover (a later re-post) blocks the payment
  perform set_config('role', 'postgres', true); reset role;
  update public.provider_remittances set payment_requested_by = null
   where id = (select id from public.provider_remittances where shift_id = s2 and entry_kind = 'reversal' and status = 'pending' limit 1);
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_m2, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  begin perform public.mark_remittance_paid(r2_re); fails := fails || '[T5b paid a net with an unrequested row] ';
  exception when others then if sqlerrm <> 'payment_request_required' then fails := fails || '[T5b ' || sqlerrm || '] '; end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_m1, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  perform public.request_remittance_payment(r2_re);
  perform set_config('request.jwt.claims', json_build_object('sub', v_m2, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  v_txt := public.mark_remittance_paid(r2_re);
  perform set_config('role', 'postgres', true); reset role;
  if exists (select 1 from public.provider_remittances where shift_id = s2 and status not in ('paid', 'superseded')) then
    fails := fails || '[T5c the shift net was not settled] ';
  end if;

  -- ── T6 bank change ───────────────────────────────────────────────────────────────────────────
  insert into public.profile_change_requests (tenant_id, employee_id, requested_by, field_section, requested_changes, status)
  values (v_t, v_e_w, v_wuser, 'bank', '{"bank_bsb":"123-456","bank_account_number":"98765432","bank_account_name":"W"}', 'pending')
  returning id into pcr;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_m1, 'role', 'authenticated')::text, true);
  begin perform public.review_profile_change(pcr, true, null); fails := fails || '[T6a bank approved at aal1] ';
  exception when others then if sqlerrm <> 'mfa_required' then fails := fails || '[T6a ' || sqlerrm || '] '; end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_m1, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  j := public.review_profile_change(pcr, true, 'checked with the worker');
  if j->>'status' <> 'pending_second_approval' then fails := fails || '[T6b first approval: ' || j::text || '] '; end if;
  begin perform public.review_profile_change(pcr, true, null); fails := fails || '[T6c same approver twice] ';
  exception when others then if sqlerrm <> 'second_approver_required' then fails := fails || '[T6c ' || sqlerrm || '] '; end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_m2, 'role', 'authenticated', 'aal', 'aal1')::text, true);
  begin perform public.review_profile_change(pcr, true, null); fails := fails || '[T6d second approval at aal1] ';
  exception when others then if sqlerrm <> 'mfa_required' then fails := fails || '[T6d ' || sqlerrm || '] '; end if; end;
  perform set_config('role', 'postgres', true); reset role;
  if (select status from public.profile_change_requests where id = pcr) <> 'pending'
     or (select effective_at from public.profile_change_requests where id = pcr) is not null
     or (select first_approved_by from public.profile_change_requests where id = pcr) is distinct from v_m1 then
    fails := fails || '[T6e first approval started the cooling-off or was not recorded] ';
  end if;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_m2, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  j := public.review_profile_change(pcr, true, null);
  perform set_config('role', 'postgres', true); reset role;
  if j->>'status' <> 'approved' or (select effective_at from public.profile_change_requests where id = pcr) is null then
    fails := fails || '[T6f second approval did not start the cooling-off: ' || j::text || '] ';
  end if;
  if (select bank_bsb from public.employees where id = v_e_w) <> '000-000' then fails := fails || '[T6g bank changed before the cooling-off] '; end if;

  -- ── T7 super + single-action reject ──────────────────────────────────────────────────────────
  insert into public.profile_change_requests (tenant_id, employee_id, requested_by, field_section, requested_changes, status)
  values (v_t, v_e_w, v_wuser, 'super', '{"super_fund_name":"New Fund"}', 'pending') returning id into pcr2;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_adm, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  j := public.review_profile_change(pcr2, true, null);
  if j->>'status' <> 'pending_second_approval' then fails := fails || '[T7a super single approval: ' || j::text || '] '; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_m1, 'role', 'authenticated')::text, true);
  j := public.review_profile_change(pcr2, false, 'not verified');
  if j->>'status' <> 'rejected' then fails := fails || '[T7b reject: ' || j::text || '] '; end if;

  -- ── T8 direct writes ─────────────────────────────────────────────────────────────────────────
  perform set_config('request.jwt.claims', json_build_object('sub', v_wuser, 'role', 'authenticated')::text, true);
  begin
    insert into public.profile_change_requests (tenant_id, employee_id, requested_by, field_section, requested_changes, status, effective_at)
    values (v_t, v_e_w, v_wuser, 'bank', '{"bank_bsb":"999-999"}', 'approved', now() - interval '1 day');
    fails := fails || '[T8a worker inserted an approved bank change] ';
  exception when others then if sqlstate <> '42501' then fails := fails || '[T8a ' || sqlerrm || '] '; end if; end;
  insert into public.profile_change_requests (tenant_id, employee_id, requested_by, field_section, requested_changes, status, first_approved_by, first_approved_at)
  values (v_t, v_e_w, v_wuser, 'bank', '{"bank_bsb":"999-999"}', 'pending', v_m1, now()) returning id into pcr2;
  perform set_config('request.jwt.claims', json_build_object('sub', v_adm, 'role', 'authenticated')::text, true);
  begin
    update public.profile_change_requests set status = 'approved', effective_at = now() - interval '1 day' where id = pcr2;
    get diagnostics n = row_count;
    if n > 0 then fails := fails || '[T8b admin approved by UPDATE] '; end if;
  exception when others then if sqlstate <> '42501' then fails := fails || '[T8b ' || sqlerrm || '] '; end if; end;
  perform set_config('role', 'postgres', true); reset role;
  if (select first_approved_by from public.profile_change_requests where id = pcr2) is not null then
    fails := fails || '[T8c forged first approval kept on insert] ';
  end if;

  -- ── T10 cross-tenant platform_admin, override on ─────────────────────────────────────────────
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_ops, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  begin perform public.request_remittance_payment(v_forged); fails := fails || '[T10a other-tenant platform_admin requested a payment] ';
  exception when others then if sqlerrm <> 'forbidden' then fails := fails || '[T10a ' || sqlerrm || '] '; end if; end;
  -- a request made in the tenant can't be approved or withdrawn from outside it
  perform set_config('request.jwt.claims', json_build_object('sub', v_m1, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  v_txt := public.request_remittance_payment(v_forged);
  if v_txt <> 'payment_requested' then fails := fails || '[T10b fixture request: ' || v_txt || '] '; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_ops, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  begin perform public.mark_remittance_paid(v_forged); fails := fails || '[T10c other-tenant platform_admin paid a remittance] ';
  exception when others then if sqlerrm <> 'forbidden' then fails := fails || '[T10c ' || sqlerrm || '] '; end if; end;
  begin perform public.cancel_remittance_payment_request(v_forged); fails := fails || '[T10d other-tenant platform_admin withdrew a request] ';
  exception when others then if sqlerrm <> 'forbidden' then fails := fails || '[T10d ' || sqlerrm || '] '; end if; end;
  perform set_config('role', 'postgres', true); reset role;
  if (select status from public.provider_remittances where id = v_forged) <> 'pending'
     or (select payment_requested_by from public.provider_remittances where id = v_forged) is distinct from v_m1 then
    fails := fails || '[T10e a refused cross-tenant call changed the remittance] ';
  end if;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_m1, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  v_txt := public.cancel_remittance_payment_request(v_forged);
  if v_txt <> 'cancelled' then fails := fails || '[T10f in-tenant withdraw: ' || v_txt || '] '; end if;
  perform set_config('role', 'postgres', true); reset role;

  -- ── T9 override off ──────────────────────────────────────────────────────────────────────────
  -- emergency contact with the override ON: one approver, aal1, applied at once (unchanged)
  insert into public.profile_change_requests (tenant_id, employee_id, requested_by, field_section, requested_changes, status)
  values (v_t, v_e_w, v_wuser, 'emergency_contact', '{"emergency_contact_name":"Kin One"}', 'pending') returning id into pcr_e;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_m1, 'role', 'authenticated', 'aal', 'aal1')::text, true);
  j := public.review_profile_change(pcr_e, true, null);
  if j->>'status' <> 'applied' then fails := fails || '[T9a emergency contact, override on, aal1: ' || j::text || '] '; end if;
  perform set_config('role', 'postgres', true); reset role;

  update public.platform_policies set value = 'false'::jsonb where key = 'dual_factor_override';
  insert into public.profile_change_requests (tenant_id, employee_id, requested_by, field_section, requested_changes, status)
  values (v_t, v_e_w, v_wuser, 'super', '{"super_fund_name":"Newer Fund"}', 'pending') returning id into pcr_s;
  insert into public.profile_change_requests (tenant_id, employee_id, requested_by, field_section, requested_changes, status)
  values (v_t, v_e_w, v_wuser, 'emergency_contact', '{"emergency_contact_name":"Kin Two"}', 'pending') returning id into pcr_e2;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_m1, 'role', 'authenticated', 'aal', 'aal1')::text, true);
  begin perform public.review_profile_change(pcr2, true, null); fails := fails || '[T9b override off: bank approved at aal1] ';
  exception when others then if sqlerrm <> 'mfa_required' then fails := fails || '[T9b ' || sqlerrm || '] '; end if; end;
  begin perform public.review_profile_change(pcr_s, true, null); fails := fails || '[T9c override off: super approved at aal1] ';
  exception when others then if sqlerrm <> 'mfa_required' then fails := fails || '[T9c ' || sqlerrm || '] '; end if; end;
  -- no claims at all (no aal) is refused too
  perform set_config('request.jwt.claims', json_build_object('sub', v_m1, 'role', 'authenticated')::text, true);
  begin perform public.review_profile_change(pcr2, true, null); fails := fails || '[T9d override off: bank approved without aal] ';
  exception when others then if sqlerrm <> 'mfa_required' then fails := fails || '[T9d ' || sqlerrm || '] '; end if; end;
  -- emergency contact with the override OFF: still one approver at aal1
  j := public.review_profile_change(pcr_e2, true, null);
  if j->>'status' <> 'applied' then fails := fails || '[T9e emergency contact, override off, aal1: ' || j::text || '] '; end if;
  perform set_config('role', 'postgres', true); reset role;
  if (select status from public.profile_change_requests where id = pcr2) <> 'pending'
     or (select first_approved_by from public.profile_change_requests where id = pcr2) is not null
     or (select status from public.profile_change_requests where id = pcr_s) <> 'pending' then
    fails := fails || '[T9f a refused aal1 approval changed the request] ';
  end if;
  if (select emergency_contact_name from public.employees where id = v_e_w) is distinct from 'Kin Two' then
    fails := fails || '[T9g emergency contact not applied] ';
  end if;
  -- one approver at aal2 approves bank and super outright (no second approver with the override off)
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_m1, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  j := public.review_profile_change(pcr2, true, null);
  if j->>'status' <> 'approved' then fails := fails || '[T9h override off: bank single approval at aal2 ' || j::text || '] '; end if;
  j := public.review_profile_change(pcr_s, true, null);
  if j->>'status' <> 'approved' then fails := fails || '[T9i override off: super single approval at aal2 ' || j::text || '] '; end if;
  -- rejecting stays a single action at any level
  perform set_config('role', 'postgres', true); reset role;
  insert into public.profile_change_requests (tenant_id, employee_id, requested_by, field_section, requested_changes, status)
  values (v_t, v_e_w, v_wuser, 'bank', '{"bank_bsb":"111-111"}', 'pending') returning id into pcr;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_m2, 'role', 'authenticated', 'aal', 'aal1')::text, true);
  j := public.review_profile_change(pcr, false, 'not verified');
  if j->>'status' <> 'rejected' then fails := fails || '[T9j override off: reject at aal1 ' || j::text || '] '; end if;
  -- remittances with the override off: one Tier 2 user, but MFA (aal2) is still required (20261002050300)
  perform set_config('request.jwt.claims', json_build_object('sub', v_m1, 'role', 'authenticated')::text, true);
  begin perform public.mark_remittance_paid(r1); fails := fails || '[T9k1 override off: paid without aal] ';
  exception when others then if sqlerrm <> 'mfa_required' then fails := fails || '[T9k1 ' || sqlerrm || '] '; end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_m1, 'role', 'authenticated', 'aal', 'aal1')::text, true);
  begin perform public.mark_remittance_paid(r1); fails := fails || '[T9k2 override off: paid at aal1] ';
  exception when others then if sqlerrm <> 'mfa_required' then fails := fails || '[T9k2 ' || sqlerrm || '] '; end if; end;
  perform set_config('role', 'postgres', true); reset role;
  if (select status from public.provider_remittances where id = r1) = 'paid' then fails := fails || '[T9k3 an aal1 attempt paid the remittance] '; end if;
  perform set_config('role', 'authenticated', true);
  -- a platform_admin of another tenant is refused at aal2 with the override off too
  perform set_config('request.jwt.claims', json_build_object('sub', v_ops, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  begin perform public.mark_remittance_paid(r1); fails := fails || '[T10g override off: other-tenant platform_admin paid] ';
  exception when others then if sqlerrm <> 'forbidden' then fails := fails || '[T10g ' || sqlerrm || '] '; end if; end;
  -- one Tier 2 user of the tenant at aal2 pays it with no request and no second approver
  perform set_config('request.jwt.claims', json_build_object('sub', v_m1, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  v_txt := public.mark_remittance_paid(r1);
  if v_txt <> 'paid' then fails := fails || '[T9k override off: single-approver pay at aal2 ' || v_txt || '] '; end if;
  perform set_config('role', 'postgres', true); reset role;
  if (select paid_by from public.provider_remittances where id = r1) is distinct from v_m1 then fails := fails || '[T9k4 paid_by not recorded] '; end if;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_m1, 'role', 'authenticated')::text, true);
  begin perform public.request_remittance_payment(v_forged); fails := fails || '[T9l request accepted with override off] ';
  exception when others then if sqlerrm <> 'dual_factor_off' then fails := fails || '[T9l ' || sqlerrm || '] '; end if; end;
  perform set_config('role', 'postgres', true); reset role;

  -- ── T11 audit exports, override still off ────────────────────────────────────────────────────
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_ops, 'role', 'authenticated', 'aal', 'aal1')::text, true);
  begin perform public.prtcas_request_audit_export(v_t, 'screening_audit', null, null, 'override off check'); fails := fails || '[T11a override off: export requested at aal1] ';
  exception when others then if sqlerrm <> 'mfa_required' then fails := fails || '[T11a ' || sqlerrm || '] '; end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_ops, 'role', 'authenticated')::text, true);
  begin perform public.prtcas_request_audit_export(v_t, 'screening_audit', null, null, 'override off check'); fails := fails || '[T11b override off: export requested without aal] ';
  exception when others then if sqlerrm <> 'mfa_required' then fails := fails || '[T11b ' || sqlerrm || '] '; end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_ops, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  v_xreq := public.prtcas_request_audit_export(v_t, 'screening_audit', null, null, 'override off check');
  perform set_config('request.jwt.claims', json_build_object('sub', v_ops, 'role', 'authenticated', 'aal', 'aal1')::text, true);
  begin perform public.prtcas_screening_audit(v_t); fails := fails || '[T11c override off: export run at aal1] ';
  exception when others then if sqlerrm <> 'mfa_required' then fails := fails || '[T11c ' || sqlerrm || '] '; end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_ops, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  perform public.prtcas_screening_audit(v_t);
  perform set_config('role', 'postgres', true); reset role;
  if not exists (select 1 from public.audit_export_requests where id = v_xreq and status = 'approved' and auto_approved
                    and decided_by is null and export_count = 1) then
    fails := fails || '[T11d override off: aal2 single-approver export not approved on creation / not counted] ';
  end if;
  if not exists (select 1 from public.audit_logs where tenant_id = v_t and action = 'audit_export' and entity_id = v_xreq and user_id = v_ops) then
    fails := fails || '[T11e export not logged] ';
  end if;

  if fails <> '' then raise exception 'FAIL tier2 dual approval: %', fails; end if;
  raise notice 'PASS tier2 dual approval (T1-T11)';
end $$;

rollback;

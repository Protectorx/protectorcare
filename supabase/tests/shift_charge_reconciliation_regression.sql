-- Budget debits and subcontractor remittances follow approved shift attendance (20260929090200).
-- Runs in CI against a database built from migrations; everything is rolled back.
--
-- Pins:
--   C1  first bill: one original debit and one original remittance, nothing else
--   C2  reconciling again changes nothing (idempotent)
--   C3  a line correction reverses and re-posts both ledgers; earlier rows are never edited
--   C4  approved attendance below the billed hours caps the debit/remittance and raises an alert
--   C5  attendance restored -> charges follow it back up to the billed line
--   C6  removing the line reverses everything; funding_buckets.spent follows the ledger
--   C7  a deliberate re-bill re-posts the charges without a second original remittance
--   C8  cancelling / un-cancelling / deleting the invoice reverses / re-posts / reverses
--   C9  a cancelled shift supports nothing
--   C10 unapproved attendance over the roster is capped at the roster until a manager approves the overrun
--   C11 every adjustment has a unique idempotency key; hardening of the new functions
--   C12 a shift fully reversed before anything was paid has only superseded rows, none payable

\set ON_ERROR_STOP on
begin;
-- These pins exercise the single-approver path; the Tier 2 dual-approval path (MFA + a second
-- approver, 20261002050000) is pinned in tier2_dual_approval_regression.sql. Paying a remittance needs
-- an MFA (aal2) session in both modes (20261002050300), so the payer's claims carry aal2. Rolled back below.
update public.platform_policies set value = 'false'::jsonb where key = 'dual_factor_override';

do $$
declare
  v_t uuid; v_mgr uuid; v_op uuid; v_prov uuid; v_e_sub uuid; v_e_own uuid;
  v_a uuid; v_pa uuid; v_bucket uuid;
  v_item text := '01_011_0107_1_1';
  w2 date;
  s1 uuid; s2 uuid; s3 uuid; a1 uuid; a3a uuid; a3b uuid;
  inv1 uuid; inv2 uuid; v_orig_debit uuid; v_orig_remit uuid;
  j jsonb; n int; v numeric; v2 numeric; v_txt text;
  fails text := '';
begin
  insert into public.tenants (name, slug) values ('SCR', 'scr-' || substr(md5(random()::text),1,8)) returning id into v_t;
  update public.tenants set timezone = 'UTC' where id = v_t;
  insert into public.tenant_registrations (tenant_id, program, status, verified_at) values (v_t, 'ndis', 'registered', now());
  v_mgr := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  values (v_mgr, 'scr-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated');
  insert into public.profiles (id, tenant_id, full_name) values (v_mgr, v_t, 'SCR Manager')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role) values (v_mgr, 'manager') on conflict do nothing;
  -- the PRTCAS leg's signer of s1 (a second person; round 8 of 20261029120000, D25)
  v_op := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  values (v_op, 'scr-op-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated');

  w2 := public.billing_week_start(current_date) - 14;
  insert into ndis.providers (entity_name) values ('SCR Subcontractor') returning id into v_prov;
  insert into public.employees (tenant_id, full_name, is_active, provider_id) values (v_t, 'SCR Sub Worker', true, v_prov) returning id into v_e_sub;
  insert into public.employees (tenant_id, full_name, is_active) values (v_t, 'SCR Own Worker', true) returning id into v_e_own;
  insert into public.clients (tenant_id, name, segment, plan_management_type) values (v_t, 'SCR Alice', 'ndis', 'ndia_managed') returning id into v_a;
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, plan_start_date, plan_end_date, total_budget)
  values (v_t, v_a, 'ndis', 'ndis', 'active', w2 - 30, current_date + 300, 100000) returning id into v_pa;
  insert into public.engagement_classifications (tenant_id, care_plan_id, client_id, version, config_key, program, management_type, status, effective_from, reason)
  values (v_t, v_pa, v_a, 1, 'ndis.ndia_managed', 'ndis', 'ndia_managed', 'active', w2 - 30, 'regression fixture');
  insert into public.funding_buckets (tenant_id, client_id, segment, category_name, category_code, allocated_amount, is_active)
  values (v_t, v_a, 'ndis', 'Core', public.ndis_item_bucket_code(v_item), 100000, true) returning id into v_bucket;

  -- s1: subcontractor shift, 2h roster, 2h attendance
  -- (both legs recorded, by two different people: since 20261029120000 round 8 (D25) an authorised status alone,
  -- with no leg timestamps, is not a sign-off and bills nothing for a subcontractor's shift)
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, employee_id, shift_date, start_time, end_time, status,
                                    unit_price, segment, ndis_support_item_number, authorization_status,
                                    coordinator_authorized_by, coordinator_authorized_at, provider_authorized_by, provider_authorized_at)
  values (v_t, v_a, v_pa, v_e_sub, w2, '09:00', '11:00', 'completed', 100, 'ndis', v_item, 'authorized', v_mgr, now(), v_op, now()) returning id into s1;
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours)
  values (v_t, v_a, v_e_sub, s1, (w2 + time '09:00') at time zone 'UTC', (w2 + time '11:00') at time zone 'UTC', 2) returning id into a1;

  -- ---- C1 ------------------------------------------------------------------------------------------
  j := public.bill_completed_shift(s1, null);
  if not coalesce((j->>'billed')::boolean, false) or not coalesce((j->>'remittance_created')::boolean, false) then
    raise exception 'fixture: s1 not billed with a remittance: %', j;
  end if;
  inv1 := (j->>'invoice_id')::uuid;
  select count(*), sum(amount) into n, v from public.budget_ledger where shift_id = s1 and entry_type = 'debit';
  if n <> 1 or v is distinct from 200 then fails := fails || coalesce('[C1a debit rows ' || n || ' net ' || v || '] ', '[shift_charge_reconciliation_regression.sql:72 failure (message had a NULL part)]'); end if;
  select id into v_orig_debit from public.budget_ledger where shift_id = s1 and source_type = 'shift';
  select count(*), sum(gross_amount) into n, v from public.provider_remittances where shift_id = s1;
  if n <> 1 or v is distinct from 200 then fails := fails || coalesce('[C1b remittance rows ' || n || ' gross ' || v || '] ', '[shift_charge_reconciliation_regression.sql:75 failure (message had a NULL part)]'); end if;
  select id into v_orig_remit from public.provider_remittances where shift_id = s1 and entry_kind = 'original';

  -- ---- C2 ------------------------------------------------------------------------------------------
  j := public._reconcile_shift_charges(s1, 'regression', null);
  j := public._reconcile_shift_charges(s1, 'regression', null);
  if coalesce((j->>'changed')::boolean, true) then fails := fails || coalesce('[C2a reconcile not idempotent: ' || j::text || '] ', '[shift_charge_reconciliation_regression.sql:81 failure (message had a NULL part)]'); end if;
  select count(*) into n from public.budget_ledger where shift_id = s1;
  if n <> 1 then fails := fails || coalesce('[C2b rows added by a no-op reconcile] ', '[shift_charge_reconciliation_regression.sql:83 failure (message had a NULL part)]'); end if;

  -- ---- C3 line correction (draft) ------------------------------------------------------------------
  update public.invoice_line_items set quantity = 1 where invoice_id = inv1 and shift_id = s1;
  select sum(amount) into v from public.budget_ledger where shift_id = s1 and entry_type = 'debit';
  select sum(gross_amount), sum(remittance_amount) into v2, n from public.provider_remittances where shift_id = s1;
  if v is distinct from 100 or v2 is distinct from 100 then fails := fails || coalesce('[C3a after correction: budget ' || v || ', remittance gross ' || v2 || ' (want 100/100)] ', '[shift_charge_reconciliation_regression.sql:89 failure (message had a NULL part)]'); end if;
  if (select amount from public.budget_ledger where id = v_orig_debit) is distinct from 200
     or (select gross_amount from public.provider_remittances where id = v_orig_remit) is distinct from 200 then
    fails := fails || coalesce('[C3b an original row was edited] ', '[shift_charge_reconciliation_regression.sql:92 failure (message had a NULL part)]');
  end if;
  if not exists (select 1 from public.budget_ledger where shift_id = s1 and source_type = 'shift_reversal' and amount = -200)
     or not exists (select 1 from public.budget_ledger where shift_id = s1 and source_type = 'shift_rebill' and amount = 100)
     or not exists (select 1 from public.provider_remittances where shift_id = s1 and entry_kind = 'reversal' and gross_amount = -200)
     or not exists (select 1 from public.provider_remittances where shift_id = s1 and entry_kind = 'rebill' and gross_amount = 100) then
    fails := fails || coalesce('[C3c expected reversal + re-post rows in both ledgers] ', '[shift_charge_reconciliation_regression.sql:98 failure (message had a NULL part)]');
  end if;
  select sum(remittance_amount) + sum(platform_fee_amount) into v from public.provider_remittances where shift_id = s1;
  if v is distinct from 100 then fails := fails || coalesce('[C3d remittance + fee do not add up to the gross (' || v || ')] ', '[shift_charge_reconciliation_regression.sql:101 failure (message had a NULL part)]'); end if;

  -- ---- C4 / C5 attendance --------------------------------------------------------------------------
  update public.client_attendance set worked_hours = 0.5 where id = a1;
  select sum(amount) into v from public.budget_ledger where shift_id = s1 and entry_type = 'debit';
  select sum(gross_amount) into v2 from public.provider_remittances where shift_id = s1;
  if v is distinct from 50 or v2 is distinct from 50 then fails := fails || coalesce('[C4a attendance 0.5h: budget ' || v || ', remittance ' || v2 || ' (want 50)] ', '[shift_charge_reconciliation_regression.sql:107 failure (message had a NULL part)]'); end if;
  if not exists (select 1 from public.shift_alerts where shift_id = s1 and alert_type = 'billed_exceeds_attendance' and status = 'open') then
    fails := fails || coalesce('[C4b no billed_exceeds_attendance alert] ', '[shift_charge_reconciliation_regression.sql:109 failure (message had a NULL part)]');
  end if;
  update public.client_attendance set worked_hours = 2 where id = a1;
  select sum(amount) into v from public.budget_ledger where shift_id = s1 and entry_type = 'debit';
  if v is distinct from 100 then fails := fails || coalesce('[C5 attendance restored: budget ' || v || ' (want the line, 100)] ', '[shift_charge_reconciliation_regression.sql:113 failure (message had a NULL part)]'); end if;

  -- ---- C6 remove the line -----------------------------------------------------------------------------
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  perform public.remove_weekly_invoice_line((select id from public.invoice_line_items where shift_id = s1), 'Shift disputed by the participant');
  perform set_config('role', 'postgres', true); reset role;
  select sum(amount) into v from public.budget_ledger where shift_id = s1 and entry_type = 'debit';
  select sum(gross_amount) into v2 from public.provider_remittances where shift_id = s1;
  if v is distinct from 0 or v2 is distinct from 0 then fails := fails || coalesce('[C6a removed line: budget ' || v || ', remittance ' || v2 || ' (want 0)] ', '[shift_charge_reconciliation_regression.sql:122 failure (message had a NULL part)]'); end if;
  if (select spent_amount from public.funding_buckets where id = v_bucket) is distinct from 0 then
    fails := fails || coalesce('[C6b bucket spent ' || (select spent_amount from public.funding_buckets where id = v_bucket) || ' (want 0)] ', '[shift_charge_reconciliation_regression.sql:124 failure (message had a NULL part)]');
  end if;

  -- ---- C7 deliberate re-bill ----------------------------------------------------------------------------
  j := public.bill_completed_shift(s1, v_mgr);
  inv2 := (j->>'invoice_id')::uuid;
  if not coalesce((j->>'billed')::boolean, false) or inv2 is null then fails := fails || coalesce('[C7a re-bill refused: ' || j::text || '] ', '[shift_charge_reconciliation_regression.sql:130 failure (message had a NULL part)]'); end if;
  select sum(amount) into v from public.budget_ledger where shift_id = s1 and entry_type = 'debit';
  select sum(gross_amount) into v2 from public.provider_remittances where shift_id = s1;
  if v is distinct from 200 or v2 is distinct from 200 then fails := fails || coalesce('[C7b re-bill: budget ' || v || ', remittance ' || v2 || ' (want 200)] ', '[shift_charge_reconciliation_regression.sql:133 failure (message had a NULL part)]'); end if;
  select count(*) into n from public.provider_remittances where shift_id = s1 and entry_kind = 'original';
  if n <> 1 then fails := fails || coalesce('[C7c a second original remittance was created] ', '[shift_charge_reconciliation_regression.sql:135 failure (message had a NULL part)]'); end if;
  if (select spent_amount from public.funding_buckets where id = v_bucket) is distinct from 200 then fails := fails || coalesce('[C7d bucket spent not 200] ', '[shift_charge_reconciliation_regression.sql:136 failure (message had a NULL part)]'); end if;

  -- ---- C8 cancel / un-cancel / delete the invoice --------------------------------------------------------
  perform public.finalize_weekly_invoices(5000);
  update public.invoices set status = 'cancelled' where id = inv2;
  select sum(amount) into v from public.budget_ledger where shift_id = s1 and entry_type = 'debit';
  if v is distinct from 0 then fails := fails || coalesce('[C8a cancelled invoice: budget ' || v || '] ', '[shift_charge_reconciliation_regression.sql:142 failure (message had a NULL part)]'); end if;
  update public.invoices set status = 'approved' where id = inv2;
  select sum(amount) into v from public.budget_ledger where shift_id = s1 and entry_type = 'debit';
  if v is distinct from 200 then fails := fails || coalesce('[C8b un-cancelled invoice: budget ' || v || '] ', '[shift_charge_reconciliation_regression.sql:145 failure (message had a NULL part)]'); end if;
  update public.invoices set deleted_at = now() where id = inv2;
  select sum(amount) into v from public.budget_ledger where shift_id = s1 and entry_type = 'debit';
  select sum(gross_amount) into v2 from public.provider_remittances where shift_id = s1;
  if v is distinct from 0 or v2 is distinct from 0 then fails := fails || coalesce('[C8c deleted invoice: budget ' || v || ', remittance ' || v2 || '] ', '[shift_charge_reconciliation_regression.sql:149 failure (message had a NULL part)]'); end if;

  -- ---- C9 a cancelled shift ----------------------------------------------------------------------------------
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, employee_id, shift_date, start_time, end_time, status, unit_price, segment, ndis_support_item_number)
  values (v_t, v_a, v_pa, v_e_own, w2 + 1, '09:00', '10:00', 'completed', 100, 'ndis', v_item) returning id into s2;
  perform public.bill_completed_shift(s2, null);
  update public.client_shifts set status = 'cancelled' where id = s2;
  select sum(amount) into v from public.budget_ledger where shift_id = s2 and entry_type = 'debit';
  if v <> 0 then fails := fails || coalesce('[C9a cancelled shift still debited ' || v || '] ', '[shift_charge_reconciliation_regression.sql:157 failure (message had a NULL part)]'); end if;
  if not exists (select 1 from public.shift_alerts where shift_id = s2 and alert_type = 'billed_exceeds_attendance') then
    fails := fails || coalesce('[C9b cancelled-but-billed shift raised no alert] ', '[shift_charge_reconciliation_regression.sql:159 failure (message had a NULL part)]');
  end if;

  -- ---- C10 unapproved hours over the roster -------------------------------------------------------------------
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, employee_id, shift_date, start_time, end_time, status, unit_price, segment, ndis_support_item_number)
  values (v_t, v_a, v_pa, v_e_own, w2 + 2, '09:00', '10:00', 'completed', 100, 'ndis', v_item) returning id into s3;
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours)
  values (v_t, v_a, v_e_own, s3, (w2 + 2 + time '09:00') at time zone 'UTC', (w2 + 2 + time '10:00') at time zone 'UTC', 1) returning id into a3a;
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours)
  values (v_t, v_a, v_e_own, s3, (w2 + 2 + time '10:00') at time zone 'UTC', (w2 + 2 + time '11:00') at time zone 'UTC', 1) returning id into a3b;
  j := public.bill_completed_shift(s3, null);
  if (j->>'total')::numeric is distinct from 200 then fails := fails || coalesce('[C10a fixture: billing total ' || (j->>'total') || ' (want 2h = 200)] ', '[shift_charge_reconciliation_regression.sql:170 failure (message had a NULL part)]'); end if;
  select sum(amount) into v from public.budget_ledger where shift_id = s3 and entry_type = 'debit';
  if v is distinct from 100 then fails := fails || coalesce('[C10b unapproved overrun: budget ' || v || ' (want roster 1h = 100)] ', '[shift_charge_reconciliation_regression.sql:172 failure (message had a NULL part)]'); end if;
  update public.client_attendance set overrun_approved_at = now(), overrun_approved_by = v_mgr where id in (a3a, a3b);
  select sum(amount) into v from public.budget_ledger where shift_id = s3 and entry_type = 'debit';
  if v is distinct from 200 then fails := fails || coalesce('[C10c approved overrun: budget ' || v || ' (want 200)] ', '[shift_charge_reconciliation_regression.sql:175 failure (message had a NULL part)]'); end if;

  -- ---- C12 nothing was ever paid on s1: every adjusted row is superseded, none can be paid ------------------
  -- (20260929090600: paying rows one by one could send a superseded amount. The paid / recovered paths
  -- are pinned in release_review_regression.sql.)
  update public.claim_gate_config set require_funder_payment_before_remittance = true where tenant_id = v_t;
  if not found then
    insert into public.claim_gate_config (tenant_id, require_funder_payment_before_remittance) values (v_t, true);
  end if;
  select count(*) into n from public.provider_remittances where shift_id = s1 and status <> 'superseded';
  if n <> 0 then fails := fails || coalesce('[C12a ' || n || ' row(s) of s1 still payable after it was fully reversed] ', '[shift_charge_reconciliation_regression.sql:185 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  begin
    perform public.mark_remittance_paid((select id from public.provider_remittances where shift_id = s1 and entry_kind = 'reversal'
                                         order by created_at limit 1));
    fails := fails || coalesce('[C12b a superseded reversal was marked recovered] ', '[shift_charge_reconciliation_regression.sql:191 failure (message had a NULL part)]');
  exception when others then null; end;
  begin
    perform public.mark_remittance_paid(v_orig_remit);
    fails := fails || coalesce('[C12c a superseded original remittance was paid] ', '[shift_charge_reconciliation_regression.sql:195 failure (message had a NULL part)]');
  exception when others then null; end;
  perform set_config('role', 'postgres', true); reset role;

  -- ---- C11 keys and hardening ---------------------------------------------------------------------------------
  select count(*) into n from public.budget_ledger where shift_id in (s1, s2, s3) and idempotency_key is null;
  if n <> 0 then fails := fails || coalesce('[C11a a budget row without an idempotency key] ', '[shift_charge_reconciliation_regression.sql:201 failure (message had a NULL part)]'); end if;
  select count(*) into n from public.provider_remittances where shift_id = s1 and entry_kind <> 'original' and idempotency_key is null;
  if n <> 0 then fails := fails || coalesce('[C11b a remittance adjustment without an idempotency key] ', '[shift_charge_reconciliation_regression.sql:203 failure (message had a NULL part)]'); end if;
  begin
    insert into public.provider_remittances (tenant_id, provider_id, shift_id, gross_amount, platform_fee_amount, remittance_amount, entry_kind)
    values (v_t, v_prov, s1, -1, 0, 0, 'original');
    fails := fails || coalesce('[C11c a negative original remittance was accepted] ', '[shift_charge_reconciliation_regression.sql:207 failure (message had a NULL part)]');
  exception when check_violation then null; end;
  select string_agg(p.oid::regprocedure::text, ', ') into v_txt
  from pg_proc p
  where p.pronamespace = 'public'::regnamespace
    and p.proname in ('_reconcile_shift_charges', 'tg_shift_links_reconcile', 'tg_invoice_lines_reconcile',
                      'tg_invoices_reconcile_shifts', 'tg_attendance_reconcile', 'tg_shift_reconcile')
    and (p.provolatile <> 'v' or not p.prosecdef or not exists (select 1 from unnest(p.proconfig) c where c like 'search_path=%'));
  if v_txt is not null then fails := fails || coalesce('[C11d not volatile/definer/search_path: ' || v_txt || '] ', '[shift_charge_reconciliation_regression.sql:215 failure (message had a NULL part)]'); end if;
  if has_function_privilege('authenticated', 'public._reconcile_shift_charges(uuid,text,uuid)', 'execute')
     or has_function_privilege('anon', 'public.shift_charge_status(uuid)', 'execute') then
    fails := fails || coalesce('[C11e internal reconcile callable by clients] ', '[shift_charge_reconciliation_regression.sql:218 failure (message had a NULL part)]');
  end if;

  if fails is distinct from '' then raise exception 'shift_charge_reconciliation_regression FAIL: %', coalesce(fails, '<a failure message contained NULL; see the suite>'); end if;
  raise notice 'shift_charge_reconciliation_regression PASS';
end $$;

rollback;

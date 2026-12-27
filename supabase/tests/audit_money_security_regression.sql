-- Audit batch 1 (20260929000100_audit_money_write_security). Runs in CI against a database built from
-- migrations; everything is rolled back.
--
-- Pins:
--   W  money-table writes: an employee / viewer is refused, a manager / company_admin is allowed
--   B  worker web billing goes through bill_my_completed_shift (own shift only)
--   G  shift invoice generator: each shift on exactly one live (weekly) invoice, unpriced shifts refused
--   S  confirm_sales_order / receive_purchase_order: callable by staff, caller from auth.uid(), tenant-scoped
--   N  invoice_ndis_claims: atomic invoice + submit; never re-invoices; never half-done
--   R  release_contractor_faults: tenant-scoped, never your own provider
--   D  national reference data (SaH budgets, public holidays): platform_admin only
--   I  worker invite code issue/verify/set_pin: not executable by authenticated/anon
--   P  ensure_pm_invoice_review not client-callable; request_pm_invoice_review tenant-checked
--   A  the last company_admin cannot be removed
--   M  manual payslips are unique per employee+period; billing_grace_period has a fixed search_path
--   V  every new function is VOLATILE SECURITY DEFINER with a search_path
--   K  the unused api_keys table is gone (admin-only write checks use ip_allowlists)

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_a uuid; v_b uuid;
  v_admin uuid; v_admin2 uuid; v_mgr uuid; v_emp uuid; v_emp2 uuid; v_viewer uuid; v_mgr_b uuid; v_plat uuid;
  v_e1 uuid; v_e2 uuid;
  v_client uuid; v_client2 uuid; v_plan uuid; v_plan2 uuid; v_client_b uuid;
  v_s1 uuid; v_s2 uuid; v_s3 uuid; v_s4 uuid; v_s_unpriced uuid; v_s_emp2 uuid;
  v_inv uuid; v_run uuid; v_pe uuid; v_claim1 uuid; v_claim2 uuid; v_claim3 uuid; v_claim_sub uuid;
  v_so uuid; v_po uuid; v_prod uuid; v_so_b uuid;
  v_prov uuid; v_prov_own uuid; v_rem uuid;
  v_item text := '01_011_0107_1_1';
  v_n int; v_j jsonb; v_t text; v_state text; v_role_id uuid;
  fails text := '';
begin
  -- ---- fixtures -----------------------------------------------------------------------------
  insert into public.tenants (name, slug) values ('AMS A', 'ams-a-' || substr(md5(random()::text),1,8)) returning id into v_a;
  insert into public.tenants (name, slug) values ('AMS B', 'ams-b-' || substr(md5(random()::text),1,8)) returning id into v_b;
  -- SEC6 (20261226060300_module_entitlement_on_data): a module's data needs the module switched on and in the
  -- plan; these fixtures use paid modules, so their organisations are on Enterprise with every module on.
  update public.tenants set plan = 'enterprise' where id in (v_a, v_b);
  insert into public.tenant_modules (tenant_id, module_id, is_enabled)
  select x.tid, y.mid, true from unnest(array[v_a, v_b]) as x(tid), unnest(public.plan_default_modules('enterprise')) as y(mid)
  on conflict (tenant_id, module_id) do update set is_enabled = true;
  insert into public.tenant_registrations (tenant_id, program, status, verified_at)
  values (v_a, 'ndis', 'registered', now()), (v_b, 'ndis', 'registered', now());

  v_admin := gen_random_uuid(); v_admin2 := gen_random_uuid(); v_mgr := gen_random_uuid(); v_emp := gen_random_uuid();
  v_emp2 := gen_random_uuid(); v_viewer := gen_random_uuid(); v_mgr_b := gen_random_uuid(); v_plat := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 'ams-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'
    from unnest(array[v_admin, v_admin2, v_mgr, v_emp, v_emp2, v_viewer, v_mgr_b, v_plat]) u;
  insert into public.profiles (id, tenant_id, full_name)
  values (v_admin, v_a, 'AMS Admin'), (v_admin2, v_a, 'AMS Admin Two'), (v_mgr, v_a, 'AMS Manager'), (v_emp, v_a, 'AMS Worker'),
         (v_emp2, v_a, 'AMS Worker Two'), (v_viewer, v_a, 'AMS Viewer'), (v_mgr_b, v_b, 'AMS Manager B'), (v_plat, v_a, 'AMS Platform')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role)
  values (v_admin, 'company_admin'), (v_mgr, 'manager'), (v_emp, 'employee'), (v_emp2, 'employee'),
         (v_viewer, 'viewer'), (v_mgr_b, 'manager'), (v_plat, 'platform_admin')
  on conflict do nothing;
  insert into public.employees (tenant_id, user_id, full_name, is_active) values (v_a, v_emp, 'AMS Worker', true) returning id into v_e1;
  insert into public.employees (tenant_id, user_id, full_name, is_active) values (v_a, v_emp2, 'AMS Worker Two', true) returning id into v_e2;

  insert into public.clients (tenant_id, name, segment, plan_management_type) values (v_a, 'AMS Participant', 'ndis', 'ndia_managed') returning id into v_client;
  insert into public.clients (tenant_id, name, segment, plan_management_type) values (v_a, 'AMS Participant Two', 'ndis', 'ndia_managed') returning id into v_client2;
  insert into public.clients (tenant_id, name, segment, plan_management_type) values (v_b, 'AMS Participant B', 'ndis', 'ndia_managed') returning id into v_client_b;
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, plan_start_date, plan_end_date, total_budget)
  values (v_a, v_client, 'ndis', 'ndis', 'active', current_date - 30, current_date + 300, 100000) returning id into v_plan;
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, plan_start_date, plan_end_date, total_budget)
  values (v_a, v_client2, 'ndis', 'ndis', 'active', current_date - 30, current_date + 300, 100000) returning id into v_plan2;
  insert into public.engagement_classifications (tenant_id, care_plan_id, client_id, version, config_key, program, management_type, status, effective_from, reason)
  values (v_a, v_plan, v_client, 1, 'ndis.ndia_managed', 'ndis', 'ndia_managed', 'active', current_date - 30, 'regression fixture'),
         (v_a, v_plan2, v_client2, 1, 'ndis.ndia_managed', 'ndis', 'ndia_managed', 'active', current_date - 30, 'regression fixture');
  insert into public.funding_buckets (tenant_id, client_id, segment, category_name, category_code, allocated_amount, is_active)
  values (v_a, v_client, 'ndis', 'Core', public.ndis_item_bucket_code(v_item), 100000, true),
         (v_a, v_client2, 'ndis', 'Core', public.ndis_item_bucket_code(v_item), 100000, true);

  insert into public.client_shifts (tenant_id, client_id, care_plan_id, employee_id, shift_date, start_time, end_time, status, unit_price, segment, ndis_support_item_number)
  values (v_a, v_client, v_plan, v_e1, current_date - 3, '09:00', '11:00', 'completed', 100, 'ndis', v_item) returning id into v_s1;
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, employee_id, shift_date, start_time, end_time, status, unit_price, segment, ndis_support_item_number)
  -- Same worker as v_s1, so later the same day (a worker can't be on two shifts at once — 20261028100000).
  values (v_a, v_client2, v_plan2, v_e1, current_date - 3, '11:00', '13:00', 'completed', 100, 'ndis', v_item) returning id into v_s2;
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, employee_id, shift_date, start_time, end_time, status, unit_price, segment, ndis_support_item_number)
  values (v_a, v_client2, v_plan2, v_e1, current_date - 2, '09:00', '12:00', 'completed', 100, 'ndis', v_item) returning id into v_s3;
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, employee_id, shift_date, start_time, end_time, status, unit_price, segment, ndis_support_item_number)
  values (v_a, v_client, v_plan, v_e2, current_date - 2, '09:00', '10:00', 'completed', 100, 'ndis', v_item) returning id into v_s_emp2;
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, employee_id, shift_date, start_time, end_time, status, unit_price, segment, ndis_support_item_number)
  values (v_a, v_client, v_plan, v_e1, current_date - 1, '09:00', '10:00', 'completed', null, 'ndis', v_item) returning id into v_s_unpriced;
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, employee_id, shift_date, start_time, end_time, status, unit_price, segment, ndis_support_item_number)
  values (v_a, v_client2, v_plan2, v_e1, current_date - 1, '10:00', '11:00', 'completed', 100, 'ndis', v_item) returning id into v_s4;

  insert into public.invoices (tenant_id, invoice_number, status, subtotal, tax_amount, total, source_type)
  values (v_a, 'AMS-FIX-1', 'draft', 100, 0, 100, 'manual') returning id into v_inv;
  insert into public.payroll_runs (tenant_id, run_number, period_start, period_end, status, total_gross, total_tax, total_super, total_net)
  values (v_a, 'AMS-RUN-1', current_date - 14, current_date - 1, 'draft', 1000, 100, 120, 900) returning id into v_run;
  insert into public.payroll_entries (tenant_id, payroll_run_id, employee_id, gross_pay, net_pay)
  values (v_a, v_run, v_e1, 500, 450) returning id into v_pe;

  -- ============================================================================================
  -- W: money-table writes
  -- ============================================================================================
  foreach v_role_id in array array[v_emp, v_viewer] loop
    perform set_config('role', 'authenticated', true);
    perform set_config('request.jwt.claims', json_build_object('sub', v_role_id, 'role', 'authenticated')::text, true);

    begin
      insert into public.invoices (tenant_id, invoice_number, status, subtotal, tax_amount, total, source_type)
      values (v_a, 'AMS-EVIL-' || substr(md5(random()::text),1,6), 'draft', 1, 0, 1, 'manual');
      fails := fails || coalesce('[W1 non-staff inserted an invoice] ', '[audit_money_security_regression.sql:103 failure (message had a NULL part)]');
    exception when insufficient_privilege then null; end;

    update public.invoices set status = 'paid' where id = v_inv;
    get diagnostics v_n = row_count;
    if v_n <> 0 then fails := fails || coalesce('[W2 non-staff marked an invoice paid] ', '[audit_money_security_regression.sql:108 failure (message had a NULL part)]'); end if;

    delete from public.invoices where id = v_inv;
    get diagnostics v_n = row_count;
    if v_n <> 0 then fails := fails || coalesce('[W3 non-staff deleted an invoice] ', '[audit_money_security_regression.sql:112 failure (message had a NULL part)]'); end if;

    -- (since SEC7 part d no client writes runs or entries at all: refused outright, or no row)
    begin
      update public.payroll_runs set status = 'paid', approved_at = now() where id = v_run;
      get diagnostics v_n = row_count;
      if v_n <> 0 then fails := fails || coalesce('[W4 non-staff approved/paid a payroll run] ', '[audit_money_security_regression.sql:116 failure (message had a NULL part)]'); end if;
    exception when insufficient_privilege then null; end;

    begin
      update public.payroll_entries set gross_pay = 99999, net_pay = 99999 where id = v_pe;
      get diagnostics v_n = row_count;
      if v_n <> 0 then fails := fails || coalesce('[W5 non-staff raised their own pay] ', '[audit_money_security_regression.sql:120 failure (message had a NULL part)]'); end if;
    exception when insufficient_privilege then null; end;

    begin
      insert into public.payments (tenant_id, invoice_id, amount, method) values (v_a, v_inv, 100, 'cash');
      fails := fails || coalesce('[W6 non-staff recorded a payment] ', '[audit_money_security_regression.sql:124 failure (message had a NULL part)]');
    exception when insufficient_privilege then null; end;

    begin
      insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, status)
      values (v_a, v_client, v_item, 1, 10, 10, current_date - 1, 'draft');
      fails := fails || coalesce('[W7 non-staff created an NDIS claim] ', '[audit_money_security_regression.sql:130 failure (message had a NULL part)]');
    exception when insufficient_privilege then null; end;

    begin
      insert into public.schads_pay_rates (tenant_id) values (v_a);
      fails := fails || coalesce('[W8 non-staff wrote award rates] ', '[audit_money_security_regression.sql:135 failure (message had a NULL part)]');
    exception when insufficient_privilege or not_null_violation then
      if sqlstate <> '42501' then fails := fails || coalesce('[W8 award-rate insert not refused by RLS: ' || sqlerrm || '] ', '[audit_money_security_regression.sql:137 failure (message had a NULL part)]'); end if;
    end;

    update public.funding_buckets set allocated_amount = 1 where tenant_id = v_a;
    get diagnostics v_n = row_count;
    if v_n <> 0 then fails := fails || coalesce('[W9 non-staff edited funding buckets] ', '[audit_money_security_regression.sql:142 failure (message had a NULL part)]'); end if;

    -- reads: Q38 scoped invoices to office staff and office readers — a worker reads none, a viewer still reads
    select count(*) into v_n from public.invoices where id = v_inv;
    if v_n <> (case when v_role_id = v_emp then 0 else 1 end) then
      fails := fails || coalesce('[W10 ' || case when v_role_id = v_emp then 'the worker' else 'the viewer' end
                                        || ' read ' || v_n || ' invoice(s), wanted ' || case when v_role_id = v_emp then '0 (Q38)' else '1' end || '] ',
                               '[audit_money_security_regression.sql:145 failure (message had a NULL part)]');
    end if;

    perform set_config('role', 'postgres', true); reset role;
  end loop;

  -- a manager may write
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  begin
    insert into public.invoices (tenant_id, invoice_number, status, subtotal, tax_amount, total, source_type)
    values (v_a, 'AMS-MGR-1', 'draft', 5, 0, 5, 'manual');
  exception when others then fails := fails || coalesce('[W11 manager could not create an invoice: ' || sqlerrm || '] ', '[audit_money_security_regression.sql:156 failure (message had a NULL part)]'); end;
  -- a manager changes a run through the server's functions (SEC7 part d), never by writing it
  begin
    perform public.set_payroll_run_notes(v_run, 'reviewed');
  exception when others then fails := fails || coalesce('[W12 manager could not set a payroll run''s notes: ' || sqlerrm || '] ', '[audit_money_security_regression.sql:159 failure (message had a NULL part)]'); end;
  begin
    update public.payroll_runs set notes = 'reviewed again' where id = v_run;
    fails := fails || coalesce('[W12b manager wrote a payroll run directly] ', '[audit_money_security_regression.sql:159 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  begin
    insert into public.ip_allowlists (tenant_id, ip_address) values (v_a, '203.0.113.10');
    fails := fails || coalesce('[W13 manager added an IP allowlist entry (admin only)] ', '[audit_money_security_regression.sql:162 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  perform set_config('role', 'postgres', true); reset role;

  -- a company_admin may write, including admin-only tables
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  -- Payments go through record_payment() (20261224220400_invoices_payments_server.sql), on an issued invoice,
  -- and a manual invoice is issued at its lines' total (so it needs one).
  begin
    insert into public.invoice_line_items (tenant_id, invoice_id, description, quantity, unit_price, tax_rate)
    values (v_a, v_inv, 'AMS line', 1, 100, 0);
    update public.invoices set status = 'sent' where id = v_inv;
    perform public.record_payment(v_inv, 10, 'cash');
  exception when others then fails := fails || coalesce('[W14 company_admin could not record a payment: ' || sqlerrm || '] ', '[audit_money_security_regression.sql:176 failure (message had a NULL part)]'); end;
  begin
    insert into public.ip_allowlists (tenant_id, ip_address, created_by) values (v_a, '203.0.113.11', v_admin);  -- created_by: the caller (20261029150000)
  exception when others then fails := fails || coalesce('[W15 company_admin could not add an IP allowlist entry: ' || sqlerrm || '] ', '[audit_money_security_regression.sql:179 failure (message had a NULL part)]'); end;
  perform set_config('role', 'postgres', true); reset role;

  -- ============================================================================================
  -- B: worker web billing through the server chain
  -- ============================================================================================
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_emp, 'role', 'authenticated')::text, true);
  begin
    v_j := public.bill_my_completed_shift(v_s1);
    if coalesce((v_j->>'billed')::boolean, false) is not true then fails := fails || coalesce('[B1 worker own shift not billed: ' || v_j::text || '] ', '[audit_money_security_regression.sql:189 failure (message had a NULL part)]'); end if;
  exception when others then fails := fails || coalesce('[B1 worker own shift billing raised: ' || sqlerrm || '] ', '[audit_money_security_regression.sql:190 failure (message had a NULL part)]'); end;
  begin
    perform public.bill_my_completed_shift(v_s_emp2);
    fails := fails || coalesce('[B2 worker billed someone else''s shift] ', '[audit_money_security_regression.sql:193 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  perform set_config('role', 'postgres', true); reset role;
  select count(*) into v_n from public.invoice_shift_links where shift_id = v_s1 and released_at is null;
  if v_n <> 1 then fails := fails || coalesce('[B3 worker-billed shift is on ' || v_n || ' live invoices] ', '[audit_money_security_regression.sql:197 failure (message had a NULL part)]'); end if;

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr_b, 'role', 'authenticated')::text, true);
  begin
    perform public.bill_my_completed_shift(v_s2);
    fails := fails || coalesce('[B4 another tenant''s manager billed our shift] ', '[audit_money_security_regression.sql:203 failure (message had a NULL part)]');
  exception when others then null; end;
  perform set_config('role', 'postgres', true); reset role;

  -- ============================================================================================
  -- G: shift invoice generator
  -- ============================================================================================
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_emp, 'role', 'authenticated')::text, true);
  begin
    perform public.bill_selected_shifts(array[v_s2]);
    fails := fails || coalesce('[G1 a worker ran the invoice generator] ', '[audit_money_security_regression.sql:214 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  perform set_config('role', 'postgres', true); reset role;

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  begin
    perform public.bill_selected_shifts(array[v_s2, v_s_unpriced]);
    fails := fails || coalesce('[G2 an unpriced shift was invoiced] ', '[audit_money_security_regression.sql:222 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like 'UNPRICED_SHIFTS%' or sqlerrm not like '%AMS Participant%' then fails := fails || coalesce('[G2 unexpected: ' || sqlerrm || '] ', '[audit_money_security_regression.sql:224 failure (message had a NULL part)]'); end if;
  end;
  perform set_config('role', 'postgres', true); reset role;
  select count(*) into v_n from public.invoice_shift_links where shift_id = v_s2;
  if v_n <> 0 then fails := fails || coalesce('[G3 the priced shift in a refused batch was billed anyway] ', '[audit_money_security_regression.sql:228 failure (message had a NULL part)]'); end if;

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_j := public.bill_selected_shifts(array[v_s2, v_s3]);   -- two shifts, same participant
  if (v_j->>'billed')::int is distinct from 2 then fails := fails || coalesce('[G4 expected 2 billed, got ' || v_j::text || '] ', '[audit_money_security_regression.sql:233 failure (message had a NULL part)]'); end if;
  v_j := public.bill_selected_shifts(array[v_s2, v_s3, v_s4]);   -- re-run: only the new one bills
  if (v_j->>'billed')::int is distinct from 1 or (v_j->>'not_billed')::int is distinct from 2 then
    fails := fails || coalesce('[G5 re-run double-billed: ' || v_j::text || '] ', '[audit_money_security_regression.sql:236 failure (message had a NULL part)]');
  end if;
  perform set_config('role', 'postgres', true); reset role;
  -- Weekly participant invoices (20260929040000): each shift is on exactly one live invoice, and two
  -- shifts for the same participant in the same billing week share it.
  select count(*) into v_n from public.invoice_shift_links where shift_id in (v_s2, v_s3, v_s4) and released_at is null;
  if v_n <> 3 or (select count(distinct shift_id) from public.invoice_shift_links where shift_id in (v_s2, v_s3, v_s4) and released_at is null) <> 3 then
    fails := fails || coalesce('[G6 expected exactly one live invoice per shift (3 links), got ' || v_n || '] ', '[audit_money_security_regression.sql:243 failure (message had a NULL part)]');
  end if;
  -- v_s2 / v_s3 / v_s4 are all the same participant and payer: they share an invoice exactly when
  -- they fall in the same billing week.
  if (public.billing_week_start(current_date - 3) = public.billing_week_start(current_date - 2))
     is distinct from (public.shift_invoice_id(v_s2) = public.shift_invoice_id(v_s3)) then
    fails := fails || coalesce('[G7 weekly grouping wrong for v_s2/v_s3] ', '[audit_money_security_regression.sql:249 failure (message had a NULL part)]');
  end if;
  if (public.billing_week_start(current_date - 2) = public.billing_week_start(current_date - 1))
     is distinct from (public.shift_invoice_id(v_s3) = public.shift_invoice_id(v_s4)) then
    fails := fails || coalesce('[G8 weekly grouping wrong for v_s3/v_s4] ', '[audit_money_security_regression.sql:253 failure (message had a NULL part)]');
  end if;

  -- ============================================================================================
  -- S: confirm sales order / receive goods
  -- ============================================================================================
  if not has_function_privilege('authenticated', 'public.confirm_sales_order(uuid,uuid)', 'execute')
     or not has_function_privilege('authenticated', 'public.receive_purchase_order(uuid,uuid)', 'execute') then
    fails := fails || coalesce('[S0 authenticated cannot execute confirm/receive] ', '[audit_money_security_regression.sql:261 failure (message had a NULL part)]');
  end if;
  insert into public.products (tenant_id, name, stock_qty) values (v_a, 'AMS Widget', 10) returning id into v_prod;
  insert into public.sales_orders (tenant_id, order_number, status, total) values (v_a, 'AMS-SO-1', 'draft', 50) returning id into v_so;
  insert into public.sales_order_items (order_id, product_id, quantity, unit_price, subtotal) values (v_so, v_prod, 2, 25, 50);
  insert into public.purchase_orders (tenant_id, order_number, status, total) values (v_a, 'AMS-PO-1', 'confirmed', 30) returning id into v_po;
  insert into public.purchase_order_items (order_id, product_id, quantity, unit_price, subtotal) values (v_po, v_prod, 3, 10, 30);

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_emp, 'role', 'authenticated')::text, true);
  begin
    perform public.confirm_sales_order(v_so, v_mgr);   -- a spoofed _user_id must not help
    fails := fails || coalesce('[S1 an employee confirmed a sales order] ', '[audit_money_security_regression.sql:273 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr_b, 'role', 'authenticated')::text, true);
  begin
    perform public.confirm_sales_order(v_so, v_mgr_b);
    fails := fails || coalesce('[S2 another tenant''s manager confirmed our order] ', '[audit_money_security_regression.sql:279 failure (message had a NULL part)]');
  exception when others then null; end;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_j := public.confirm_sales_order(v_so, v_emp)::jsonb;
  if v_j->>'invoice_number' is null or (v_j->>'stock_movements_created')::int is distinct from 1 then fails := fails || coalesce('[S3 confirm result ' || v_j::text || '] ', '[audit_money_security_regression.sql:284 failure (message had a NULL part)]'); end if;
  v_j := public.receive_purchase_order(v_po, v_emp)::jsonb;
  if v_j->>'invoice_number' is null then fails := fails || coalesce('[S4 receive result ' || v_j::text || '] ', '[audit_money_security_regression.sql:286 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'postgres', true); reset role;
  select count(*) into v_n from public.invoices where source_type = 'sales_order' and source_id = v_so and created_by = v_mgr;
  if v_n <> 1 then fails := fails || coalesce('[S5 sales invoice not attributed to the real caller] ', '[audit_money_security_regression.sql:289 failure (message had a NULL part)]'); end if;
  select stock_qty into v_n from public.products where id = v_prod;
  if v_n is distinct from 11 then fails := fails || coalesce('[S6 stock expected 11 (10 - 2 + 3), got ' || v_n || '] ', '[audit_money_security_regression.sql:291 failure (message had a NULL part)]'); end if;

  -- ============================================================================================
  -- N: NDIS claims invoice + submit, atomically
  -- ============================================================================================
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, supports_delivered_from, supports_delivered_to, status)
  values (v_a, v_client, v_item, 1, 50, 50, current_date - 5, current_date - 5, current_date - 5, 'draft') returning id into v_claim1;
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, supports_delivered_from, supports_delivered_to, status)
  values (v_a, v_client, v_item, 2, 50, 100, current_date - 4, current_date - 4, current_date - 4, 'draft') returning id into v_claim2;
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, supports_delivered_from, supports_delivered_to, status, invoice_id)
  values (v_a, v_client, v_item, 1, 50, 50, current_date - 4, current_date - 4, current_date - 4, 'draft', v_inv) returning id into v_claim3;
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, supports_delivered_from, supports_delivered_to, status)
  values (v_a, v_client, v_item, 1, 50, 50, current_date - 6, current_date - 6, current_date - 6, 'submitted') returning id into v_claim_sub;

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_emp, 'role', 'authenticated')::text, true);
  begin
    perform public.invoice_ndis_claims(array[v_claim1], true);
    fails := fails || coalesce('[N1 an employee submitted claims] ', '[audit_money_security_regression.sql:309 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  begin
    perform public.invoice_ndis_claims(array[v_claim1, v_claim_sub], true);
    fails := fails || coalesce('[N2 a non-draft claim was accepted] ', '[audit_money_security_regression.sql:315 failure (message had a NULL part)]');
  exception when others then null; end;
  begin
    perform public.invoice_ndis_claims(array[v_claim3], false);
    fails := fails || coalesce('[N3 an already-invoiced claim was invoiced again] ', '[audit_money_security_regression.sql:319 failure (message had a NULL part)]');
  exception when others then null; end;
  perform set_config('role', 'postgres', true); reset role;
  select count(*) into v_n from public.ndis_claims where id = v_claim1 and status = 'draft' and invoice_id is null;
  if v_n <> 1 then fails := fails || coalesce('[N4 a refused batch left claim changes behind] ', '[audit_money_security_regression.sql:323 failure (message had a NULL part)]'); end if;

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_j := public.invoice_ndis_claims(array[v_claim1, v_claim2, v_claim3], true);
  perform set_config('role', 'postgres', true); reset role;
  if (v_j->>'invoice_count')::int is distinct from 1 or (v_j->>'already_invoiced')::int is distinct from 1 then fails := fails || coalesce('[N5 submit result ' || v_j::text || '] ', '[audit_money_security_regression.sql:329 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.invoices i
   where i.id = (v_j->'invoices'->0->>'invoice_id')::uuid and i.source_type = 'ndis_claim' and i.source_id is not null and i.total = 150;
  if v_n <> 1 then fails := fails || coalesce('[N6 claim invoice missing source/total] ', '[audit_money_security_regression.sql:332 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.ndis_claims
   where id in (v_claim1, v_claim2) and status = 'submitted' and invoice_id = (v_j->'invoices'->0->>'invoice_id')::uuid;
  if v_n <> 2 then fails := fails || coalesce('[N7 claims not linked + submitted] ', '[audit_money_security_regression.sql:335 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.ndis_claims where id = v_claim3 and invoice_id = v_inv and status = 'submitted';
  if v_n <> 1 then fails := fails || coalesce('[N8 an already-invoiced claim was re-linked] ', '[audit_money_security_regression.sql:337 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.invoice_line_items where invoice_id = (v_j->'invoices'->0->>'invoice_id')::uuid;
  if v_n <> 2 then fails := fails || coalesce('[N9 expected 2 invoice lines, got ' || v_n || '] ', '[audit_money_security_regression.sql:339 failure (message had a NULL part)]'); end if;

  -- ============================================================================================
  -- R: release_contractor_faults
  -- ============================================================================================
  insert into ndis.providers (entity_name) values ('AMS Subcontractor') returning id into v_prov;
  insert into ndis.providers (entity_name) values ('AMS Own Provider') returning id into v_prov_own;
  insert into public.contractor_compliance_faults (tenant_id, provider_id, fault_type) values (v_a, v_prov, 'unauthorized_delivery');
  insert into public.provider_remittances (tenant_id, provider_id, gross_amount, platform_fee_amount, remittance_amount, status)
  values (v_a, v_prov, 100, 18, 82, 'held') returning id into v_rem;
  insert into public.business_entities (tenant_id, entity_type, legal_name, provider_id, own_tenant_id)
  values (v_a, 'subcontractor', 'AMS Own Sub Pty Ltd', v_prov_own, v_b);
  insert into public.contractor_compliance_faults (tenant_id, provider_id, fault_type) values (v_a, v_prov_own, 'unauthorized_delivery');

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr_b, 'role', 'authenticated')::text, true);
  v_n := public.release_contractor_faults(v_prov, 'cross-tenant attempt');
  if v_n is distinct from 0 then fails := fails || coalesce('[R1 another tenant released our faults] ', '[audit_money_security_regression.sql:356 failure (message had a NULL part)]'); end if;
  begin
    perform public.release_contractor_faults(v_prov_own, 'self release');
    fails := fails || coalesce('[R2 a subcontractor released its own holds] ', '[audit_money_security_regression.sql:359 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  perform set_config('role', 'postgres', true); reset role;
  select count(*) into v_n from public.provider_remittances where id = v_rem and status = 'held';
  if v_n <> 1 then fails := fails || coalesce('[R3 cross-tenant call released a held remittance] ', '[audit_money_security_regression.sql:363 failure (message had a NULL part)]'); end if;

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_n := public.release_contractor_faults(v_prov, 'reviewed');
  perform set_config('role', 'postgres', true); reset role;
  if v_n is distinct from 1 then fails := fails || coalesce('[R4 own-tenant manager could not release (' || v_n || ')] ', '[audit_money_security_regression.sql:369 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.provider_remittances where id = v_rem and status = 'pending';
  if v_n <> 1 then fails := fails || coalesce('[R5 remittance not returned to pending] ', '[audit_money_security_regression.sql:371 failure (message had a NULL part)]'); end if;

  -- ============================================================================================
  -- D: national reference data
  -- ============================================================================================
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  begin
    perform public.load_sah_classification_budget(3, date '2031-07-01', 1234, 10);
    fails := fails || coalesce('[D1 a company_admin loaded national SaH budgets] ', '[audit_money_security_regression.sql:380 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  begin
    insert into public.public_holidays (jurisdiction, holiday_date, name) values ('NSW', date '2031-01-02', 'Fake day');
    fails := fails || coalesce('[D2 a company_admin added a public holiday] ', '[audit_money_security_regression.sql:384 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_plat, 'role', 'authenticated')::text, true);
  begin
    perform public.load_sah_classification_budget(3, date '2031-07-01', 1234, 10);
    insert into public.public_holidays (jurisdiction, holiday_date, name) values ('NSW', date '2031-01-03', 'Platform day');
  exception when others then fails := fails || coalesce('[D3 platform_admin refused: ' || sqlerrm || '] ', '[audit_money_security_regression.sql:391 failure (message had a NULL part)]'); end;
  perform set_config('role', 'postgres', true); reset role;

  -- ============================================================================================
  -- I / P: service-only functions
  -- ============================================================================================
  select string_agg(f, ', ') into v_t from unnest(array[
    'public.worker_mobile_invite_code_issue(text,text)', 'public.worker_mobile_invite_code_verify(text,text)',
    'public.worker_mobile_set_pin(text,text)', 'public.ensure_pm_invoice_review(uuid)', 'public.bill_completed_shift(uuid,uuid)']) f
  where has_function_privilege('authenticated', f, 'execute') or has_function_privilege('anon', f, 'execute');
  if v_t is not null then fails := fails || coalesce('[I1 client-executable service functions: ' || v_t || '] ', '[audit_money_security_regression.sql:401 failure (message had a NULL part)]'); end if;

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr_b, 'role', 'authenticated')::text, true);
  begin
    perform public.request_pm_invoice_review(v_inv);
    fails := fails || coalesce('[P1 another tenant queued our invoice for PM review] ', '[audit_money_security_regression.sql:407 failure (message had a NULL part)]');
  exception when others then null; end;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_emp, 'role', 'authenticated')::text, true);
  begin
    perform public.request_pm_invoice_review(v_inv);
    fails := fails || coalesce('[P2 a worker queued an invoice for PM review] ', '[audit_money_security_regression.sql:413 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  perform set_config('role', 'postgres', true); reset role;

  -- ============================================================================================
  -- A: last company_admin
  -- ============================================================================================
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  begin
    -- Roles change only through revoke_user_role / grant_user_role (20261029130000_two_person_identity).
    perform public.revoke_user_role(v_admin, 'company_admin', null);
    fails := fails || coalesce('[A1 the only company_admin removed their own role] ', '[audit_money_security_regression.sql:425 failure (message had a NULL part)]');
  exception when check_violation then
    if sqlerrm not like 'LAST_COMPANY_ADMIN%' then fails := fails || coalesce('[A1 unexpected: ' || sqlerrm || '] ', '[audit_money_security_regression.sql:427 failure (message had a NULL part)]'); end if;
  end;
  perform set_config('role', 'postgres', true); reset role;
  insert into public.user_roles (user_id, role) values (v_admin2, 'company_admin');
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  begin
    v_j := public.revoke_user_role(v_admin2, 'company_admin', null);
    if (v_j->>'revoked')::boolean is not true then fails := fails || coalesce('[A2 could not remove a non-last company_admin: ' || coalesce(v_j::text, 'null') || '] ', '[audit_money_security_regression.sql:435 failure (message had a NULL part)]'); end if;
  exception when others then fails := fails || coalesce('[A2 raised: ' || sqlerrm || '] ', '[audit_money_security_regression.sql:436 failure (message had a NULL part)]'); end;
  perform set_config('role', 'postgres', true); reset role;

  -- ============================================================================================
  -- M: payslip uniqueness, billing_grace_period search_path
  -- ============================================================================================
  insert into public.payslips (tenant_id, employee_id, period_start, period_end, gross_salary, deductions, net_salary)
  values (v_a, v_e1, current_date - 14, current_date - 1, 100, 0, 100);
  begin
    insert into public.payslips (tenant_id, employee_id, period_start, period_end, gross_salary, deductions, net_salary)
    values (v_a, v_e1, current_date - 14, current_date - 1, 100, 0, 100);
    fails := fails || coalesce('[M1 duplicate manual payslip accepted] ', '[audit_money_security_regression.sql:447 failure (message had a NULL part)]');
  exception when unique_violation then null; end;
  select array_to_string(proconfig, ',') into v_t from pg_proc where oid = 'public.billing_grace_period()'::regprocedure;
  if coalesce(v_t, '') not like '%search_path%' then fails := fails || coalesce('[M2 billing_grace_period has a mutable search_path] ', '[audit_money_security_regression.sql:450 failure (message had a NULL part)]'); end if;

  -- ============================================================================================
  -- V: new/replaced functions are VOLATILE SECURITY DEFINER with a pinned search_path
  -- ============================================================================================
  select string_agg(p.oid::regprocedure::text, ', ') into v_t
  from pg_proc p
  where p.pronamespace = 'public'::regnamespace
    and p.proname in ('bill_my_completed_shift', 'bill_selected_shifts', 'confirm_sales_order', 'receive_purchase_order',
                      'invoice_ndis_claims', 'release_contractor_faults', 'load_sah_classification_budget',
                      'request_pm_invoice_review', 'tg_keep_last_company_admin', 'invoice_timesheet_entries')
    and (p.provolatile <> 'v' or not p.prosecdef or not exists (select 1 from unnest(p.proconfig) c where c like 'search_path=%'));
  if v_t is not null then fails := fails || coalesce('[V1 not volatile/definer/search_path: ' || v_t || '] ', '[audit_money_security_regression.sql:462 failure (message had a NULL part)]'); end if;

  -- V2: the staff-only write policies are only safe if every SQL writer of those tables runs as the
  --     owner. A SECURITY INVOKER function (or trigger) that writes them on a worker's behalf would
  --     start failing under the new policies; one that calls a service-only function would be
  --     refused. Fails the build if any migration adds such a function.
  select string_agg(distinct p.oid::regprocedure::text || ' -> ' || t.n, ', ') into v_t
  from pg_proc p
  cross join unnest(array['invoices', 'invoice_items', 'invoice_line_items', 'invoice_adjustments', 'invoice_settings',
    'payments', 'payroll_runs', 'payroll_entries', 'payslips', 'super_records', 'super_batches',
    'payroll_payment_batches', 'payroll_bank_sessions', 'ndis_claims', 'ndis_price_guide',
    'hcp_price_guide', 'schads_pay_rates', 'funding_buckets', 'bank_accounts',
    'coordinator_billing_entries', 'role_permissions', 'ip_allowlists']) as t(n)
  where p.pronamespace = 'public'::regnamespace and not p.prosecdef
    and p.prosrc ~* ('(insert\s+into|update|delete\s+from)\s+(public\.)?' || t.n || '\M');
  if v_t is not null then fails := fails || coalesce('[V2 SECURITY INVOKER writers of staff-only tables: ' || v_t || '] ', '[audit_money_security_regression.sql:477 failure (message had a NULL part)]'); end if;

  select string_agg(p.oid::regprocedure::text, ', ') into v_t
  from pg_proc p
  where p.pronamespace = 'public'::regnamespace and not p.prosecdef
    and p.prosrc ~* '(ensure_pm_invoice_review|worker_mobile_invite_code_issue|worker_mobile_invite_code_verify|worker_mobile_set_pin|bill_completed_shift)\s*\(';
  if v_t is not null then fails := fails || coalesce('[V3 SECURITY INVOKER callers of service-only functions: ' || v_t || '] ', '[audit_money_security_regression.sql:483 failure (message had a NULL part)]'); end if;

  -- the unused api_keys table was dropped (20260929090300); API access is OAuth clients only
  if to_regclass('public.api_keys') is not null then fails := fails || coalesce('[K1 public.api_keys still exists] ', '[audit_money_security_regression.sql:486 failure (message had a NULL part)]'); end if;

  if fails is distinct from '' then raise exception 'audit_money_security_regression FAIL: %', coalesce(fails, '<a failure message contained NULL; see the suite>'); end if;
  raise notice 'audit_money_security_regression PASS';
end $$;

rollback;

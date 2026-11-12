-- Probe: which ndis_claims writers survive REVOKE INSERT, UPDATE, DELETE ... FROM authenticated.
-- The REVOKE runs inside this transaction and is rolled back with everything else.
\set ON_ERROR_STOP on
begin;
do $$
declare
  v_t uuid; v_mgr uuid; v_a uuid; v_pa uuid; v_item text := '01_011_0107_1_1';
  wc date; w2 date; s1 uuid; s2 uuid; s3 uuid; inv uuid; j jsonb; n int; c1 uuid; c2 uuid; c3 uuid; v_s text; v_q numeric;
begin
  insert into public.tenants (name, slug) values ('RVK', 'rvk-' || substr(md5(random()::text),1,8)) returning id into v_t;
  update public.tenants set timezone = 'UTC' where id = v_t;
  insert into public.tenant_registrations (tenant_id, program, status, verified_at) values (v_t, 'ndis', 'registered', now());
  v_mgr := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  values (v_mgr, 'rvk-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}', '{}', 'authenticated','authenticated');
  insert into public.profiles (id, tenant_id, full_name) values (v_mgr, v_t, 'RVK Manager')
    on conflict (id) do update set tenant_id = excluded.tenant_id;
  insert into public.user_roles (user_id, role) values (v_mgr, 'manager') on conflict do nothing;
  wc := public.billing_week_start(current_date); w2 := wc - 14;
  insert into public.clients (tenant_id, name, segment, plan_management_type) values (v_t, 'RVK Alice', 'ndis', 'ndia_managed') returning id into v_a;
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, plan_start_date, plan_end_date, total_budget)
  values (v_t, v_a, 'ndis', 'ndis', 'active', w2 - 30, current_date + 300, 100000) returning id into v_pa;
  insert into public.engagement_classifications (tenant_id, care_plan_id, client_id, version, config_key, program, management_type, status, effective_from, reason)
  values (v_t, v_pa, v_a, 1, 'ndis.ndia_managed', 'ndis', 'ndia_managed', 'active', w2 - 30, 'probe fixture');
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, shift_date, start_time, end_time, status, unit_price, segment, ndis_support_item_number)
  values (v_t, v_a, v_pa, w2, '09:00', '11:00', 'completed', 60, 'ndis', v_item) returning id into s1;
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, shift_date, start_time, end_time, status, unit_price, segment, ndis_support_item_number)
  values (v_t, v_a, v_pa, w2 + 1, '09:00', '11:00', 'completed', 60, 'ndis', v_item) returning id into s2;
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, shift_date, start_time, end_time, status, unit_price, segment, ndis_support_item_number)
  values (v_t, v_a, v_pa, w2 + 2, '09:00', '11:00', 'completed', 60, 'ndis', v_item) returning id into s3;
  j := public.bill_completed_shift(s1, null); inv := (j->>'invoice_id')::uuid;
  perform public.bill_completed_shift(s2, null);
  perform public.bill_completed_shift(s3, null);


  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  j := public.issue_weekly_invoices(array[inv]);
  select id into c1 from public.ndis_claims where shift_id = s1;
  -- exactly what NDISClaimsManager.exportBulkCsv writes after the NDIA bulk CSV download
  update public.ndis_claims set claim_reference = 'CLM-EXPORTED1', payment_status = 'pending', registration_number = '4050000000', abn = '11111111111'
   where id = c1;
  perform set_config('role', 'postgres', true); reset role;
  raise notice 'X1 exported claim: %', (select row(status, claim_reference, payment_status, invoice_id = inv, quantity, unit_price, total) from public.ndis_claims where id = c1);
  update public.invoices set deleted_at = now() where id = inv;
  begin
    update public.client_shifts set unit_price = 75 where id = s1;
    raise notice 'X2 shift s1 repriced to 75 (as postgres)';
  exception when others then raise notice 'X2 reprice refused: % %', sqlstate, sqlerrm; end;
  perform public.bill_unbilled_completed_shifts(500);
  perform public.finalize_weekly_invoices(5000);
  raise notice 'X3 after delete + re-bill + finalize: %', (select row(status, claim_reference, payment_status, invoice_id = inv, invoice_id = public.shift_invoice_id(s1), quantity, unit_price, total) from public.ndis_claims where id = c1);
  raise notice 'X4 claims for s1: %', (select count(*) from public.ndis_claims where shift_id = s1);
end $$;
rollback;

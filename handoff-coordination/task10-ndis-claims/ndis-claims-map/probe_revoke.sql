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

  revoke insert, update, delete on public.ndis_claims from authenticated;
  raise notice 'REVOKED: authenticated now has %', (select string_agg(privilege_type, ',') from information_schema.role_table_grants
     where table_schema='public' and table_name='ndis_claims' and grantee='authenticated');

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);

  begin
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, status)
    values (v_t, v_a, v_item, 1, 10, 10, current_date - 1, 'draft');
    raise notice 'R1 direct INSERT: ACCEPTED';
  exception when others then raise notice 'R1 direct INSERT: % %', sqlstate, sqlerrm; end;

  -- R4 _issue_weekly_invoice (via issue_weekly_invoices, user JWT -> SECURITY DEFINER)
  begin
    j := public.issue_weekly_invoices(array[inv]);
    raise notice 'R4 issue_weekly_invoices: issued=% results=%', j->>'issued', left((j->'results')::text, 220);
  exception when others then raise notice 'R4 issue_weekly_invoices refused: % %', sqlstate, sqlerrm; end;
  select count(*) into n from public.ndis_claims where invoice_id = inv;
  raise notice 'R4b claims drafted on the issued invoice: %', n;
  select id into c1 from public.ndis_claims where shift_id = s1;
  select id into c2 from public.ndis_claims where shift_id = s2;
  select id into c3 from public.ndis_claims where shift_id = s3;

  begin
    update public.ndis_claims set status = 'paid' where id = c1;
    raise notice 'R2 direct UPDATE: ACCEPTED';
  exception when others then raise notice 'R2 direct UPDATE: % %', sqlstate, sqlerrm; end;
  begin
    delete from public.ndis_claims where id = c1;
    raise notice 'R3 direct DELETE: ACCEPTED';
  exception when others then raise notice 'R3 direct DELETE: % %', sqlstate, sqlerrm; end;

  -- R5 invoice_ndis_claims submit
  begin
    j := public.invoice_ndis_claims(array[c1], true);
    select status into v_s from public.ndis_claims where id = c1;
    raise notice 'R5 invoice_ndis_claims(submit): % -> claim status %', j::text, v_s;
  exception when others then raise notice 'R5 invoice_ndis_claims refused: % %', sqlstate, sqlerrm; end;

  -- R6 dispute -> reopen -> correct s2 line -> remove s3 line -> reissue
  begin
    perform public.dispute_weekly_invoice(inv, 'Participant queried the hours');
    perform public.reopen_weekly_invoice(inv, 'Correcting hours after query');
    perform public.correct_weekly_invoice_line((select id from public.invoice_line_items where shift_id = s2 and invoice_id = inv), 1, 60, 'Tuesday was 1 hour');
    perform public.remove_weekly_invoice_line((select id from public.invoice_line_items where shift_id = s3 and invoice_id = inv), 'Wednesday did not happen');
    j := public.reissue_weekly_invoice(inv, 'Hours corrected after query');
    raise notice 'R6 reissue_weekly_invoice: updated=% created=% removed=% errors=% not_changed=%',
      j->>'ndis_claims_updated', j->>'ndis_claims_created', j->>'ndis_claims_removed', j->>'ndis_claim_errors', j->'claims_not_changed';
  exception when others then raise notice 'R6 revision chain refused: % %', sqlstate, sqlerrm; end;
  select quantity into v_q from public.ndis_claims where id = c2;
  select count(*) into n from public.ndis_claims where id = c3;
  raise notice 'R6b c2 quantity now % (was 2); c3 rows remaining %', v_q, n;

  perform set_config('role', 'postgres', true); reset role;

  -- R7 cron path (no JWT): finalize_weekly_invoices as postgres is unaffected by authenticated grants (by construction)
  raise notice 'R7 service_role grants: %', (select string_agg(privilege_type, ',') from information_schema.role_table_grants
     where table_schema='public' and table_name='ndis_claims' and grantee='service_role');
end $$;
rollback;

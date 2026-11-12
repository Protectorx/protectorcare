-- Probe: what a tenant staff member (manager) can do to ndis_claims directly through
-- PostgREST-equivalent SQL (role authenticated + jwt claims). Everything rolled back.
\set ON_ERROR_STOP on
begin;
do $$
declare
  v_t uuid; v_c uuid; v_mgr uuid; v_emp uuid; v_item text; v_cap numeric;
  v_id uuid; v_id2 uuid; v_sub uuid; v_j jsonb; v_n int; v_b boolean; v_s text; v_num numeric;
  v_ep uuid; v_inv_other uuid;
  procedure_note text;
begin
  select item_number, price_national into v_item, v_cap
    from ndis.papl_catalogue
   where price_national > 0 and effective_from <= current_date
     and (effective_to is null or effective_to >= current_date)
   order by price_national desc limit 1;

  insert into public.tenants (name, slug, plan)
  values ('Probe Claims Co', 'pc-'||substr(md5(random()::text),1,8), 'starter') returning id into v_t;
  insert into public.tenant_registrations (tenant_id, program, status, verified_at)
  values (v_t, 'ndis', 'registered', now());

  v_mgr := gen_random_uuid(); v_emp := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  values (v_mgr,'pc-m-'||substr(md5(random()::text),1,8)||'@example.test',crypt('x',gen_salt('bf')),now(),'{}','{}','authenticated','authenticated'),
         (v_emp,'pc-e-'||substr(md5(random()::text),1,8)||'@example.test',crypt('x',gen_salt('bf')),now(),'{}','{}','authenticated','authenticated');
  insert into public.profiles (id,tenant_id,full_name) values (v_mgr,v_t,'PC Manager'),(v_emp,v_t,'PC Worker')
    on conflict (id) do update set tenant_id=excluded.tenant_id;
  insert into public.user_roles (user_id,role) values (v_mgr,'manager'),(v_emp,'employee') on conflict do nothing;
  insert into public.clients (tenant_id,name,segment,status) values (v_t,'PC Participant','ndis','active') returning id into v_c;
  insert into public.webhook_endpoints (tenant_id, url, events, is_active)
  values (v_t, 'https://example.test/pc-hook', '{claim.rejected}', true) returning id into v_ep;
  insert into public.invoices (tenant_id, invoice_number, status, subtotal, tax_amount, total, source_type)
  values (v_t, 'PC-OTHER-1', 'draft', 1, 0, 1, 'manual') returning id into v_inv_other;

  -- ===== act as the MANAGER =====
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);

  -- D1 baseline draft insert
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, supports_delivered_from, supports_delivered_to, status)
  values (v_t, v_c, v_item, 1, 10, 10, current_date - 2, current_date - 2, current_date - 2, 'draft') returning id into v_id;
  raise notice 'D1 manager direct INSERT draft: OK (%)', v_id;

  -- D2 insert already "paid" with fabricated submission evidence and payout
  begin
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, supports_delivered_from, supports_delivered_to,
                                    status, claim_reference, submitted_at, payment_status, payment_amount, reconciled_at)
    values (v_t, v_c, v_item, 1, 10, 10, current_date - 2, current_date - 2, current_date - 2,
            'paid', 'PC-FAKE-1', now(), 'paid', 999999, now()) returning id into v_id2;
    raise notice 'D2 manager INSERT status=paid payment_amount=999999 with fake reference: ACCEPTED';
  exception when others then raise notice 'D2 refused: % %', sqlstate, sqlerrm; end;

  -- D3 status free text (no CHECK)
  begin
    update public.ndis_claims set status = 'banana' where id = v_id;
    get diagnostics v_n = row_count;
    raise notice 'D3 UPDATE status=banana rows=%', v_n;
    update public.ndis_claims set status = 'draft' where id = v_id;
  exception when others then raise notice 'D3 refused: % %', sqlstate, sqlerrm; end;

  -- D4 draft -> paid with no submission at all
  update public.ndis_claims set status = 'paid', payment_status = 'paid', payment_amount = 10 where id = v_id;
  get diagnostics v_n = row_count;
  raise notice 'D4 UPDATE draft->paid (never submitted) rows=%', v_n;
  update public.ndis_claims set status = 'draft', payment_status = null, payment_amount = null where id = v_id;

  -- D5 total inflated without touching unit_price (gate trigger is UPDATE OF unit_price, support_item_number, supports_delivered_from)
  update public.ndis_claims set total = 999999, quantity = 1 where id = v_id;
  select total, price_cap_verified into v_num, v_b from public.ndis_claims where id = v_id;
  raise notice 'D5 UPDATE total=999999 (qty 1 x unit 10): total now %, price_cap_verified still %', v_num, v_b;
  update public.ndis_claims set total = 10 where id = v_id;

  -- D6 warn mode: over-cap insert is flagged unverified ...then staff flips the flag
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, supports_delivered_from, supports_delivered_to, status)
  values (v_t, v_c, v_item, 1, v_cap + 50, v_cap + 50, current_date - 2, current_date - 2, current_date - 2, 'draft') returning id into v_id2;
  select price_cap_verified into v_b from public.ndis_claims where id = v_id2;
  raise notice 'D6a warn-mode over-cap insert: price_cap_verified=%', v_b;
  update public.ndis_claims set price_cap_verified = true, evidence_note = null where id = v_id2;
  select price_cap_verified, evidence_note into v_b, v_s from public.ndis_claims where id = v_id2;
  raise notice 'D6b direct UPDATE price_cap_verified=true: now % (evidence_note=%)', v_b, coalesce(v_s,'NULL');
  select count(*) into v_n from public.unverified_price_claims(v_t) u;
  raise notice 'D6c unverified_price_claims(tenant) rows after flip = %', v_n;

  -- D7 claim window: insert refused, but an in-window claim can be back-dated by UPDATE
  begin
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, supports_delivered_from, supports_delivered_to, status)
    values (v_t, v_c, v_item, 1, 10, 10, current_date - 4000, current_date - 4000, current_date - 4000, 'draft');
    raise notice 'D7a out-of-window INSERT: ACCEPTED';
  exception when others then raise notice 'D7a out-of-window INSERT refused: % %', sqlstate, left(sqlerrm, 90); end;
  begin
    update public.ndis_claims set supports_delivered_from = current_date - 4000, supports_delivered_to = current_date - 4000, claim_date = current_date - 4000 where id = v_id;
    get diagnostics v_n = row_count;
    raise notice 'D7b UPDATE back-dating delivery 4000 days: rows=%', v_n;
  exception when others then raise notice 'D7b refused: % %', sqlstate, left(sqlerrm, 90); end;
  update public.ndis_claims set supports_delivered_from = current_date - 2, supports_delivered_to = current_date - 2, claim_date = current_date - 2 where id = v_id;

  -- D8 relink invoice_id / shift_id arbitrarily
  update public.ndis_claims set invoice_id = v_inv_other where id = v_id;
  get diagnostics v_n = row_count;
  raise notice 'D8 UPDATE invoice_id to an unrelated manual invoice: rows=%', v_n;
  update public.ndis_claims set invoice_id = null where id = v_id;

  -- D9 direct status -> rejected fires the external webhook
  update public.ndis_claims set status = 'rejected', reject_reason = 'probe', total = 12345 where id = v_id;
  perform set_config('role', 'postgres', true); reset role;
  select count(*) into v_n from public.webhook_deliveries where endpoint_id = v_ep and payload->>'claim_id' = v_id::text;
  raise notice 'D9 direct UPDATE status=rejected -> webhook_deliveries enqueued=% (payload total=%)', v_n,
    (select payload->>'total' from public.webhook_deliveries where endpoint_id = v_ep and payload->>'claim_id' = v_id::text limit 1);
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  update public.ndis_claims set status = 'draft', reject_reason = null, total = 10 where id = v_id;

  -- D10 retention: submit through the RPC, delete refused, then strip evidence and delete
  v_j := public.invoice_ndis_claims(array[v_id], true);
  select status, claim_reference, submitted_at is not null into v_s, procedure_note, v_b from public.ndis_claims where id = v_id;
  raise notice 'D10a after invoice_ndis_claims(submit): status=% claim_reference=% submitted_at_set=%', v_s, coalesce(procedure_note,'NULL'), v_b;
  begin
    delete from public.ndis_claims where id = v_id;
    raise notice 'D10b DELETE submitted claim: ACCEPTED';
  exception when others then raise notice 'D10b DELETE submitted claim refused: % %', sqlstate, left(sqlerrm, 80); end;
  update public.ndis_claims set status = 'draft', submitted_at = null, claim_reference = null, payment_status = null where id = v_id;
  get diagnostics v_n = row_count;
  raise notice 'D10c UPDATE submitted->draft and strip submitted_at: rows=%', v_n;
  begin
    delete from public.ndis_claims where id = v_id;
    get diagnostics v_n = row_count;
    raise notice 'D10d DELETE after stripping evidence: rows=%', v_n;
  exception when others then raise notice 'D10d refused: % %', sqlstate, left(sqlerrm, 80); end;

  perform set_config('role', 'postgres', true); reset role;

  -- ===== act as an EMPLOYEE (non-staff) =====
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_emp, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.ndis_claims where tenant_id = v_t;
  raise notice 'E1 employee SELECT sees % claim rows of the tenant (with totals/status)', v_n;
  update public.ndis_claims set status = 'paid' where tenant_id = v_t;
  get diagnostics v_n = row_count;
  raise notice 'E2 employee UPDATE rows=% (RLS restrictive staff_write_update)', v_n;
  begin
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, status)
    values (v_t, v_c, v_item, 1, 10, 10, current_date - 1, 'draft');
    raise notice 'E3 employee INSERT: ACCEPTED';
  exception when others then raise notice 'E3 employee INSERT refused: %', sqlstate; end;
  perform set_config('role', 'postgres', true); reset role;
end $$;
rollback;

\set ON_ERROR_STOP on
begin;
do $$
declare v_t uuid; v_c uuid; v_mgr uuid; v_id uuid; v_id2 uuid; v_j jsonb; v_j2 jsonb; v_inv uuid; n int;
begin
  insert into public.tenants (name, slug) values ('IT', 'it-'||substr(md5(random()::text),1,8)) returning id into v_t;
  insert into public.tenant_registrations (tenant_id, program, status, verified_at) values (v_t, 'ndis', 'registered', now());
  v_mgr := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  values (v_mgr,'it-'||substr(md5(random()::text),1,8)||'@example.test',crypt('x',gen_salt('bf')),now(),'{}','{}','authenticated','authenticated');
  insert into public.profiles (id,tenant_id,full_name) values (v_mgr,v_t,'IT Mgr') on conflict (id) do update set tenant_id=excluded.tenant_id;
  insert into public.user_roles (user_id,role) values (v_mgr,'manager') on conflict do nothing;
  insert into public.clients (tenant_id,name,segment,status) values (v_t,'IT P','ndis','active') returning id into v_c;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, supports_delivered_from, status)
  values (v_t, v_c, '01_011_0107_1_1', 1, 10, 10, current_date - 1, current_date - 1, 'draft') returning id into v_id;
  update public.ndis_claims set total = 5000 where id = v_id;          -- qty 1 x $10, total edited
  v_j := public.invoice_ndis_claims(array[v_id], false);
  v_inv := (v_j->'invoices'->0->>'invoice_id')::uuid;
  raise notice 'T1 invoice from claim with edited total: invoice.total=% line_items.subtotal=%',
    (select total from public.invoices where id = v_inv), (select sum(subtotal) from public.invoice_line_items where invoice_id = v_inv);
  update public.ndis_claims set invoice_id = null where id = v_id;     -- unlink
  begin
    v_j2 := public.invoice_ndis_claims(array[v_id], false);
    raise notice 'T2a re-invoice alone: ACCEPTED %', v_j2;
  exception when others then raise notice 'T2a re-invoice alone refused: % %', sqlstate, left(sqlerrm, 90); end;
  loop
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, supports_delivered_from, status)
    values (v_t, v_c, '01_011_0107_1_1', 1, 10, 10, current_date - 1, current_date - 1, 'draft') returning id into v_id2;
    exit when v_id2::text < v_id::text;
    delete from public.ndis_claims where id = v_id2;
  end loop;
  v_j2 := public.invoice_ndis_claims(array[v_id, v_id2], false);
  raise notice 'T2b same claim re-invoiced with a new batch-mate: new invoice total=% ; first invoice % still live=%',
    v_j2->'invoices'->0->'total', v_inv, (select deleted_at is null from public.invoices where id = v_inv);
  raise notice 'T2c live invoices whose line text names the claim support item for this tenant: %',
    (select count(distinct i.id) from public.invoices i where i.tenant_id = v_t and i.source_type = 'ndis_claim' and i.deleted_at is null);
  perform set_config('role', 'postgres', true); reset role;
end $$;
rollback;

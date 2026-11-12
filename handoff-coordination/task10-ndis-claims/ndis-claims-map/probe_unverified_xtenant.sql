\set ON_ERROR_STOP on
begin;
do $$
declare v_a uuid; v_b uuid; v_c uuid; v_u uuid; n int;
begin
  insert into public.tenants (name, slug) values ('XT-A', 'xta-'||substr(md5(random()::text),1,8)) returning id into v_a;
  insert into public.tenants (name, slug) values ('XT-B', 'xtb-'||substr(md5(random()::text),1,8)) returning id into v_b;
  insert into public.tenant_registrations (tenant_id, program, status, verified_at) values (v_a, 'ndis', 'registered', now());
  insert into public.clients (tenant_id,name,segment,status) values (v_a,'XT Participant','ndis','active') returning id into v_c;
  -- an item with no cap row => price_cap_verified = false
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, supports_delivered_from, status)
  values (v_a, v_c, '99_999_9999_9_9', 3, 77.77, 233.31, current_date - 1, current_date - 1, 'draft');
  v_u := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  values (v_u,'xtb-'||substr(md5(random()::text),1,8)||'@example.test',crypt('x',gen_salt('bf')),now(),'{}','{}','authenticated','authenticated');
  insert into public.profiles (id,tenant_id,full_name) values (v_u,v_b,'XT-B viewer') on conflict (id) do update set tenant_id=excluded.tenant_id;
  insert into public.user_roles (user_id,role) values (v_u,'viewer') on conflict do nothing;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_u, 'role', 'authenticated')::text, true);
  select count(*) into n from public.ndis_claims where tenant_id = v_a;
  raise notice 'U1 tenant-B viewer direct SELECT of tenant-A claims: % rows', n;
  select count(*) into n from public.unverified_price_claims(v_a);
  raise notice 'U2 tenant-B viewer unverified_price_claims(tenant A id): % rows -> %', n, (select row(u.support_item_number, u.unit_price, u.total) from public.unverified_price_claims(v_a) u limit 1);
  perform set_config('role', 'postgres', true); reset role;
end $$;
rollback;

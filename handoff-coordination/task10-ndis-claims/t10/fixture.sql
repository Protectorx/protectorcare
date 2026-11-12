-- Shared fixture: tenant T1 (ndis-registered) with a company_admin, a client, a shift, an invoice;
-- a second tenant T2 with its own client/invoice/shift; a priced catalogue item.
-- All created as the postgres superuser (RLS bypassed) BEFORE we drop to 'authenticated'.
\set ON_ERROR_STOP on
set client_min_messages = warning;

create temp table _ids(k text primary key, v uuid) on commit drop;
create temp table _item(item text, cap numeric) on commit drop;

do $$
declare
  t1 uuid; t2 uuid; a1 uuid; c1 uuid; c2 uuid; inv1 uuid; inv2 uuid; sh1 uuid; sh2 uuid;
  v_item text; v_cap numeric;
begin
  select item_number, price_national into v_item, v_cap
    from ndis.papl_catalogue
   where price_national > 0 and effective_from <= current_date
     and (effective_to is null or effective_to >= current_date)
   order by price_national desc limit 1;
  if v_item is null then raise exception 'no priced catalogue item'; end if;
  insert into _item values (v_item, v_cap);

  insert into public.tenants (name, slug, plan)
  values ('T10 Attacker Co','t10a-'||substr(md5(random()::text),1,8),'starter') returning id into t1;
  insert into public.tenants (name, slug, plan)
  values ('T10 Victim Co','t10v-'||substr(md5(random()::text),1,8),'starter') returning id into t2;

  insert into public.tenant_registrations (tenant_id, program, status, verified_at)
  values (t1,'ndis','registered',now()), (t2,'ndis','registered',now());

  a1 := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  values (a1,'t10a-'||substr(md5(random()::text),1,8)||'@example.test',crypt('x',gen_salt('bf')),now(),'{}','{}','authenticated','authenticated');
  insert into public.profiles (id,tenant_id,full_name) values (a1,t1,'T10 Admin')
    on conflict (id) do update set tenant_id=excluded.tenant_id;
  insert into public.user_roles (user_id,role) values (a1,'company_admin') on conflict do nothing;

  insert into public.clients (tenant_id,name,segment,status) values (t1,'T1 Participant','ndis','active') returning id into c1;
  insert into public.clients (tenant_id,name,segment,status) values (t2,'T2 Participant','ndis','active') returning id into c2;

  insert into public.invoices (tenant_id, invoice_number, status) values (t1,'INV-T1-'||substr(md5(random()::text),1,6),'draft') returning id into inv1;
  insert into public.invoices (tenant_id, invoice_number, status) values (t2,'INV-T2-'||substr(md5(random()::text),1,6),'draft') returning id into inv2;

  insert into public.client_shifts (tenant_id, client_id, shift_date, start_time, end_time, status)
  values (t1,c1,current_date-3,'09:00','12:00','completed') returning id into sh1;
  insert into public.client_shifts (tenant_id, client_id, shift_date, start_time, end_time, status)
  values (t2,c2,current_date-3,'09:00','12:00','completed') returning id into sh2;

  insert into _ids values
    ('t1',t1),('t2',t2),('a1',a1),('c1',c1),('c2',c2),('inv1',inv1),('inv2',inv2),('sh1',sh1),('sh2',sh2);
end $$;

-- helper to "log in" as the T1 company_admin over PostgREST-equivalent (role authenticated + jwt sub)
create or replace function pg_temp.become_admin() returns void language plpgsql as $$
declare a1 uuid;
begin
  select v into a1 from _ids where k='a1';
  perform set_config('request.jwt.claims', json_build_object('sub',a1,'role','authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', a1::text, true);
end $$;

-- let the 'authenticated' role read the fixture id tables during experiments
do $$
declare s text;
begin
  select nspname into s from pg_namespace where oid = pg_my_temp_schema();
  execute format('grant usage on schema %I to authenticated', s);
end $$;
grant select on _ids, _item to authenticated;

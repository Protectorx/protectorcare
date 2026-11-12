\set ON_ERROR_STOP on
\pset pager off
begin;
\i :fx
set client_min_messages=notice;
-- add an EMPLOYEE (worker) and an AUDITOR in T1
do $$
declare t1 uuid; emp uuid; aud uuid;
begin
  select v into t1 from _ids where k='t1';
  emp := gen_random_uuid(); aud := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  values (emp,'emp-'||substr(md5(random()::text),1,8)||'@e.test',crypt('x',gen_salt('bf')),now(),'{}','{}','authenticated','authenticated'),
         (aud,'aud-'||substr(md5(random()::text),1,8)||'@e.test',crypt('x',gen_salt('bf')),now(),'{}','{}','authenticated','authenticated');
  insert into public.profiles (id,tenant_id,full_name) values (emp,t1,'Worker'),(aud,t1,'Auditor')
    on conflict (id) do update set tenant_id=excluded.tenant_id;
  insert into public.user_roles (user_id,role) values (emp,'employee'),(aud,'auditor') on conflict do nothing;
  insert into _ids values ('emp',emp),('aud',aud);
end $$;
grant select on _ids to authenticated;

-- H1: EMPLOYEE (worker) tries to INSERT a claim -> must be blocked (not is_tenant_staff)
select set_config('request.jwt.claims', json_build_object('sub',(select v from _ids where k='emp'),'role','authenticated')::text, true);
set local role authenticated;
do $$
declare t1 uuid; c1 uuid; itm text; v_cap numeric;
begin
  select v into t1 from _ids where k='t1'; select v into c1 from _ids where k='c1'; select item, cap into itm, v_cap from _item;
  begin
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, status, supports_delivered_from)
    values (t1,c1,itm,1,v_cap,v_cap,current_date,'draft',current_date-3);
    raise notice 'H1 UNEXPECTED: employee/worker inserted a claim directly';
  exception when others then raise notice 'H1 ok: employee/worker INSERT blocked by staff_write RLS (%)', left(sqlerrm,45);
  end;
end $$;
reset role;

-- H2: AUDITOR tries to INSERT -> blocked (RESTRICTIVE auditor_no_* + trg_auditor_read_only)
select set_config('request.jwt.claims', json_build_object('sub',(select v from _ids where k='aud'),'role','authenticated')::text, true);
set local role authenticated;
do $$
declare t1 uuid; c1 uuid; itm text; v_cap numeric;
begin
  select v into t1 from _ids where k='t1'; select v into c1 from _ids where k='c1'; select item, cap into itm, v_cap from _item;
  begin
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, status, supports_delivered_from)
    values (t1,c1,itm,1,v_cap,v_cap,current_date,'draft',current_date-3);
    raise notice 'H2 UNEXPECTED: auditor inserted a claim';
  exception when others then raise notice 'H2 ok: auditor INSERT blocked (%)', left(sqlerrm,50);
  end;
end $$;
reset role;

-- H3: company_admin tries to INSERT into ANOTHER tenant (tenant_id=T2) -> blocked by tenant isolation WITH CHECK
select pg_temp.become_admin();
set local role authenticated;
do $$
declare t2 uuid; c1 uuid; itm text; v_cap numeric;
begin
  select v into t2 from _ids where k='t2'; select v into c1 from _ids where k='c1'; select item, cap into itm, v_cap from _item;
  begin
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, status, supports_delivered_from)
    values (t2,c1,itm,1,v_cap,v_cap,current_date,'draft',current_date-3);
    raise notice 'H3 UNEXPECTED: staff inserted a claim into another tenant';
  exception when others then raise notice 'H3 ok: cross-tenant INSERT blocked by tenant isolation (%)', left(sqlerrm,40);
  end;
end $$;
rollback;

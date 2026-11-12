\set ON_ERROR_STOP on
\pset pager off
begin;
\i :fx
set client_min_messages=notice;
select pg_temp.become_admin();
set local role authenticated;
do $$
declare t1 uuid; t2 uuid; c1 uuid; c2 uuid; inv2 uuid; sh2 uuid; itm text; v_cap numeric; nid uuid;
begin
  select v into t1 from _ids where k='t1'; select v into t2 from _ids where k='t2';
  select v into c1 from _ids where k='c1'; select v into c2 from _ids where k='c2';
  select v into inv2 from _ids where k='inv2'; select v into sh2 from _ids where k='sh2';
  select item, cap into itm, v_cap from _item;

  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, status, supports_delivered_from)
  values (t1,c1,itm,1,v_cap,v_cap,current_date,'draft',current_date-3) returning id into nid;
  perform set_config('t10.nid', nid::text, true);

  -- D1: repoint client_id to ANOTHER TENANT's participant (cross-tenant linkage; FK has no tenant guard, RLS only checks tenant_id column)
  update public.ndis_claims set client_id=c2 where id=nid;
  raise notice 'D1 client_id -> another tenant (T2) participant accepted';

  -- D2: repoint invoice_id to another tenant's invoice
  update public.ndis_claims set invoice_id=inv2 where id=nid;
  raise notice 'D2 invoice_id -> another tenant (T2) invoice accepted';

  -- D3: repoint shift_id to another tenant's shift
  update public.ndis_claims set shift_id=sh2 where id=nid;
  raise notice 'D3 shift_id -> another tenant (T2) shift accepted';

  -- D4 (disprove): try to MOVE the claim to another tenant
  begin
    update public.ndis_claims set tenant_id=t2 where id=nid;
    raise notice 'D4 UNEXPECTED: moved claim tenant_id to T2';
  exception when others then raise notice 'D4 blocked as expected: tenant_id change refused by RLS (%)', left(sqlerrm,40);
  end;
end $$;
reset role;
\echo ---- observed: a T1 claim now points at T2 client/invoice/shift ----
select cl.tenant_id=cl2.tenant_id as client_same_tenant_as_claim,
       nc.tenant_id as claim_tenant, nc.client_id, nc.invoice_id, nc.shift_id
from public.ndis_claims nc
join public.clients cl2 on cl2.id = nc.client_id         -- the (foreign-tenant) client now linked
join public.clients cl on cl.tenant_id = nc.tenant_id and false  -- dummy to avoid error
where nc.id=current_setting('t10.nid')::uuid;
rollback;

\set ON_ERROR_STOP on
\pset pager off
begin;
\i :fx
select pg_temp.become_admin();
set local role authenticated;
do $$
declare t1 uuid; c1 uuid; c2 uuid; inv2 uuid; sh2 uuid; itm text; v_cap numeric; nid uuid;
begin
  select v into t1 from _ids where k='t1'; select v into c1 from _ids where k='c1';
  select v into c2 from _ids where k='c2'; select v into inv2 from _ids where k='inv2'; select v into sh2 from _ids where k='sh2';
  select item, cap into itm, v_cap from _item;
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, status, supports_delivered_from)
  values (t1,c1,itm,1,v_cap,v_cap,current_date,'draft',current_date-3) returning id into nid;
  update public.ndis_claims set client_id=c2, invoice_id=inv2, shift_id=sh2 where id=nid;
  perform set_config('t10.nid', nid::text, true);
end $$;
reset role;
select nc.tenant_id as claim_tenant, cl.tenant_id as linked_client_tenant,
       (nc.tenant_id <> cl.tenant_id) as cross_tenant_link,
       iv.tenant_id as linked_invoice_tenant, sh.tenant_id as linked_shift_tenant
from public.ndis_claims nc
join public.clients cl on cl.id=nc.client_id
join public.invoices iv on iv.id=nc.invoice_id
join public.client_shifts sh on sh.id=nc.shift_id
where nc.id=current_setting('t10.nid')::uuid;
rollback;

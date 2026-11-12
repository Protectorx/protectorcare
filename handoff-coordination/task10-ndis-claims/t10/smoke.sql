\set ON_ERROR_STOP on
begin;
\i :fx
select pg_temp.become_admin();
set local role authenticated;
do $$
declare t1 uuid; c1 uuid; itm text; v_cap numeric; nid uuid;
begin
  select v into t1 from _ids where k='t1'; select v into c1 from _ids where k='c1';
  select item, cap into itm, v_cap from _item;
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, status, supports_delivered_from)
  values (t1,c1,itm,1,v_cap,v_cap,current_date,'draft',current_date-3) returning id into nid;
  raise notice 'inserted claim % as uid=%', nid, auth.uid();
end $$;
reset role;
select id, status, price_cap_verified, round(price_cap_at_claim,2) cap_at_claim, unit_price, total from public.ndis_claims order by created_at desc limit 1;
rollback;

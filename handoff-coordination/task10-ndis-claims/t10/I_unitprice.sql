\set ON_ERROR_STOP on
\pset pager off
begin;
\i :fx
do $$ declare t1 uuid; begin select v into t1 from _ids where k='t1';
  insert into public.claim_gate_config (tenant_id, price_cap_mode) values (t1,'enforce')
    on conflict (tenant_id) do update set price_cap_mode='enforce'; end $$;
set client_min_messages=notice;
select pg_temp.become_admin();
set local role authenticated;
do $$
declare t1 uuid; c1 uuid; itm text; v_cap numeric; nid uuid;
begin
  select v into t1 from _ids where k='t1'; select v into c1 from _ids where k='c1'; select item, cap into itm, v_cap from _item;
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, status, supports_delivered_from)
  values (t1,c1,itm,1,v_cap,v_cap,current_date,'draft',current_date-3) returning id into nid;
  -- enforce mode: raising UNIT_PRICE over cap on UPDATE -> gate DOES fire on this column -> blocked
  begin
    update public.ndis_claims set unit_price=v_cap+500 where id=nid;
    raise notice 'I UNEXPECTED: unit_price raised over cap on UPDATE under enforce';
  exception when others then raise notice 'I confirms: gate FIRES on unit_price UPDATE (enforce blocks it) (%)', left(sqlerrm,35);
  end;
  -- but the SAME economic effect via quantity/total is unguarded even under enforce
  update public.ndis_claims set quantity=10, total=(v_cap+500)*10 where id=nid;
  raise notice 'I contrast: same overbilling via quantity/total ACCEPTED under enforce (gate ignores these cols)';
end $$;
rollback;

\set ON_ERROR_STOP on
\pset pager off
begin;
\i :fx
-- put tenant T1 into the STRICTEST posture: price cap ENFORCE
do $$ declare t1 uuid; begin select v into t1 from _ids where k='t1';
  insert into public.claim_gate_config (tenant_id, price_cap_mode) values (t1,'enforce')
    on conflict (tenant_id) do update set price_cap_mode='enforce'; end $$;
set client_min_messages=notice;
select pg_temp.become_admin();
set local role authenticated;

do $$
declare t1 uuid; c1 uuid; itm text; v_cap numeric; nid uuid;
begin
  select v into t1 from _ids where k='t1'; select v into c1 from _ids where k='c1';
  select item, cap into itm, v_cap from _item;

  -- B0 (negative control): under ENFORCE, inserting OVER cap is refused
  begin
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, status, supports_delivered_from)
    values (t1,c1,itm,1,v_cap+1000,v_cap+1000,current_date,'draft',current_date-3);
    raise notice 'B0 UNEXPECTED: enforce let an over-cap INSERT through';
  exception when others then raise notice 'B0 ok: enforce blocks over-cap insert (%).', left(sqlerrm,40);
  end;

  -- insert a clean AT-cap single-unit claim (passes the gate)
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, status, supports_delivered_from)
  values (t1,c1,itm,1,v_cap,v_cap,current_date,'draft',current_date-3) returning id into nid;
  perform set_config('t10.nid', nid::text, true);
  raise notice 'B seed at-cap claim total=%', v_cap;

  -- B1: bump QUANTITY to 9999 (not in trigger UPDATE-OF list) -> gate silent
  update public.ndis_claims set quantity=9999 where id=nid;
  raise notice 'B1 quantity->9999 accepted (gate did not fire)';

  -- B2: set TOTAL directly to an arbitrary huge number -> gate silent, unit_price untouched & still "verified"
  update public.ndis_claims set total=1000000 where id=nid;
  raise notice 'B2 total->$1,000,000 accepted while unit_price stays at cap';

  -- B3: even set a NEGATIVE / absurd total and payment_amount
  update public.ndis_claims set total=-42, payment_amount=1000000, payment_status='paid', status='paid' where id=nid;
  raise notice 'B3 total->-42, payment_amount->$1,000,000, status->paid accepted';
end $$;

reset role;
\echo ---- observed: an ENFORCE-mode claim now carries unbounded total/payment, still cap-verified ----
select quantity, round(unit_price,2) unit_price, total, payment_amount, payment_status, status, price_cap_verified
from public.ndis_claims where id=current_setting('t10.nid')::uuid;
rollback;

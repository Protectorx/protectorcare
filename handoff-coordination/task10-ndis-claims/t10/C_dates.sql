\set ON_ERROR_STOP on
\pset pager off
begin;
\i :fx
set client_min_messages=notice;
select pg_temp.become_admin();
set local role authenticated;
do $$
declare t1 uuid; c1 uuid; itm text; v_cap numeric; nid uuid;
begin
  select v into t1 from _ids where k='t1'; select v into c1 from _ids where k='c1';
  select item, cap into itm, v_cap from _item;

  -- C0 negative control: INSERTing a service delivered > statutory window (730d) ago is refused
  begin
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, status, supports_delivered_from)
    values (t1,c1,itm,1,v_cap,v_cap,current_date,'draft',current_date-1000);
    raise notice 'C0 UNEXPECTED: out-of-window INSERT allowed';
  exception when others then raise notice 'C0 ok: out-of-window INSERT refused (%)', left(sqlerrm,45);
  end;

  -- seed an in-window claim
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, status, supports_delivered_from)
  values (t1,c1,itm,1,v_cap,v_cap,current_date,'draft',current_date-3) returning id into nid;
  perform set_config('t10.nid', nid::text, true);

  -- C1: move supports_delivered_from 5 YEARS back (gate fires on this column but window check is INSERT-only)
  update public.ndis_claims set supports_delivered_from = current_date - 1825 where id=nid;
  raise notice 'C1 supports_delivered_from -> 5 years ago accepted on UPDATE (statutory window bypassed)';

  -- C2: move claim_date and supports_delivered_to arbitrarily (claim_date not even watched by the gate)
  update public.ndis_claims set claim_date = current_date - 3000, supports_delivered_to = current_date - 1800 where id=nid;
  raise notice 'C2 claim_date -> ~8 years ago accepted';

  -- C3: repoint support_item_number to a fabricated item (warn default -> accepted, cap null)
  update public.ndis_claims set support_item_number='ZZ_FAKE_ITEM' where id=nid;
  raise notice 'C3 support_item_number -> fabricated item accepted';
end $$;
reset role;
\echo ---- observed: claim window / item completely rewritten after insert ----
select support_item_number, claim_date, supports_delivered_from, supports_delivered_to,
       (current_date - supports_delivered_from) as age_days, price_cap_verified
from public.ndis_claims where id=current_setting('t10.nid')::uuid;
rollback;

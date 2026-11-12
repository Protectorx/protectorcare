\set ON_ERROR_STOP on
\pset pager off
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
  update public.ndis_claims set status='paid', payment_status='paid', payment_amount=50000, submitted_at=now(), claim_reference='R1' where id=nid;
  perform set_config('t10.nid', nid::text, true);
end $$;
reset role;
\echo ---- audit rows for the lifecycle-forgery claim (draft->paid) ----
select count(*) as audit_rows_for_statusflip_claim
from public.audit_logs where entity_type='ndis_claims' and entity_id=current_setting('t10.nid')::uuid;
\echo ---- the only automatic audit row (warn over-cap at insert) carries user_id=? ----
select action, user_id, (user_id is null) as user_is_null
from public.audit_logs where entity_type='ndis_claims' and action like 'claim_%' order by created_at desc limit 3;
rollback;

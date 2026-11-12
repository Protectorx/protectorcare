\set ON_ERROR_STOP on
\pset pager off
begin;
\i :fx
select pg_temp.become_admin();
set local role authenticated;

-- E1: insert a clean draft, then drive status through the whole PRODA lifecycle BY HAND,
--     forging claim_reference / submitted_at / proda_response / payment, and flipping the
--     verification flag. No PRODA edge function is involved.
do $$
declare t1 uuid; c1 uuid; itm text; v_cap numeric; nid uuid;
begin
  select v into t1 from _ids where k='t1'; select v into c1 from _ids where k='c1';
  select item, cap into itm, v_cap from _item;
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, status, supports_delivered_from)
  values (t1,c1,itm,1,v_cap,v_cap,current_date,'draft',current_date-3) returning id into nid;
  perform set_config('t10.nid', nid::text, true);
  raise notice 'E1 inserted draft %', nid;

  update public.ndis_claims set status='submitted', submitted_at=now(),
         claim_reference='PRODA-FORGED-0001',
         proda_response='{"outcome":"ACCEPTED","forged":true}'::jsonb
   where id=nid;
  raise notice 'E1 -> submitted (forged reference+proda_response): ok';

  update public.ndis_claims set status='approved' where id=nid;
  raise notice 'E1 -> approved: ok';

  update public.ndis_claims set status='paid', payment_status='paid',
         payment_amount=99999.99, reconciled_at=now() where id=nid;
  raise notice 'E1 -> paid, payment_amount forced to 99999.99: ok';

  update public.ndis_claims set status='rejected', reject_code='X',
         reject_reason='forged', reject_cause='forged' where id=nid;
  raise notice 'E1 -> rejected (fires claim.rejected webhook enqueue): ok';

  update public.ndis_claims set status='cancelled', cancellation_reason='forged' where id=nid;
  raise notice 'E1 -> cancelled: ok';

  update public.ndis_claims set status='literally anything' where id=nid;
  raise notice 'E1 -> status set to free-text "literally anything": ok (no status CHECK)';
end $$;

reset role;
\echo ---- observed final row (status + forged fields) ----
select status, claim_reference, submitted_at is not null submitted, payment_status, payment_amount,
       proda_response, reconciled_at is not null reconciled
from public.ndis_claims where id = current_setting('t10.nid')::uuid;

\echo ---- E7: flip price_cap_verified true on an OVER-CAP claim without tripping the gate ----
select pg_temp.become_admin();
set local role authenticated;
do $$
declare t1 uuid; c1 uuid; itm text; v_cap numeric; nid uuid; vb boolean;
begin
  select v into t1 from _ids where k='t1'; select v into c1 from _ids where k='c1';
  select item, cap into itm, v_cap from _item;
  -- warn mode (default): insert well OVER cap -> stored verified=false
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, status, supports_delivered_from)
  values (t1,c1,itm,1,v_cap*5,v_cap*5,current_date,'draft',current_date-3) returning id into nid;
  select price_cap_verified into vb from public.ndis_claims where id=nid;
  raise notice 'E7 over-cap insert: price_cap_verified=% (expected false)', vb;
  update public.ndis_claims set price_cap_verified=true, price_cap_at_claim=v_cap*5,
         participant_approved='yes', authorised_by='forged-approver', evidence_note='clean'
   where id=nid;
  select price_cap_verified into vb from public.ndis_claims where id=nid;
  raise notice 'E7 after direct flip: price_cap_verified=% (now lies verified on 5x-over-cap)', vb;
  perform set_config('t10.nid2', nid::text, true);
end $$;
reset role;
select price_cap_verified, round(price_cap_at_claim,2) cap_at_claim, round(unit_price,2) unit_price, participant_approved, authorised_by, evidence_note
from public.ndis_claims where id=current_setting('t10.nid2')::uuid;

\echo ---- AUDIT TRAIL: how many audit_logs rows reference these two claims? ----
select count(*) as audit_rows_for_claims
from public.audit_logs
where entity_type='ndis_claims'
  and entity_id in (current_setting('t10.nid')::uuid, current_setting('t10.nid2')::uuid);
rollback;

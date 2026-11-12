-- appended before a suite's final rollback: did any claim write get swallowed by a writer's exception handler?
do $$
declare a int; b int; c int; d int;
begin
  select count(*) into a from public.shift_alerts where alert_type = 'claim_draft_failed' and created_at >= now();
  select count(*) into b from public.audit_logs where action = 'claim_ndis_draft_failed' and created_at >= now();
  select count(*) into c from public.ndis_claims where created_at >= now();
  select count(*) into d from public.ndis_claims where notes like 'Auto-drafted from authorised subcontractor claim%' and created_at >= now();
  raise notice 'SWALLOW-CHECK claim_draft_failed alerts=% claim_ndis_draft_failed audits=% claims_created_in_txn=% subcontractor_drafts=%', a, b, c, d;
end $$;

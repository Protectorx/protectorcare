-- Phase E2 — rejection CAUSE columns on ndis_claims.
--
-- The outcome import already stores the NDIA's raw reject_code/reject_reason.
-- These columns hold the classified cause (src/lib/claim-rejection-map.ts):
-- reject_cause is the cause key, reject_group_key collapses same-cause lines
-- into one ops-inbox card ("12 lines, stale price file" = ONE fix). The raw
-- code/reason are never overwritten — classification is derived, re-runnable.

alter table public.ndis_claims
  add column if not exists reject_cause text,
  add column if not exists reject_group_key text;

create index if not exists ndis_claims_reject_group_idx
  on public.ndis_claims (tenant_id, reject_group_key)
  where reject_group_key is not null;

do $$
begin
  if not exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'ndis_claims'
                    and column_name = 'reject_group_key') then
    raise exception 'reject_group_key is missing';
  end if;
end $$;

-- Drift backfill (surfaced by the db-regression gate): public.employees.provider_id exists in
-- PRODUCTION but is added by NO migration — it links a worker to the subcontractor provider that
-- employs them (ndis.providers). It is referenced (as a validated SQL-function body) from
-- 20260720040000_fairness_entity_wiring onward, and by bill_completed_shift / the subcontractor
-- claim path, so a fresh replay fails: "column e.provider_id does not exist" (SQLSTATE 42703).
--
-- Added here — before the first reference — as a plain nullable uuid, matching prod exactly (prod
-- has no FK on this column). Idempotent; a no-op against prod.

alter table public.employees
  add column if not exists provider_id uuid;

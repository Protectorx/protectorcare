-- ─────────────────────────────────────────────────────────────────────
-- BACKFILL: missing clients columns
--
-- Same pattern as care_plans and care_plan_goals: these columns appear
-- in types.ts and are referenced by later migrations + code, but no
-- migration ever adds them to public.clients. Lovable's preview DB had
-- them (added via the dashboard) but those ALTERs were never captured.
--
-- ndis_number is the immediate blocker (used by index in migration
-- 20260420145911). The rest are added in the same pass to avoid
-- another round-trip when the next migration trips on them.
--
-- All ADD COLUMN IF NOT EXISTS, so safe to re-run.
-- ─────────────────────────────────────────────────────────────────────

ALTER TABLE public.clients
  ADD COLUMN IF NOT EXISTS ndis_number                 text,
  ADD COLUMN IF NOT EXISTS date_of_birth               date,
  ADD COLUMN IF NOT EXISTS primary_disability          text,
  ADD COLUMN IF NOT EXISTS support_level               text,
  ADD COLUMN IF NOT EXISTS plan_manager_name           text,
  ADD COLUMN IF NOT EXISTS plan_manager_email          text,
  ADD COLUMN IF NOT EXISTS plan_manager_phone          text,
  ADD COLUMN IF NOT EXISTS support_coordinator_name    text,
  ADD COLUMN IF NOT EXISTS support_coordinator_email   text,
  ADD COLUMN IF NOT EXISTS support_coordinator_phone   text;

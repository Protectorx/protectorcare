-- ─────────────────────────────────────────────────────────────────────
-- super_batches idempotency
-- ─────────────────────────────────────────────────────────────────────
-- Same reasoning as the payments idempotency migration but for super
-- submissions: a retried API call must not double-submit the same
-- payroll's super contributions to the clearing house. Beam (and any
-- production super gateway) will gladly accept duplicates and bill the
-- employer twice.
--
-- Fix: optional idempotency_key + partial UNIQUE (tenant_id, key).
-- Callers (the submit-super-batch edge function) must supply a stable
-- key — usually `${payroll_run_id}:${provider}` so a UI retry collapses
-- to the same row.
-- ─────────────────────────────────────────────────────────────────────

ALTER TABLE public.super_batches
  ADD COLUMN IF NOT EXISTS idempotency_key text;

COMMENT ON COLUMN public.super_batches.idempotency_key IS
  'Caller-supplied idempotency token. submit-super-batch derives this from (payroll_run_id, provider) so UI retries return the existing batch row.';

CREATE UNIQUE INDEX IF NOT EXISTS uq_super_batches_tenant_idempotency
  ON public.super_batches (tenant_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

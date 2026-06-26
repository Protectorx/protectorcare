-- ─────────────────────────────────────────────────────────────────────
-- payments idempotency
-- ─────────────────────────────────────────────────────────────────────
-- Problem: payments has no unique key tying a row back to its source
-- event (Paddle webhook, Stripe charge, manual deposit). The
-- check_invoice_paid trigger flips invoices.status -> 'paid' based on
-- SUM(amount) of payment rows. If the same webhook delivery is retried
-- (which all major providers do on transient failures), we insert a
-- second payment row and either:
--   (a) silently double-credit the invoice and over-mark it paid, or
--   (b) under-credit a partial-payment plan because the customer pays
--       once but the row count makes it look like two.
--
-- Fix: add two optional columns, both backed by partial UNIQUE indexes,
-- so any code path with an external identifier OR an explicit
-- idempotency key gets dedup enforcement at the DB layer.
-- ─────────────────────────────────────────────────────────────────────

ALTER TABLE public.payments
  ADD COLUMN IF NOT EXISTS external_payment_id text,
  ADD COLUMN IF NOT EXISTS idempotency_key text;

COMMENT ON COLUMN public.payments.external_payment_id IS
  'Identifier from the upstream payment provider (Paddle txn_..., Stripe ch_..., etc). Webhook handlers MUST populate this so retries dedup.';

COMMENT ON COLUMN public.payments.idempotency_key IS
  'Caller-supplied idempotency token for manual/internal payment flows that do not have an external provider id.';

-- Partial unique indexes: only enforce uniqueness when the column is
-- non-null. That way legacy/manual rows (no external id) keep working,
-- and provider rows can never duplicate.
CREATE UNIQUE INDEX IF NOT EXISTS uq_payments_tenant_external
  ON public.payments (tenant_id, external_payment_id)
  WHERE external_payment_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_payments_tenant_idempotency
  ON public.payments (tenant_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

-- Backfill nothing: existing rows pre-date any provider, leave their
-- new columns NULL. Going forward, the webhook handler is responsible
-- for supplying external_payment_id; manual deposit flows in the
-- finance UI should pass idempotency_key = crypto.randomUUID() on the
-- form submit so a double-click doesn't double-post.

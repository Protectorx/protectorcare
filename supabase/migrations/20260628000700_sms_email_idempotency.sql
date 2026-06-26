-- ─────────────────────────────────────────────────────────────────────
-- SMS + transactional email idempotency
-- ─────────────────────────────────────────────────────────────────────
-- Today both send-sms and send-transactional-email accept retries with
-- no dedup. A double-click in the UI, a webhook retry, or an automated
-- workflow that re-fires after a transient error all result in a
-- second message to the same recipient — at the carrier's expense and
-- with the customer's annoyance.
--
-- Add an optional idempotency_key column + partial unique index on
-- (tenant_id, key). The edge functions derive a stable key from
-- (recipient + body-hash + day) when the caller doesn't supply one,
-- so accidental double-sends within the same UTC day collapse.
-- ─────────────────────────────────────────────────────────────────────

ALTER TABLE public.sms_logs
  ADD COLUMN IF NOT EXISTS idempotency_key text;

CREATE UNIQUE INDEX IF NOT EXISTS uq_sms_logs_tenant_idempotency
  ON public.sms_logs (tenant_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

-- Some installations call the table email_queue, others email_logs.
-- Defensive: add to whichever exists.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables
             WHERE table_schema='public' AND table_name='email_queue') THEN
    EXECUTE 'ALTER TABLE public.email_queue ADD COLUMN IF NOT EXISTS idempotency_key text';
    EXECUTE 'CREATE UNIQUE INDEX IF NOT EXISTS uq_email_queue_tenant_idempotency
             ON public.email_queue (tenant_id, idempotency_key)
             WHERE idempotency_key IS NOT NULL';
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.tables
             WHERE table_schema='public' AND table_name='email_logs') THEN
    EXECUTE 'ALTER TABLE public.email_logs ADD COLUMN IF NOT EXISTS idempotency_key text';
    EXECUTE 'CREATE UNIQUE INDEX IF NOT EXISTS uq_email_logs_tenant_idempotency
             ON public.email_logs (tenant_id, idempotency_key)
             WHERE idempotency_key IS NOT NULL';
  END IF;
END $$;

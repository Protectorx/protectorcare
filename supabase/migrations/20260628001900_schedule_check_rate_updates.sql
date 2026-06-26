-- ─────────────────────────────────────────────────────────────────────
-- Schedule check-rate-updates daily via pg_cron
-- ─────────────────────────────────────────────────────────────────────
-- Runs 19:00 UTC (05:00 AEST), past the typical maintenance window
-- but early enough that an admin sees overnight notifications first
-- thing in the morning.
--
-- Auth: the cron sends X-Cron-Secret read from vault. The function's
-- DLQ_CRON_SECRET env var must match (set in Supabase Dashboard →
-- Edge Functions → check-rate-updates → Secrets).
--
-- The cron_dispatch_secret vault entry is created by the
-- seed_default_rate_tables migration's companion (or in-line here).
-- ─────────────────────────────────────────────────────────────────────

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM vault.secrets WHERE name = 'cron_dispatch_secret') THEN
    PERFORM vault.create_secret(
      encode(gen_random_bytes(32), 'hex'),
      'cron_dispatch_secret',
      'Shared secret used by pg_cron to call edge functions. Operator must mirror this value as the DLQ_CRON_SECRET function secret in Supabase Edge Function settings.'
    );
  END IF;
END $$;

-- Unschedule any prior version before re-creating.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname='check_rate_updates_daily') THEN
    PERFORM cron.unschedule('check_rate_updates_daily');
  END IF;
END $$;

SELECT cron.schedule(
  'check_rate_updates_daily',
  '0 19 * * *',
  $cmd$
    SELECT net.http_post(
      url := 'https://vdvjthiuabourrnhmgjr.supabase.co/functions/v1/check-rate-updates',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'X-Cron-Secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name='cron_dispatch_secret' LIMIT 1)
      ),
      body := '{}'::jsonb,
      timeout_milliseconds := 30000
    );
  $cmd$
);

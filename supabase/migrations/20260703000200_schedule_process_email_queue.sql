-- P1-11: schedule the transactional-email queue drainer.
--
-- send-transactional-email enqueues rows via enqueue_email(); process-email-queue
-- drains them (read_email_batch -> provider send). No pg_cron job actually ran
-- the drainer — the only reference was a doc comment in 20260318065909_email_infra.
-- Result: mail queued and never sent. This migration wires the drainer to run
-- every 2 minutes.
--
-- process-email-queue has verify_jwt=true, so the cron authenticates with the
-- service role key from Supabase Vault (same mechanism as the childcare billing
-- trigger). OPERATOR PREREQUISITE: the vault secrets 'service_role_key' and
-- (optionally) 'supabase_url' must be set — the database cannot read its own
-- service key, so this cannot be auto-created here. Until they exist the POST
-- sends an empty bearer and process-email-queue (correctly) rejects it.

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'drain_email_queue') THEN
    PERFORM cron.unschedule('drain_email_queue');
  END IF;
END $$;

SELECT cron.schedule(
  'drain_email_queue',
  '*/2 * * * *',
  $cmd$
    SELECT net.http_post(
      url := COALESCE(
        (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'supabase_url' LIMIT 1),
        'https://vdvjthiuabourrnhmgjr.supabase.co'
      ) || '/functions/v1/process-email-queue',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'Authorization', 'Bearer ' || COALESCE(
          (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'service_role_key' LIMIT 1),
          ''
        )
      ),
      body := '{}'::jsonb,
      timeout_milliseconds := 60000
    );
  $cmd$
);

-- Schedule childcare-compliance-daily-checks and migrate auto-reorder-check
-- to the vault-based secrets pattern already used by dlq-processor-retry
-- and evaluate-system-health.

DO $$
DECLARE
  _existing_jobid bigint;
  _has_vault boolean;
BEGIN
  -- Confirm vault entries exist; warn (don't fail) if missing.
  SELECT EXISTS (
    SELECT 1 FROM vault.decrypted_secrets WHERE name = 'supabase_url'
  ) AND EXISTS (
    SELECT 1 FROM vault.decrypted_secrets WHERE name = 'service_role_key'
  ) INTO _has_vault;

  IF NOT _has_vault THEN
    RAISE WARNING 'vault entries supabase_url and/or service_role_key are missing; childcare-compliance-daily-checks cron is registered but will not fire until they are set.';
  END IF;

  -- 1. childcare-compliance-daily-checks @ 19:00 UTC daily (~06:00 AEST)
  SELECT jobid INTO _existing_jobid FROM cron.job
   WHERE jobname = 'childcare-compliance-daily-checks';
  IF _existing_jobid IS NOT NULL THEN
    PERFORM cron.unschedule(_existing_jobid);
  END IF;

  PERFORM cron.schedule(
    'childcare-compliance-daily-checks',
    '0 19 * * *',
    $job$
    SELECT net.http_post(
      url := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'supabase_url' LIMIT 1) || '/functions/v1/childcare-compliance-daily-checks',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'service_role_key' LIMIT 1)
      ),
      body := jsonb_build_object('time', now(), 'source', 'cron')
    ) AS request_id;
    $job$
  );

  -- 2. Migrate auto-reorder-check off the hardcoded JWT.
  --    Old schedule captured below (was '0 * * * *' = hourly) and preserved.
  SELECT jobid INTO _existing_jobid FROM cron.job
   WHERE jobname = 'auto-reorder-check';
  IF _existing_jobid IS NOT NULL THEN
    PERFORM cron.unschedule(_existing_jobid);

    PERFORM cron.schedule(
      'auto-reorder-check',
      '0 * * * *',
      $job$
      SELECT net.http_post(
        url := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'supabase_url' LIMIT 1) || '/functions/v1/auto-reorder',
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'service_role_key' LIMIT 1)
        ),
        body := jsonb_build_object('source', 'cron')
      ) AS request_id;
      $job$
    );
  ELSE
    RAISE NOTICE 'auto-reorder-check cron not found, nothing to migrate.';
  END IF;
END;
$$;
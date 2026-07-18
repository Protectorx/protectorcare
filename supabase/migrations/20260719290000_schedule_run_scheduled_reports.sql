-- Daily cron to deliver due scheduled reports (08:00 UTC). Vault-secret pattern.
SELECT cron.schedule(
  'run-scheduled-reports',
  '0 8 * * *',
  $$
    SELECT net.http_post(
      url := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'supabase_url' LIMIT 1) || '/functions/v1/run-scheduled-reports',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'service_role_key' LIMIT 1)
      ),
      body := jsonb_build_object('time', now(), 'source', 'cron')
    ) AS request_id;
  $$
);

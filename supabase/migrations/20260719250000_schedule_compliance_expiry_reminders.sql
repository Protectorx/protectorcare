-- Daily cron for the NDIS Worker Compliance Hub 90/60/30 expiry reminders.
-- Mirrors the childcare-compliance-daily-checks pattern (vault-secret URL + service-role bearer).
SELECT cron.schedule(
  'compliance-expiry-reminders',
  '0 20 * * *',
  $$
    SELECT net.http_post(
      url := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'supabase_url' LIMIT 1) || '/functions/v1/compliance-expiry-reminders',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'service_role_key' LIMIT 1)
      ),
      body := jsonb_build_object('time', now(), 'source', 'cron')
    ) AS request_id;
  $$
);

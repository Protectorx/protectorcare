-- Audit fix #9: the regulatory rate-watch has 401'd every day since June, and the PRODA
-- key-refresh cron never existed.
--
-- check_rate_updates_daily sent only X-Cron-Secret (the vault's cron_dispatch_secret), but the
-- function validates that header against its own DLQ_CRON_SECRET env var — which does not match.
-- Every daily run since 2026-06-28 got the function's own 401 (verified live: request 34440
-- returned {"error":"unauthorized"}). NDIS / Fair Work / CCS rate-change detection therefore
-- NEVER ran. The function also accepts `Authorization: Bearer <service_role_key>` — the pattern
-- the working crons (drain_email_queue, dlq-processor) already use and which needs no env-var
-- coordination — so the schedule now sends both headers.
--
-- proda-refresh-key had cron DDL only inside a COMMENT string with <PROJECT_URL> placeholders
-- (20260427125125), so PRODA B2B device keys would silently expire and claim submission with
-- them. Scheduled daily in cron mode ({"all_tenants": true} + service role); with no active
-- credentials it no-ops, so this is safe before PRODA is configured.

do $$
declare v_job int;
begin
  select jobid into v_job from cron.job where jobname = 'check_rate_updates_daily';
  if v_job is not null then
    perform cron.unschedule(v_job);
  end if;

  perform cron.schedule('check_rate_updates_daily', '0 19 * * *', $cron$
    SELECT net.http_post(
      url := COALESCE(
        (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'supabase_url' LIMIT 1),
        'https://vdvjthiuabourrnhmgjr.supabase.co'
      ) || '/functions/v1/check-rate-updates',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'Authorization', 'Bearer ' || COALESCE(
          (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'service_role_key' LIMIT 1), ''),
        'X-Cron-Secret', COALESCE(
          (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'cron_dispatch_secret' LIMIT 1), '')
      ),
      body := '{}'::jsonb,
      timeout_milliseconds := 30000
    );
  $cron$);

  if not exists (select 1 from cron.job where jobname = 'proda-refresh-keys') then
    perform cron.schedule('proda-refresh-keys', '30 18 * * *', $cron$
      SELECT net.http_post(
        url := COALESCE(
          (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'supabase_url' LIMIT 1),
          'https://vdvjthiuabourrnhmgjr.supabase.co'
        ) || '/functions/v1/proda-refresh-key',
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'Authorization', 'Bearer ' || COALESCE(
            (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'service_role_key' LIMIT 1), '')
        ),
        body := '{"all_tenants": true}'::jsonb,
        timeout_milliseconds := 30000
      );
    $cron$);
  end if;
end $$;

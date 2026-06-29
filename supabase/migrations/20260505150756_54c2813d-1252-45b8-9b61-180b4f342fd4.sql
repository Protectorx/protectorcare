-- supabase_url is a PER-ENVIRONMENT secret: it must hold the running project's
-- OWN URL (https://<this-project-ref>.supabase.co), which cron jobs use to build
-- net.http_post targets. It must NOT be hardcoded in a migration — doing so
-- propagates one environment's URL to every other (e.g. staging calling prod),
-- and previously pinned it to a now-retired project ref, silently breaking the
-- childcare-compliance-daily-checks cron and the agent-trigger dispatch.
--
-- This migration now only ensures the secret ROW exists (so reads never return
-- NULL) with an obvious placeholder, and never overwrites an existing value.
-- After provisioning an environment, set the real URL out-of-band:
--   SELECT vault.update_secret(
--     (SELECT id FROM vault.secrets WHERE name = 'supabase_url'),
--     'https://<this-project-ref>.supabase.co',
--     'supabase_url',
--     'Project URL used by cron jobs to construct HTTP requests via net.http_post');
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM vault.secrets WHERE name = 'supabase_url') THEN
    PERFORM vault.create_secret(
      'https://REPLACE_WITH_THIS_PROJECT_REF.supabase.co',
      'supabase_url',
      'PLACEHOLDER — set to this environment''s own project URL (see migration note)'
    );
  END IF;
END $$;

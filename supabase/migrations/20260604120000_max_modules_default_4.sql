-- Align the tenants.max_modules column default with the Free tier limit (4).
--
-- The column was originally created with DEFAULT 3 (migration 20260312122052),
-- but the single source of truth for tier limits is now Free = 4 modules
-- (see src/lib/module-tiers.ts and supabase/functions/atomic-onboard). This
-- makes the database default consistent with the application and onboarding.
--
-- NOTE: changing a column default does NOT modify existing rows. We deliberately
-- do not backfill — tenants already provisioned keep whatever max_modules they
-- were given (atomic-onboard sets this explicitly per plan), so no existing
-- tenant is reclassified by this migration.

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'tenants'
      AND column_name = 'max_modules'
  ) THEN
    ALTER TABLE public.tenants ALTER COLUMN max_modules SET DEFAULT 4;
  END IF;
END$$;

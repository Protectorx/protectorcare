-- ─────────────────────────────────────────────────────────────────────
-- Lock down tenant INSERT to "first-tenant only" semantics
-- ─────────────────────────────────────────────────────────────────────
-- Inspection of the live DB revealed the original loose policy
--   "Authenticated users can create a tenant" WITH CHECK (true)
-- was already replaced by a safer one:
--   "Users without tenant can create one"
--     WITH CHECK (get_user_tenant_id(auth.uid()) IS NULL)
-- which only allows insert when the caller doesn't yet have a tenant.
-- atomic-onboard also enforces this server-side, so the policy is
-- defense-in-depth.
--
-- This migration:
--   1. Drops the original loose policy if it still exists (idempotent).
--   2. Drops any other permissive `WITH CHECK (true)` INSERT policy
--      that may have crept onto public.tenants.
--   3. Re-creates the safe single-tenant-per-user policy if missing.
--   4. Asserts exactly one INSERT policy remains and it is NOT loose.
-- ─────────────────────────────────────────────────────────────────────

DROP POLICY IF EXISTS "Authenticated users can create a tenant" ON public.tenants;

DO $$
DECLARE
  rec record;
BEGIN
  FOR rec IN
    SELECT policyname
    FROM pg_policies
    WHERE schemaname='public' AND tablename='tenants' AND cmd='INSERT'
      AND with_check IS NULL
  LOOP
    EXECUTE format('DROP POLICY %I ON public.tenants', rec.policyname);
    RAISE NOTICE 'Dropped permissive INSERT policy on tenants: %', rec.policyname;
  END LOOP;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname='public' AND tablename='tenants'
      AND policyname='Users without tenant can create one'
  ) THEN
    EXECUTE $POL$
      CREATE POLICY "Users without tenant can create one"
        ON public.tenants
        FOR INSERT
        TO authenticated
        WITH CHECK (get_user_tenant_id(auth.uid()) IS NULL)
    $POL$;
  END IF;
END $$;

DO $$
DECLARE
  insert_policies int;
  loose_policies  int;
BEGIN
  SELECT COUNT(*) INTO insert_policies
  FROM pg_policies
  WHERE schemaname='public' AND tablename='tenants' AND cmd='INSERT';
  SELECT COUNT(*) INTO loose_policies
  FROM pg_policies
  WHERE schemaname='public' AND tablename='tenants' AND cmd='INSERT'
    AND with_check IS NULL;
  IF insert_policies <> 1 THEN
    RAISE EXCEPTION 'Expected exactly 1 INSERT policy on public.tenants, found %', insert_policies;
  END IF;
  IF loose_policies > 0 THEN
    RAISE EXCEPTION 'Found % WITH CHECK (true) INSERT policy on public.tenants', loose_policies;
  END IF;
END $$;

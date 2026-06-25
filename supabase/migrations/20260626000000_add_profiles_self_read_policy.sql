-- ─────────────────────────────────────────────────────────────────────
-- BACKFILL POLICY: allow a user to read their OWN profile row.
--
-- Bug fixed: post-signup onboarding never triggered. The only SELECT
-- policy on public.profiles was tenant-scoped (USING tenant_id =
-- get_user_tenant_id(auth.uid())). For a tenant-less user this is
-- NULL = NULL => false, so they could not read their own profile (406),
-- AuthContext left profile = null, ProtectedRoute skipped the onboarding
-- gate, OnboardingWizard never mounted, atomic-onboard never ran.
--
-- Fix: add a second PERMISSIVE SELECT policy keyed on id = auth.uid().
-- Permissive policies are OR'd, so this ADDS a self-read path without
-- weakening tenant-scoped visibility.
-- ─────────────────────────────────────────────────────────────────────

DROP POLICY IF EXISTS "Users can view their own profile" ON public.profiles;

CREATE POLICY "Users can view their own profile"
  ON public.profiles
  FOR SELECT
  TO authenticated
  USING (id = auth.uid());

-- ─────────────────────────────────────────────────────────────────────
-- Revoke EXECUTE on the highest-risk SECURITY DEFINER functions
-- ─────────────────────────────────────────────────────────────────────
-- The Supabase security advisor flagged 43 SECURITY DEFINER functions
-- in public callable from `anon`. Most are by design (worker-mobile
-- JWT-less flow, family-portal token-only access), and their bodies
-- self-validate the token. But a handful had no caller check at all
-- and would happily decrypt a tenant's CCSS/PRODA signing key for any
-- anonymous caller who could guess a UUID:
--
--     ccss_get_decrypted_private_key(_credential_id uuid)  -> PEM
--     proda_get_decrypted_private_key(_credential_id uuid) -> PEM
--     ccss_set_private_key(...)                            (overwrite)
--     proda_set_private_key(...)                           (overwrite)
--
-- These must ONLY be callable by the service-role key from inside an
-- edge function. Revoking EXECUTE from anon AND authenticated does
-- that — postgres role inheritance keeps service_role's access.
--
-- The same surgery is applied to admin/auditor RPCs that have no
-- business being anonymous: create_shift_with_override (admin
-- override flow), list_*_for_auditor (auditor portal — requires a
-- signed-in auditor session), and worker_mobile_lookup_by_email
-- (email -> employee enumeration; must go through the rate-limited
-- worker-mobile-setup edge function).
--
-- Other worker_mobile_* and family_portal_* functions stay
-- anon-callable; their bodies validate the session/access token
-- before returning data.
-- ─────────────────────────────────────────────────────────────────────

REVOKE EXECUTE ON FUNCTION public.ccss_get_decrypted_private_key(uuid) FROM anon, authenticated, PUBLIC;
REVOKE EXECUTE ON FUNCTION public.proda_get_decrypted_private_key(uuid) FROM anon, authenticated, PUBLIC;
REVOKE EXECUTE ON FUNCTION public.ccss_set_private_key(uuid, text, jsonb, text) FROM anon, authenticated, PUBLIC;
REVOKE EXECUTE ON FUNCTION public.proda_set_private_key(uuid, text, jsonb, text) FROM anon, authenticated, PUBLIC;

REVOKE EXECUTE ON FUNCTION public.create_shift_with_override(jsonb, text, jsonb) FROM anon, PUBLIC;
REVOKE EXECUTE ON FUNCTION public.list_employee_qualifications_for_auditor(uuid) FROM anon, PUBLIC;
REVOKE EXECUTE ON FUNCTION public.list_tenant_employees_for_auditor(uuid) FROM anon, PUBLIC;

REVOKE EXECUTE ON FUNCTION public.worker_mobile_lookup_by_email(text) FROM anon, PUBLIC;

DO $$
DECLARE
  leaks int;
BEGIN
  SELECT COUNT(*) INTO leaks
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  CROSS JOIN (SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated')) r
  WHERE n.nspname = 'public'
    AND p.proname IN (
      'ccss_get_decrypted_private_key',
      'ccss_set_private_key',
      'proda_get_decrypted_private_key',
      'proda_set_private_key'
    )
    AND has_function_privilege(r.rolname, p.oid, 'EXECUTE');
  IF leaks > 0 THEN
    RAISE EXCEPTION 'private-key functions still EXECUTE-able by anon/authenticated: %', leaks;
  END IF;
END $$;

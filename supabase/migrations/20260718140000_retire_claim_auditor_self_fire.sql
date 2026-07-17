-- Retire the claim_auditor_access self-fire (spec §2 precondition; Ozzie decision).
--
-- Forensic finding: claim_auditor_access is BOUNDED (only grants if an admin-created
-- auditor_assignments row exists for auth.uid()), so it is not an escalation path.
-- We retire it anyway for audit optics: a role-granting SECURITY DEFINER RPC that
-- fired on EVERY login (AuthContext) for EVERY user is an auditor talking-point.
--
-- What changes:
--   * Provisioning (profile tenant + 'auditor' role) moves INTO auditor_begin_session(),
--     which the auditor portal calls deliberately on entry — same bounded gate, no
--     every-login auto-fire. It also now auto-REVOKES the role once the 48h window ends.
--   * claim_auditor_access EXECUTE is revoked from all client roles (kept defined for
--     one release for safety; drop in a later cleanup once no caller remains).
--   * AuthContext stops calling claim_auditor_access and derives read-only mode from a
--     safe, RLS-scoped self-read of auditor_assignments (see the paired code change).
--
-- NOTE: this is surface reduction, not elimination of the bounded self-provision —
-- legitimate auditor onboarding requires the auditor themselves to trigger it on
-- portal entry. The residual is the same bounded gate, now at one deliberate call site.

BEGIN;

CREATE OR REPLACE FUNCTION public.auditor_begin_session()
 RETURNS TABLE(assignment_id uuid, first_signed_in_at timestamp with time zone, effective_expires_at timestamp with time zone, expired boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  a public.auditor_assignments%ROWTYPE;
  eff timestamptz;
BEGIN
  SELECT * INTO a FROM public.auditor_assignments
    WHERE auditor_user_id = auth.uid() AND status = 'active'
    ORDER BY assigned_at DESC NULLS LAST
    LIMIT 1;

  IF a.id IS NULL THEN
    RETURN; -- no active assignment → provision nothing
  END IF;

  -- Stamp first sign-in exactly once.
  IF a.first_signed_in_at IS NULL THEN
    UPDATE public.auditor_assignments
      SET first_signed_in_at = now()
      WHERE id = a.id
      RETURNING public.auditor_assignments.first_signed_in_at INTO a.first_signed_in_at;
  END IF;

  eff := a.first_signed_in_at + interval '48 hours';
  IF a.expires_at IS NOT NULL AND a.expires_at < eff THEN
    eff := a.expires_at;
  END IF;

  IF now() > eff THEN
    -- Past the window: expire the assignment AND revoke the auditor role so any
    -- lingering read access stops (definer bypasses the auditor_no_delete guard).
    UPDATE public.auditor_assignments SET status = 'expired' WHERE id = a.id AND status = 'active';
    DELETE FROM public.user_roles WHERE user_id = auth.uid() AND role = 'auditor';
  ELSE
    -- Within window: provision read access (moved here from the retired
    -- claim_auditor_access self-fire). Bounded by the assignment lookup above.
    INSERT INTO public.profiles (id, tenant_id, created_at, updated_at)
    VALUES (auth.uid(), a.tenant_id, now(), now())
    ON CONFLICT (id) DO UPDATE SET tenant_id = EXCLUDED.tenant_id, updated_at = now();

    INSERT INTO public.user_roles (user_id, role)
    VALUES (auth.uid(), 'auditor')
    ON CONFLICT (user_id, role) DO NOTHING;
  END IF;

  RETURN QUERY SELECT a.id, a.first_signed_in_at, eff, (now() > eff);
END;
$function$;

-- Retire the standalone self-fire RPC. Neutered (no client EXECUTE); superseded by
-- auditor_begin_session above. Safe to DROP in a later migration once confirmed unused.
REVOKE EXECUTE ON FUNCTION public.claim_auditor_access() FROM PUBLIC, anon, authenticated;

COMMIT;

-- Post-apply verification:
--   -- claim_auditor_access no longer executable by client roles:
--   select has_function_privilege('authenticated', 'public.claim_auditor_access()', 'EXECUTE'); -- expect false
--   -- auditor_begin_session still authenticated-executable (portal entry point):
--   select has_function_privilege('authenticated', 'public.auditor_begin_session()', 'EXECUTE'); -- expect true

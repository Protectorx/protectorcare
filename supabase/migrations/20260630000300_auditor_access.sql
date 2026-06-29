-- Auditor read-only access (data layer).
--
-- An auditor is a user with an active auditor_assignment to a tenant. To let them
-- READ everything in that tenant (via the existing tenant-scoped SELECT policies),
-- claim_auditor_access sets their profile tenant and grants the 'auditor' role.
--
-- NOTE: giving an auditor a profile tenant also satisfies tenant-scoped WRITE
-- policies, so write prevention is enforced in the app (global read-only mode +
-- the migrateMutation chokepoint). DB-level write blocking for auditors (e.g.
-- RESTRICTIVE policies) is a recommended follow-up hardening for untrusted
-- external auditors.

CREATE OR REPLACE FUNCTION public.claim_auditor_access()
  RETURNS uuid
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO 'public'
AS $function$
DECLARE
  _uid uuid := auth.uid();
  _tid uuid;
BEGIN
  IF _uid IS NULL THEN RETURN NULL; END IF;

  SELECT tenant_id INTO _tid
  FROM public.auditor_assignments
  WHERE auditor_user_id = _uid
    AND COALESCE(status, 'active') = 'active'
    AND (expires_at IS NULL OR expires_at > now())
  ORDER BY assigned_at DESC NULLS LAST
  LIMIT 1;

  IF _tid IS NULL THEN RETURN NULL; END IF;

  INSERT INTO public.profiles (id, tenant_id, created_at, updated_at)
  VALUES (_uid, _tid, now(), now())
  ON CONFLICT (id) DO UPDATE SET tenant_id = EXCLUDED.tenant_id, updated_at = now();

  INSERT INTO public.user_roles (user_id, role)
  VALUES (_uid, 'auditor')
  ON CONFLICT (user_id, role) DO NOTHING;

  RETURN _tid;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.claim_auditor_access() FROM anon, public;
GRANT  EXECUTE ON FUNCTION public.claim_auditor_access() TO authenticated;

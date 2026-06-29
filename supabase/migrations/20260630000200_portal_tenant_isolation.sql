-- Portal tenant isolation (security fix).
--
-- Giving family/client portal users a profiles.tenant_id made them satisfy broad
-- tenant-scoped RLS (e.g. clients_select: `tenant_id = get_user_tenant_id(...)`)
-- which would let a portal user read ALL data in the tenant. Portal users must
-- NOT have a profile tenant. Their tenant (for submitting requests) is resolved
-- from their linked family/client record via a dedicated function instead. They
-- read their own data via the edge functions (service role) or the user_id-scoped
-- self-read policies — neither of which needs a profile tenant.

-- Tenant resolver for portal (family/client) users, independent of profiles.
CREATE OR REPLACE FUNCTION public.portal_user_tenant(_uid uuid)
  RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
  SELECT tenant_id FROM (
    SELECT tenant_id, 1 AS p FROM public.family_portal_users
      WHERE user_id = _uid AND COALESCE(is_active, true) = true AND revoked_at IS NULL
    UNION ALL
    SELECT tenant_id, 2 AS p FROM public.clients
      WHERE user_id = _uid AND deleted_at IS NULL
  ) t ORDER BY p LIMIT 1;
$function$;
REVOKE EXECUTE ON FUNCTION public.portal_user_tenant(uuid) FROM anon, public;
GRANT  EXECUTE ON FUNCTION public.portal_user_tenant(uuid) TO authenticated;

-- portal_requests INSERT now scopes by the portal resolver (portal users have no
-- profile tenant, so get_user_tenant_id would be NULL and block them).
DROP POLICY IF EXISTS "Requesters create own portal requests" ON public.portal_requests;
CREATE POLICY "Requesters create own portal requests" ON public.portal_requests
  FOR INSERT TO authenticated
  WITH CHECK (requested_by = auth.uid() AND tenant_id = public.portal_user_tenant(auth.uid()));

-- Claim functions: link account + grant role ONLY. Do NOT set profiles.tenant_id.
CREATE OR REPLACE FUNCTION public.claim_family_access()
  RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE _uid uuid := auth.uid(); _email text; _row public.family_portal_users%ROWTYPE;
BEGIN
  IF _uid IS NULL THEN RETURN NULL; END IF;
  SELECT email INTO _email FROM auth.users WHERE id = _uid;
  IF _email IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO _row FROM public.family_portal_users
  WHERE lower(email) = lower(_email) AND COALESCE(is_active, true) = true
    AND revoked_at IS NULL AND (user_id IS NULL OR user_id = _uid)
  ORDER BY created_at DESC NULLS LAST LIMIT 1;
  IF _row.id IS NULL THEN RETURN NULL; END IF;
  UPDATE public.family_portal_users
  SET user_id = _uid, verified_at = COALESCE(verified_at, now()), last_login = now()
  WHERE id = _row.id;
  INSERT INTO public.user_roles (user_id, role) VALUES (_uid, 'family')
  ON CONFLICT (user_id, role) DO NOTHING;
  RETURN _row.client_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.claim_client_access()
  RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE _uid uuid := auth.uid(); _email text; _row public.clients%ROWTYPE;
BEGIN
  IF _uid IS NULL THEN RETURN NULL; END IF;
  SELECT email INTO _email FROM auth.users WHERE id = _uid;
  IF _email IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO _row FROM public.clients
  WHERE lower(email) = lower(_email) AND deleted_at IS NULL AND (user_id IS NULL OR user_id = _uid)
  ORDER BY (user_id = _uid) DESC NULLS LAST LIMIT 1;
  IF _row.id IS NULL THEN RETURN NULL; END IF;
  UPDATE public.clients SET user_id = _uid WHERE id = _row.id;
  INSERT INTO public.user_roles (user_id, role) VALUES (_uid, 'client')
  ON CONFLICT (user_id, role) DO NOTHING;
  RETURN _row.id;
END;
$function$;

-- Family portal login (chunk 1: data layer).
--
-- Links a family_portal_users row (previously token-only) to an auth account so
-- families can use the unified /login. A logged-in user "claims" their
-- pre-provisioned access by matching email: we link user_id, set up a profile
-- (scoped to the client's tenant) and grant the 'family' role.

ALTER TABLE public.family_portal_users
  ADD COLUMN IF NOT EXISTS user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_family_portal_users_user_id ON public.family_portal_users(user_id);

CREATE OR REPLACE FUNCTION public.claim_family_access()
  RETURNS uuid
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO 'public'
AS $function$
DECLARE
  _uid   uuid := auth.uid();
  _email text;
  _row   public.family_portal_users%ROWTYPE;
BEGIN
  IF _uid IS NULL THEN RETURN NULL; END IF;

  SELECT email INTO _email FROM auth.users WHERE id = _uid;
  IF _email IS NULL THEN RETURN NULL; END IF;

  -- Most recent active, unrevoked invite for this email not linked to someone else.
  SELECT * INTO _row
  FROM public.family_portal_users
  WHERE lower(email) = lower(_email)
    AND COALESCE(is_active, true) = true
    AND revoked_at IS NULL
    AND (user_id IS NULL OR user_id = _uid)
  ORDER BY created_at DESC NULLS LAST
  LIMIT 1;

  IF _row.id IS NULL THEN RETURN NULL; END IF;

  UPDATE public.family_portal_users
  SET user_id = _uid, verified_at = COALESCE(verified_at, now()), last_login = now()
  WHERE id = _row.id;

  -- Ensure a profile scoped to the client's tenant (so get_user_tenant_id works).
  INSERT INTO public.profiles (id, tenant_id, full_name, created_at, updated_at)
  VALUES (_uid, _row.tenant_id, _row.name, now(), now())
  ON CONFLICT (id) DO UPDATE
    SET tenant_id  = COALESCE(public.profiles.tenant_id, EXCLUDED.tenant_id),
        full_name  = COALESCE(public.profiles.full_name, EXCLUDED.full_name),
        updated_at = now();

  INSERT INTO public.user_roles (user_id, role)
  VALUES (_uid, 'family')
  ON CONFLICT (user_id, role) DO NOTHING;

  RETURN _row.client_id;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.claim_family_access() FROM anon, public;
GRANT  EXECUTE ON FUNCTION public.claim_family_access() TO authenticated;

-- A linked family user can read their own row (so the portal can resolve their client).
DROP POLICY IF EXISTS "Family reads own portal user row" ON public.family_portal_users;
CREATE POLICY "Family reads own portal user row" ON public.family_portal_users
  FOR SELECT TO authenticated
  USING (user_id = auth.uid());

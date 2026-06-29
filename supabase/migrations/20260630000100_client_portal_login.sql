-- Client portal login (data layer).
--
-- Links a clients row to an auth account so a client can use the unified /login
-- to view their own info and request additional hours / services. A logged-in
-- user "claims" their record by matching email: links user_id, sets up a profile
-- (the client's tenant) and grants the 'client' role. Client self-read RLS lets
-- them see only their own record, shifts, and care plans.

ALTER TABLE public.clients
  ADD COLUMN IF NOT EXISTS user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_clients_user_id ON public.clients(user_id);

CREATE OR REPLACE FUNCTION public.claim_client_access()
  RETURNS uuid
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO 'public'
AS $function$
DECLARE
  _uid   uuid := auth.uid();
  _email text;
  _row   public.clients%ROWTYPE;
BEGIN
  IF _uid IS NULL THEN RETURN NULL; END IF;

  SELECT email INTO _email FROM auth.users WHERE id = _uid;
  IF _email IS NULL THEN RETURN NULL; END IF;

  SELECT * INTO _row
  FROM public.clients
  WHERE lower(email) = lower(_email)
    AND deleted_at IS NULL
    AND (user_id IS NULL OR user_id = _uid)
  ORDER BY (user_id = _uid) DESC NULLS LAST
  LIMIT 1;

  IF _row.id IS NULL THEN RETURN NULL; END IF;

  UPDATE public.clients SET user_id = _uid WHERE id = _row.id;

  INSERT INTO public.profiles (id, tenant_id, full_name, created_at, updated_at)
  VALUES (_uid, _row.tenant_id, _row.name, now(), now())
  ON CONFLICT (id) DO UPDATE
    SET tenant_id  = COALESCE(public.profiles.tenant_id, EXCLUDED.tenant_id),
        full_name  = COALESCE(public.profiles.full_name, EXCLUDED.full_name),
        updated_at = now();

  INSERT INTO public.user_roles (user_id, role)
  VALUES (_uid, 'client')
  ON CONFLICT (user_id, role) DO NOTHING;

  RETURN _row.id;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.claim_client_access() FROM anon, public;
GRANT  EXECUTE ON FUNCTION public.claim_client_access() TO authenticated;

-- Client self-read: only their own record / shifts / care plans.
DROP POLICY IF EXISTS "Client reads own record" ON public.clients;
CREATE POLICY "Client reads own record" ON public.clients
  FOR SELECT TO authenticated USING (user_id = auth.uid());

DROP POLICY IF EXISTS "Client reads own shifts" ON public.client_shifts;
CREATE POLICY "Client reads own shifts" ON public.client_shifts
  FOR SELECT TO authenticated
  USING (client_id IN (SELECT c.id FROM public.clients c WHERE c.user_id = auth.uid()));

DROP POLICY IF EXISTS "Client reads own care plans" ON public.care_plans;
CREATE POLICY "Client reads own care plans" ON public.care_plans
  FOR SELECT TO authenticated
  USING (client_id IN (SELECT c.id FROM public.clients c WHERE c.user_id = auth.uid()));

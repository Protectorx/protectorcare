CREATE OR REPLACE FUNCTION public.match_user_by_email(_email text, _tenant_id uuid)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT p.id
  FROM public.profiles p
  JOIN auth.users u ON u.id = p.id
  WHERE u.email = lower(_email)
    AND p.tenant_id = _tenant_id
  LIMIT 1
$$;
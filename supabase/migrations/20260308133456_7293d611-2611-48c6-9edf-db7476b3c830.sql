
-- Drop the overly permissive policy
DROP POLICY "Authenticated users can create a tenant" ON public.tenants;

-- Only allow creating a tenant if user has no tenant assigned yet
CREATE POLICY "Users without tenant can create one"
  ON public.tenants FOR INSERT
  TO authenticated
  WITH CHECK (get_user_tenant_id(auth.uid()) IS NULL);

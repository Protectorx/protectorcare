
-- Fix duplicate permissive UPDATE policy on profiles that bypasses tenant_id protection
DROP POLICY IF EXISTS "Users can update their own profile" ON public.profiles;

-- Fix permissions table: restrict to authenticated only
DROP POLICY IF EXISTS "anyone_can_read" ON public.permissions;
CREATE POLICY "authenticated_can_read_permissions"
ON public.permissions
FOR SELECT
TO authenticated
USING (true);

-- Fix webhook_endpoints: restrict secret access to admins
DROP POLICY IF EXISTS "Tenant isolation" ON public.webhook_endpoints;
CREATE POLICY "Admins can manage webhook endpoints"
ON public.webhook_endpoints
FOR ALL
TO authenticated
USING (
  tenant_id = get_user_tenant_id(auth.uid())
  AND (has_role(auth.uid(), 'company_admin') OR has_role(auth.uid(), 'platform_admin'))
)
WITH CHECK (
  tenant_id = get_user_tenant_id(auth.uid())
  AND (has_role(auth.uid(), 'company_admin') OR has_role(auth.uid(), 'platform_admin'))
);

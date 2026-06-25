
-- Verify: the previous migration partially applied. Re-create the policy if it was dropped but not recreated.
-- This is idempotent.
DROP POLICY IF EXISTS "Company admins can manage roles" ON public.user_roles;
DROP POLICY IF EXISTS "Company admins can manage roles in their tenant" ON public.user_roles;

CREATE POLICY "Company admins can manage roles in their tenant"
ON public.user_roles
FOR ALL
USING (
  (has_role(auth.uid(), 'company_admin'::app_role) OR has_role(auth.uid(), 'platform_admin'::app_role))
  AND user_id IN (SELECT id FROM public.profiles WHERE tenant_id = get_user_tenant_id(auth.uid()))
)
WITH CHECK (
  (has_role(auth.uid(), 'company_admin'::app_role) OR has_role(auth.uid(), 'platform_admin'::app_role))
  AND user_id IN (SELECT id FROM public.profiles WHERE tenant_id = get_user_tenant_id(auth.uid()))
);

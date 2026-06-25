
-- ============================================================
-- FIX 1: CROSS_TENANT_ACCESS — prevent users from changing their own tenant_id
-- Drop existing update policy on profiles and recreate with WITH CHECK
-- ============================================================

DROP POLICY IF EXISTS "Users can update own profile" ON public.profiles;

CREATE POLICY "Users can update own profile"
ON public.profiles
FOR UPDATE
TO authenticated
USING (id = auth.uid())
WITH CHECK (
  id = auth.uid()
  AND tenant_id IS NOT DISTINCT FROM (SELECT p.tenant_id FROM public.profiles p WHERE p.id = auth.uid())
);

-- ============================================================
-- FIX 2: PRIVILEGE_ESCALATION — scope role management to same tenant
-- Drop and recreate all admin role policies with tenant scoping
-- ============================================================

DROP POLICY IF EXISTS "admins_insert_roles" ON public.user_roles;
DROP POLICY IF EXISTS "admins_update_roles" ON public.user_roles;
DROP POLICY IF EXISTS "admins_delete_roles" ON public.user_roles;
DROP POLICY IF EXISTS "company_admins_read_tenant_roles" ON public.user_roles;
DROP POLICY IF EXISTS "Company admins can manage roles in their tenant" ON public.user_roles;

-- SELECT: company_admin can only see roles for users in their tenant
CREATE POLICY "company_admins_read_tenant_roles"
ON public.user_roles
FOR SELECT
TO authenticated
USING (
  user_id = auth.uid()
  OR has_role(auth.uid(), 'platform_admin')
  OR (
    has_role(auth.uid(), 'company_admin')
    AND user_id IN (SELECT id FROM public.profiles WHERE tenant_id = get_user_tenant_id(auth.uid()))
  )
);

-- INSERT: scoped to same tenant, cannot grant platform_admin
CREATE POLICY "admins_insert_roles"
ON public.user_roles
FOR INSERT
TO authenticated
WITH CHECK (
  (
    has_role(auth.uid(), 'platform_admin')
  )
  OR (
    has_role(auth.uid(), 'company_admin')
    AND role != 'platform_admin'
    AND user_id IN (SELECT id FROM public.profiles WHERE tenant_id = get_user_tenant_id(auth.uid()))
  )
);

-- UPDATE: scoped to same tenant, cannot set platform_admin
CREATE POLICY "admins_update_roles"
ON public.user_roles
FOR UPDATE
TO authenticated
USING (
  has_role(auth.uid(), 'platform_admin')
  OR (
    has_role(auth.uid(), 'company_admin')
    AND user_id IN (SELECT id FROM public.profiles WHERE tenant_id = get_user_tenant_id(auth.uid()))
  )
)
WITH CHECK (
  has_role(auth.uid(), 'platform_admin')
  OR (
    has_role(auth.uid(), 'company_admin')
    AND role != 'platform_admin'
    AND user_id IN (SELECT id FROM public.profiles WHERE tenant_id = get_user_tenant_id(auth.uid()))
  )
);

-- DELETE: scoped to same tenant, cannot remove platform_admin
CREATE POLICY "admins_delete_roles"
ON public.user_roles
FOR DELETE
TO authenticated
USING (
  has_role(auth.uid(), 'platform_admin')
  OR (
    has_role(auth.uid(), 'company_admin')
    AND role != 'platform_admin'
    AND user_id IN (SELECT id FROM public.profiles WHERE tenant_id = get_user_tenant_id(auth.uid()))
  )
);

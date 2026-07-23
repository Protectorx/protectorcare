-- Module 1 — worker-scoped access foundation (sessions/clock surface).
-- Enforces "a worker sees/writes only their own rows" at the database via RESTRICTIVE policies
-- that narrow ONLY actual workers, leaving staff/subcontractor-admin/client/auditor/service paths
-- (governed by the existing permissive policies) untouched. Reusable pattern for later modules.

-- Helper: the caller's employee id in their current tenant (NULL if the caller isn't a worker).
CREATE OR REPLACE FUNCTION public.my_employee_id()
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
  SELECT e.id FROM public.employees e
   WHERE e.user_id = auth.uid()
     AND e.tenant_id = public.get_user_tenant_id(auth.uid())
     AND e.deleted_at IS NULL
   LIMIT 1
$$;
REVOKE ALL ON FUNCTION public.my_employee_id() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.my_employee_id() TO authenticated;

-- Helper: is the caller tenant staff (sees all in-tenant), vs a line worker.
CREATE OR REPLACE FUNCTION public.is_tenant_staff(_uid uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
  SELECT public.has_role(_uid,'manager'::app_role)
      OR public.has_role(_uid,'company_admin'::app_role)
      OR public.has_role(_uid,'platform_admin'::app_role)
$$;
REVOKE ALL ON FUNCTION public.is_tenant_staff(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.is_tenant_staff(uuid) TO authenticated;

-- One RESTRICTIVE policy per table. For a worker (my_employee_id() non-null, non-staff) it narrows
-- every command to employee_id = mine. For everyone else it is a no-op (staff → true; non-worker → true).
CREATE POLICY worker_self_scope ON public.client_shifts AS RESTRICTIVE FOR ALL TO authenticated
  USING      (public.is_tenant_staff(auth.uid()) OR public.my_employee_id() IS NULL OR employee_id = public.my_employee_id())
  WITH CHECK (public.is_tenant_staff(auth.uid()) OR public.my_employee_id() IS NULL OR employee_id = public.my_employee_id());

CREATE POLICY worker_self_scope ON public.client_attendance AS RESTRICTIVE FOR ALL TO authenticated
  USING      (public.is_tenant_staff(auth.uid()) OR public.my_employee_id() IS NULL OR employee_id = public.my_employee_id())
  WITH CHECK (public.is_tenant_staff(auth.uid()) OR public.my_employee_id() IS NULL OR employee_id = public.my_employee_id());

CREATE POLICY worker_self_scope ON public.shift_notes AS RESTRICTIVE FOR ALL TO authenticated
  USING      (public.is_tenant_staff(auth.uid()) OR public.my_employee_id() IS NULL OR employee_id = public.my_employee_id())
  WITH CHECK (public.is_tenant_staff(auth.uid()) OR public.my_employee_id() IS NULL OR employee_id = public.my_employee_id());

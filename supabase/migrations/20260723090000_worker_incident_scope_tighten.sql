-- incidents can carry staff-sensitive content, so scope tighter than clinical client-relationship:
-- a worker sees an incident only if they REPORTED it (employee_id) or are ASSIGNED it (assigned_to).
-- Writes stay own-reported. Staff/non-workers unaffected; delete stays blocked (worker_no_delete).
DROP POLICY IF EXISTS worker_client_scope ON public.incidents;
CREATE POLICY worker_incident_scope ON public.incidents AS RESTRICTIVE FOR ALL TO authenticated
  USING      (public.is_tenant_staff(auth.uid()) OR public.my_employee_id() IS NULL
              OR employee_id = public.my_employee_id() OR assigned_to = public.my_employee_id())
  WITH CHECK (public.is_tenant_staff(auth.uid()) OR public.my_employee_id() IS NULL
              OR employee_id = public.my_employee_id());

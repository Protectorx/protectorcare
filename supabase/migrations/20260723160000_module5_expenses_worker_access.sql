-- Module 5 — worker expense claims. The expenses table was deny-all (restrictive-only, no permissive
-- policy) — so even managers couldn't read it. Add a permissive tenant policy (un-breaks staff), then
-- layer hardened per-command worker scoping: a worker may only create/edit their OWN draft/submitted
-- claims (never approved/rejected/posted, never forging approved_by/approved_at or another employee).

-- Base access (staff + workers in tenant). The existing restrictive "Tenant isolation" still AND-applies.
CREATE POLICY expenses_access ON public.expenses FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

-- Workers see only their own claims.
CREATE POLICY expenses_worker_select ON public.expenses AS RESTRICTIVE FOR SELECT TO authenticated
  USING (public.is_tenant_staff(auth.uid()) OR public.my_employee_id() IS NULL OR employee_id = public.my_employee_id());

-- Workers may INSERT only their own draft/submitted claim, no approval fields forged.
CREATE POLICY expenses_worker_insert ON public.expenses AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK (
    public.is_tenant_staff(auth.uid()) OR public.my_employee_id() IS NULL
    OR (employee_id = public.my_employee_id()
        AND created_by = auth.uid()
        AND status IN ('draft','submitted')
        AND approved_by IS NULL AND approved_at IS NULL)
  );

-- Workers may UPDATE only their own still-open (draft/submitted) claim; can't touch approved ones,
-- can't self-approve, can't forge approval fields.
CREATE POLICY expenses_worker_update ON public.expenses AS RESTRICTIVE FOR UPDATE TO authenticated
  USING (
    public.is_tenant_staff(auth.uid()) OR public.my_employee_id() IS NULL
    OR (employee_id = public.my_employee_id() AND status IN ('draft','submitted'))
  )
  WITH CHECK (
    public.is_tenant_staff(auth.uid()) OR public.my_employee_id() IS NULL
    OR (employee_id = public.my_employee_id()
        AND status IN ('draft','submitted')
        AND approved_by IS NULL AND approved_at IS NULL)
  );

-- Workers may DELETE only their own draft (never a submitted/approved claim).
CREATE POLICY expenses_worker_delete ON public.expenses AS RESTRICTIVE FOR DELETE TO authenticated
  USING (public.is_tenant_staff(auth.uid()) OR public.my_employee_id() IS NULL OR (employee_id = public.my_employee_id() AND status = 'draft'));

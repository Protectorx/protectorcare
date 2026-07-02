-- P2-18 + P2-20a hardening.

-- ── P2-18: manager-gate writes on childcare parent bank direct-debit auths ──
-- childcare_parent_dd_authorisations stores parent bank / direct-debit details
-- but was writable by ANY authenticated tenant user (FOR ALL). Split into a
-- tenant-scoped SELECT + childcare-manager-only write. The record-dd-authorisation
-- edge function uses the service role (bypasses RLS), so automation is unaffected.
DROP POLICY IF EXISTS "Tenant isolation for childcare_parent_dd_authorisations"
  ON public.childcare_parent_dd_authorisations;

CREATE POLICY "dd_auth_tenant_select"
  ON public.childcare_parent_dd_authorisations
  FOR SELECT TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()));

CREATE POLICY "dd_auth_manager_write"
  ON public.childcare_parent_dd_authorisations
  FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()) AND public.is_childcare_manager(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()) AND public.is_childcare_manager(auth.uid()));

-- ── P2-20a: pin search_path on the plan/module functions flagged by the
-- Supabase security advisor (function_search_path_mutable). ──
ALTER FUNCTION public.plan_default_modules(text) SET search_path = public;
ALTER FUNCTION public.plan_max_modules(text) SET search_path = public;
ALTER FUNCTION public.tenant_plan_set_cap() SET search_path = public;

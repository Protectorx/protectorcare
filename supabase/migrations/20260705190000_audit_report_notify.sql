-- Auditor findings → manager/admin. Two gaps closed:
--  1. Managers/admins couldn't VIEW audit results/section reviews (SELECT was
--     auditor-only). Add tenant-scoped manager/admin read access.
--  2. Completing an audit didn't notify anyone. Add a SECURITY DEFINER RPC the
--     (read-only) auditor calls to push an immediate in-app notification to every
--     manager/admin in the tenant.

-- ── Manager/admin read access to the report ──
DROP POLICY IF EXISTS "Managers view audit results" ON public.audit_results;
CREATE POLICY "Managers view audit results" ON public.audit_results
  FOR SELECT TO authenticated
  USING (
    tenant_id = public.get_user_tenant_id(auth.uid())
    AND (public.has_role(auth.uid(),'manager'::app_role)
      OR public.has_role(auth.uid(),'company_admin'::app_role)
      OR public.has_role(auth.uid(),'platform_admin'::app_role))
  );

DROP POLICY IF EXISTS "Managers view audit section reviews" ON public.audit_section_reviews;
CREATE POLICY "Managers view audit section reviews" ON public.audit_section_reviews
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.audit_results ar
      WHERE ar.id = audit_section_reviews.audit_result_id
        AND ar.tenant_id = public.get_user_tenant_id(auth.uid())
    )
    AND (public.has_role(auth.uid(),'manager'::app_role)
      OR public.has_role(auth.uid(),'company_admin'::app_role)
      OR public.has_role(auth.uid(),'platform_admin'::app_role))
  );

-- ── Notify managers/admins immediately on completion ──
CREATE OR REPLACE FUNCTION public.notify_managers_of_audit(_audit_result_id uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  ar public.audit_results%ROWTYPE;
  n integer := 0;
BEGIN
  SELECT * INTO ar FROM public.audit_results WHERE id = _audit_result_id;
  IF ar.id IS NULL THEN RAISE EXCEPTION 'audit result not found'; END IF;
  -- Only the auditor who authored the result may fire the notification.
  IF ar.auditor_user_id <> auth.uid() THEN RAISE EXCEPTION 'not authorised'; END IF;

  INSERT INTO public.notifications (tenant_id, user_id, title, message, type, link)
  SELECT DISTINCT
    ar.tenant_id,
    ur.user_id,
    'Shift audit completed',
    CASE WHEN ar.result = 'pass' THEN 'An auditor marked a shift audit as PASSED.'
         ELSE 'An auditor flagged non-compliant items in a shift audit.' END
      || CASE WHEN ar.follow_up_required THEN ' Follow-up required.' ELSE '' END,
    CASE WHEN ar.result = 'pass' THEN 'info' ELSE 'warning' END,
    '/audit-reports'
  FROM public.user_roles ur
  WHERE ur.role IN ('manager','company_admin','platform_admin')
    AND public.get_user_tenant_id(ur.user_id) = ar.tenant_id;

  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END;
$$;

REVOKE ALL ON FUNCTION public.notify_managers_of_audit(uuid) FROM public;
GRANT EXECUTE ON FUNCTION public.notify_managers_of_audit(uuid) TO authenticated;

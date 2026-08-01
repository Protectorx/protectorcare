-- Let EVERY main tenant manage its own external auditors, not just PRTCAS (operator directive 2026-08-01).
-- A company_admin can mint / list / confirm / revoke auditor logins for THEIR OWN tenant; platform_admin
-- keeps cross-tenant reach. Auditors remain strictly tenant-scoped (they only ever see the one tenant they
-- were minted for), so this is self-service over data the tenant already owns — no cross-tenant exposure.
-- Function names keep the historical prtcas_ prefix to avoid churn; the authorization is what changed.

-- Helper: caller may administer this tenant's auditors (platform_admin anywhere, company_admin in own tenant).
CREATE OR REPLACE FUNCTION public._can_admin_tenant_auditors(_tenant_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public','pg_catalog'
AS $$
  SELECT public.has_role(auth.uid(),'platform_admin'::app_role)
      OR (public.has_role(auth.uid(),'company_admin'::app_role)
          AND public.get_user_tenant_id(auth.uid()) = _tenant_id);
$$;
REVOKE ALL ON FUNCTION public._can_admin_tenant_auditors(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.prtcas_confirm_audit_result(_assignment_id uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog'
AS $$
DECLARE a public.auditor_assignments;
BEGIN
  SELECT * INTO a FROM public.auditor_assignments WHERE id = _assignment_id;
  IF a.id IS NULL THEN RAISE EXCEPTION 'assignment not found'; END IF;
  IF NOT public._can_admin_tenant_auditors(a.tenant_id) THEN RAISE EXCEPTION 'not authorised'; END IF;
  IF a.status <> 'result_submitted' THEN RAISE EXCEPTION 'no submitted result to confirm'; END IF;
  UPDATE public.auditor_assignments
     SET status = 'completed', result_confirmed_at = now(), confirmed_by = auth.uid()
   WHERE id = _assignment_id;
  UPDATE public.profiles SET tenant_id = NULL, updated_at = now() WHERE id = a.auditor_user_id;
END; $$;

CREATE OR REPLACE FUNCTION public.prtcas_revoke_auditor(_assignment_id uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog'
AS $$
DECLARE a public.auditor_assignments;
BEGIN
  SELECT * INTO a FROM public.auditor_assignments WHERE id = _assignment_id;
  IF a.id IS NULL THEN RAISE EXCEPTION 'assignment not found'; END IF;
  IF NOT public._can_admin_tenant_auditors(a.tenant_id) THEN RAISE EXCEPTION 'not authorised'; END IF;
  UPDATE public.auditor_assignments SET status = 'revoked' WHERE id = _assignment_id;
  UPDATE public.profiles SET tenant_id = NULL, updated_at = now() WHERE id = a.auditor_user_id;
END; $$;

-- List assignments: platform_admin sees all; company_admin sees only their own tenant's.
CREATE OR REPLACE FUNCTION public.prtcas_list_auditor_assignments()
RETURNS TABLE(id uuid, auditor_user_id uuid, auditor_email text, auditor_name text, tenant_id uuid,
              tenant_name text, status text, result text, result_notes text, assigned_at timestamptz,
              result_submitted_at timestamptz, result_confirmed_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public','pg_catalog','auth'
AS $$
DECLARE v_platform boolean; v_company boolean; v_tenant uuid;
BEGIN
  v_platform := public.has_role(auth.uid(),'platform_admin'::app_role);
  v_company  := public.has_role(auth.uid(),'company_admin'::app_role);
  IF NOT (v_platform OR v_company) THEN RAISE EXCEPTION 'not authorised'; END IF;
  v_tenant := public.get_user_tenant_id(auth.uid());
  RETURN QUERY
    SELECT aa.id, aa.auditor_user_id, u.email::text, p.full_name, aa.tenant_id, t.name,
           aa.status, aa.result, aa.result_notes, aa.assigned_at, aa.result_submitted_at, aa.result_confirmed_at
    FROM public.auditor_assignments aa
    LEFT JOIN auth.users u ON u.id = aa.auditor_user_id
    LEFT JOIN public.profiles p ON p.id = aa.auditor_user_id
    LEFT JOIN public.tenants t ON t.id = aa.tenant_id
    WHERE v_platform OR aa.tenant_id = v_tenant
    ORDER BY aa.created_at DESC;
END; $$;

-- Tenants the caller may create an auditor for: platform_admin → all; company_admin → their own only.
CREATE OR REPLACE FUNCTION public.prtcas_list_auditable_tenants()
RETURNS TABLE(id uuid, name text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public','pg_catalog'
AS $$
DECLARE v_platform boolean; v_company boolean; v_tenant uuid;
BEGIN
  v_platform := public.has_role(auth.uid(),'platform_admin'::app_role);
  v_company  := public.has_role(auth.uid(),'company_admin'::app_role);
  IF NOT (v_platform OR v_company) THEN RAISE EXCEPTION 'not authorised'; END IF;
  v_tenant := public.get_user_tenant_id(auth.uid());
  RETURN QUERY SELECT t.id, t.name FROM public.tenants t
    WHERE COALESCE(t.org_status,'active') <> 'pending_deletion'
      AND (v_platform OR t.id = v_tenant)
    ORDER BY t.name;
END; $$;

-- Grants unchanged (CREATE OR REPLACE preserves them): all authenticated-executable, none anon.

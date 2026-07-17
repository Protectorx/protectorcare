-- Auditor governance: access approved ONLY by PRTCAS, after a request is raised.
-- (Ozzie rule, 18 Jul 2026.) Previously a tenant company_admin could assign an
-- auditor directly as 'active'. Now:
--   1. A tenant admin RAISES A REQUEST  → status 'requested' (no access yet).
--   2. PRTCAS (platform_admin) APPROVES  → status 'active' (auditor_begin_session,
--      which only provisions on 'active', then grants the 48h read window).
--
-- ASSUMPTION (confirm): PRTCAS = the `platform_admin` role, operating cross-tenant.
-- The approval policy is therefore NOT tenant-bound. If PRTCAS should instead be a
-- dedicated role/entity, adjust the has_role checks below.

BEGIN;

-- Lifecycle columns + default.
ALTER TABLE public.auditor_assignments
  ADD COLUMN IF NOT EXISTS approved_by uuid,
  ADD COLUMN IF NOT EXISTS approved_at timestamptz;

ALTER TABLE public.auditor_assignments
  ALTER COLUMN status SET DEFAULT 'requested';

-- Existing 'active' rows were approved under the old model — stamp them so the
-- audit trail is consistent (approved_by = whoever assigned, at assignment time).
UPDATE public.auditor_assignments
   SET approved_by = COALESCE(approved_by, assigned_by),
       approved_at = COALESCE(approved_at, assigned_at, created_at)
 WHERE status = 'active' AND approved_at IS NULL;

-- Replace the old tenant-admin-can-do-anything policies.
DROP POLICY IF EXISTS "admins_manage_auditor_assignments"        ON public.auditor_assignments;
DROP POLICY IF EXISTS "Admins create auditor assignments"        ON public.auditor_assignments;
DROP POLICY IF EXISTS "Tenant admins can update auditor assignments" ON public.auditor_assignments;

-- PRTCAS (platform_admin) has full, cross-tenant control: approve, revoke, expire.
CREATE POLICY "prtcas_manage_auditor_assignments" ON public.auditor_assignments
  AS PERMISSIVE FOR ALL TO authenticated
  USING      (public.has_role(auth.uid(), 'platform_admin'::app_role))
  WITH CHECK (public.has_role(auth.uid(), 'platform_admin'::app_role));

-- A tenant company_admin may RAISE A REQUEST for their own tenant — and only a
-- request (status must be 'requested'; they cannot self-approve to 'active').
CREATE POLICY "tenants_request_auditor" ON public.auditor_assignments
  AS PERMISSIVE FOR INSERT TO authenticated
  WITH CHECK (
    tenant_id = public.get_user_tenant_id(auth.uid())
    AND public.has_role(auth.uid(), 'company_admin'::app_role)
    AND status = 'requested'
  );

-- SELECT policies retained: "Tenant members can view auditor assignments"
-- (tenant-scoped) + "auditors_view_own_assignments" (auditor sees own active row).
-- The prtcas_manage ALL policy also grants platform_admin cross-tenant read.

COMMIT;

-- Post-apply verification:
--   -- default is now 'requested':
--   select column_default from information_schema.columns
--   where table_name='auditor_assignments' and column_name='status'; -- 'requested'::text
--   -- a company_admin inserting status='active' must be rejected (WITH CHECK):
--   -- a platform_admin updating status→'active' must succeed.

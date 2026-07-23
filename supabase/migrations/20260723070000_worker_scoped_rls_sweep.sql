-- Module 1 fast-follow: extend worker-scoped RLS to the worker-PERSONAL self-service tables,
-- and block worker DELETE everywhere (workers submit/attend/mark-unable via INSERT/UPDATE, never DELETE).
-- Deliberately EXCLUDES clinical-continuity tables (emar_records, service_records, incidents),
-- staff-rostering tables (roster_template_shifts, planning_slots, client_assignments,
-- childcare_rostering_overrides), management/compliance tables (compliance_escalations,
-- contractor_compliance_faults, worker_exclusions), and the mobile-credential tables
-- (worker_mobile_*) — those need separate product/security judgement (flagged to operator).
DO $$
DECLARE t text;
  tbls text[] := ARRAY[
    -- personal HR / pay / leave
    'leave_requests','payslips','shift_pay','payroll_entries','super_records','appraisals',
    'km_reimbursements','profile_change_requests',
    -- personal compliance / skills / availability / support
    'employee_qualifications','carer_skills','worker_availability','worker_support_tickets',
    'document_compliance','shift_alerts','shift_compliance_records','geofence_violations','attendances',
    -- already have self_scope (migration 20260723060000); this run just adds the delete-block to them
    'client_shifts','client_attendance','shift_notes'
  ];
BEGIN
  FOREACH t IN ARRAY tbls LOOP
    EXECUTE format('DROP POLICY IF EXISTS worker_self_scope ON public.%I', t);
    EXECUTE format($f$CREATE POLICY worker_self_scope ON public.%I AS RESTRICTIVE FOR ALL TO authenticated
      USING      (public.is_tenant_staff(auth.uid()) OR public.my_employee_id() IS NULL OR employee_id = public.my_employee_id())
      WITH CHECK (public.is_tenant_staff(auth.uid()) OR public.my_employee_id() IS NULL OR employee_id = public.my_employee_id())$f$, t);
    EXECUTE format('DROP POLICY IF EXISTS worker_no_delete ON public.%I', t);
    EXECUTE format($f$CREATE POLICY worker_no_delete ON public.%I AS RESTRICTIVE FOR DELETE TO authenticated
      USING (public.is_tenant_staff(auth.uid()) OR public.my_employee_id() IS NULL)$f$, t);
  END LOOP;
END $$;

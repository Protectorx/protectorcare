
-- Auditor read access to employees in assigned tenants
CREATE POLICY "Auditors can view assigned tenant employees"
  ON public.employees FOR SELECT
  TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.auditor_assignments aa
    WHERE aa.auditor_user_id = auth.uid()
      AND aa.tenant_id = employees.tenant_id
      AND aa.status = 'active'
  ));

-- Auditor read access to qualifications in assigned tenants
CREATE POLICY "Auditors can view qualifications in assigned tenants"
  ON public.employee_qualifications FOR SELECT
  TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.auditor_assignments aa
    WHERE aa.auditor_user_id = auth.uid()
      AND aa.tenant_id = employee_qualifications.tenant_id
      AND aa.status = 'active'
  ));

-- Helper: list employees in a tenant for an auditor
CREATE OR REPLACE FUNCTION public.list_tenant_employees_for_auditor(_tenant_id uuid)
RETURNS TABLE(id uuid, full_name text, email text, schads_level int, schads_employment_type text, is_active boolean, compliance_grace_until timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $$
  SELECT e.id, e.full_name, e.email, e.schads_level, e.schads_employment_type, e.is_active, e.compliance_grace_until
    FROM public.employees e
   WHERE e.tenant_id = _tenant_id
     AND e.deleted_at IS NULL
     AND EXISTS (
       SELECT 1 FROM public.auditor_assignments aa
        WHERE aa.auditor_user_id = auth.uid()
          AND aa.tenant_id = _tenant_id
          AND aa.status = 'active'
     )
   ORDER BY e.full_name;
$$;
GRANT EXECUTE ON FUNCTION public.list_tenant_employees_for_auditor(uuid) TO authenticated;

-- Helper: list qualifications for one employee, scoped to an auditor's active assignment
CREATE OR REPLACE FUNCTION public.list_employee_qualifications_for_auditor(_employee_id uuid)
RETURNS TABLE(id uuid, qualification_type qualification_type_enum, qualification_number text, issuing_state text, issue_date date, expiry_date date, document_url text, notes text, created_at timestamptz, is_expired boolean, days_until_expiry int)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $$
  SELECT eq.id, eq.qualification_type, eq.qualification_number, eq.issuing_state,
         eq.issue_date, eq.expiry_date, eq.document_url, eq.notes, eq.created_at,
         (eq.expiry_date < CURRENT_DATE) AS is_expired,
         (eq.expiry_date - CURRENT_DATE)::int AS days_until_expiry
    FROM public.employee_qualifications eq
    JOIN public.employees e ON e.id = eq.employee_id
   WHERE eq.employee_id = _employee_id
     AND eq.deleted_at IS NULL
     AND EXISTS (
       SELECT 1 FROM public.auditor_assignments aa
        WHERE aa.auditor_user_id = auth.uid()
          AND aa.tenant_id = e.tenant_id
          AND aa.status = 'active'
     )
   ORDER BY eq.expiry_date ASC;
$$;
GRANT EXECUTE ON FUNCTION public.list_employee_qualifications_for_auditor(uuid) TO authenticated;

-- Deprecation notice on can_roster_educator (kept functional, but emits NOTICE)
DO $deprecate$
DECLARE
  _exists boolean;
BEGIN
  SELECT EXISTS(SELECT 1 FROM pg_proc WHERE proname = 'can_roster_educator') INTO _exists;
  IF _exists THEN
    -- Wrap the existing implementation: set a function-level comment so future
    -- callers know it's deprecated. We do not redefine the body to avoid
    -- breaking signature/return-type expectations.
    COMMENT ON FUNCTION public.can_roster_educator IS
      'DEPRECATED (F-015C): The canonical rostering hard-block now lives in trigger client_shifts_regulatory_check. This helper is retained only for the override RPC blocked-reasons UI and will be removed in a follow-up.';
  END IF;
END $deprecate$;

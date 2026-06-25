
-- Auditor assignments table
CREATE TABLE public.auditor_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  auditor_user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE NOT NULL,
  tenant_id uuid REFERENCES public.tenants(id) ON DELETE CASCADE NOT NULL,
  assigned_by uuid REFERENCES auth.users(id) NOT NULL,
  assigned_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked', 'completed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (auditor_user_id, tenant_id, status)
);

ALTER TABLE public.auditor_assignments ENABLE ROW LEVEL SECURITY;

-- Platform admins can manage assignments for their tenant
CREATE POLICY "admins_manage_auditor_assignments"
ON public.auditor_assignments
FOR ALL
TO authenticated
USING (
  public.has_role(auth.uid(), 'platform_admin')
  AND tenant_id = public.get_user_tenant_id(auth.uid())
)
WITH CHECK (
  public.has_role(auth.uid(), 'platform_admin')
  AND tenant_id = public.get_user_tenant_id(auth.uid())
);

-- Auditors can view their own active assignments
CREATE POLICY "auditors_view_own_assignments"
ON public.auditor_assignments
FOR SELECT
TO authenticated
USING (auditor_user_id = auth.uid() AND status = 'active');

-- Audit results table
CREATE TABLE public.audit_results (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid REFERENCES public.tenants(id) ON DELETE CASCADE NOT NULL,
  auditor_user_id uuid REFERENCES auth.users(id) NOT NULL,
  shift_id uuid,
  result text NOT NULL CHECK (result IN ('pass', 'fail')),
  notes text NOT NULL CHECK (length(trim(notes)) >= 100),
  follow_up_required boolean NOT NULL DEFAULT false,
  follow_up_date date,
  completed_at timestamptz NOT NULL DEFAULT now(),
  section_summary jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.audit_results ENABLE ROW LEVEL SECURITY;

-- Auditors can insert results only for tenants they are actively assigned to
CREATE POLICY "auditors_insert_results"
ON public.audit_results
FOR INSERT
TO authenticated
WITH CHECK (
  auditor_user_id = auth.uid()
  AND EXISTS (
    SELECT 1 FROM public.auditor_assignments
    WHERE auditor_user_id = auth.uid()
    AND tenant_id = audit_results.tenant_id
    AND status = 'active'
  )
);

-- Auditors can view their own results
CREATE POLICY "auditors_view_own_results"
ON public.audit_results
FOR SELECT
TO authenticated
USING (
  auditor_user_id = auth.uid()
  OR (
    public.has_role(auth.uid(), 'platform_admin')
    AND tenant_id = public.get_user_tenant_id(auth.uid())
  )
);

-- Audit section reviews table
CREATE TABLE public.audit_section_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  audit_result_id uuid REFERENCES public.audit_results(id) ON DELETE CASCADE NOT NULL,
  section_name text NOT NULL CHECK (section_name IN (
    'arrival_baseline', 'service_delivery', 'progress_notes',
    'compliance_checklist', 'incident_reporting', 'exit_handover',
    'digital_signoff', 'attendance', 'sla_compliance', 'invoicing_linkage'
  )),
  compliance_status text NOT NULL CHECK (compliance_status IN ('compliant', 'non_compliant', 'not_applicable')),
  auditor_notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES auth.users(id),
  UNIQUE (audit_result_id, section_name)
);

ALTER TABLE public.audit_section_reviews ENABLE ROW LEVEL SECURITY;

-- Auditors can insert section reviews for their own audit results
CREATE POLICY "auditors_insert_section_reviews"
ON public.audit_section_reviews
FOR INSERT
TO authenticated
WITH CHECK (
  EXISTS (
    SELECT 1 FROM public.audit_results
    WHERE id = audit_section_reviews.audit_result_id
    AND auditor_user_id = auth.uid()
  )
);

-- Auditors and admins can view section reviews
CREATE POLICY "view_section_reviews"
ON public.audit_section_reviews
FOR SELECT
TO authenticated
USING (
  EXISTS (
    SELECT 1 FROM public.audit_results ar
    WHERE ar.id = audit_section_reviews.audit_result_id
    AND (
      ar.auditor_user_id = auth.uid()
      OR (
        public.has_role(auth.uid(), 'platform_admin')
        AND ar.tenant_id = public.get_user_tenant_id(auth.uid())
      )
    )
  )
);

-- Validation trigger: non_compliant sections must have notes >= 20 chars
CREATE OR REPLACE FUNCTION public.validate_audit_section_review()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  IF NEW.compliance_status = 'non_compliant' THEN
    IF NEW.auditor_notes IS NULL OR length(trim(NEW.auditor_notes)) < 20 THEN
      RAISE EXCEPTION 'Non-compliant sections require notes of at least 20 characters';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_validate_audit_section_review
BEFORE INSERT OR UPDATE ON public.audit_section_reviews
FOR EACH ROW EXECUTE FUNCTION public.validate_audit_section_review();

-- ============================================================
-- Childcare compliance layer: NQF, QIP, Health, ACECQA,
-- Educator qualifications, Rostering overrides
-- ============================================================

-- ── NQF QUALITY AREAS ──────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.childcare_nqf_quality_areas (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  centre_id uuid NOT NULL REFERENCES public.childcare_centres(id) ON DELETE CASCADE,
  area_number int NOT NULL CHECK (area_number BETWEEN 1 AND 7),
  area_name text NOT NULL,
  current_rating text CHECK (current_rating IN (
    'excellent','exceeding','meeting','working_towards','significant_improvement_required','not_yet_assessed'
  )) DEFAULT 'not_yet_assessed',
  last_assessed_at date,
  next_review_due date,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (centre_id, area_number)
);
CREATE INDEX IF NOT EXISTS idx_nqf_areas_tenant ON public.childcare_nqf_quality_areas(tenant_id);
ALTER TABLE public.childcare_nqf_quality_areas ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.seed_nqf_areas_for_centre()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  INSERT INTO public.childcare_nqf_quality_areas (tenant_id, centre_id, area_number, area_name) VALUES
    (NEW.tenant_id, NEW.id, 1, 'Educational program and practice'),
    (NEW.tenant_id, NEW.id, 2, 'Children''s health and safety'),
    (NEW.tenant_id, NEW.id, 3, 'Physical environment'),
    (NEW.tenant_id, NEW.id, 4, 'Staffing arrangements'),
    (NEW.tenant_id, NEW.id, 5, 'Relationships with children'),
    (NEW.tenant_id, NEW.id, 6, 'Collaborative partnerships with families and communities'),
    (NEW.tenant_id, NEW.id, 7, 'Governance and leadership')
  ON CONFLICT (centre_id, area_number) DO NOTHING;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_centres_seed_nqf ON public.childcare_centres;
CREATE TRIGGER trg_centres_seed_nqf
  AFTER INSERT ON public.childcare_centres
  FOR EACH ROW EXECUTE FUNCTION public.seed_nqf_areas_for_centre();

-- Backfill existing centres
INSERT INTO public.childcare_nqf_quality_areas (tenant_id, centre_id, area_number, area_name)
SELECT c.tenant_id, c.id, n.num, n.name
FROM public.childcare_centres c
CROSS JOIN (VALUES
  (1, 'Educational program and practice'),
  (2, 'Children''s health and safety'),
  (3, 'Physical environment'),
  (4, 'Staffing arrangements'),
  (5, 'Relationships with children'),
  (6, 'Collaborative partnerships with families and communities'),
  (7, 'Governance and leadership')
) AS n(num, name)
ON CONFLICT (centre_id, area_number) DO NOTHING;

-- ── QIP ACTIONS ────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.childcare_qip_actions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  centre_id uuid NOT NULL REFERENCES public.childcare_centres(id) ON DELETE CASCADE,
  area_number int NOT NULL CHECK (area_number BETWEEN 1 AND 7),
  title text NOT NULL,
  description text,
  owner_employee_id uuid,
  due_date date,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','complete','blocked','cancelled')),
  priority text NOT NULL DEFAULT 'medium' CHECK (priority IN ('low','medium','high','critical')),
  evidence_attachment_ids uuid[] NOT NULL DEFAULT '{}',
  completed_at timestamptz,
  completed_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
CREATE INDEX IF NOT EXISTS idx_qip_centre_status ON public.childcare_qip_actions(centre_id, status) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_qip_due ON public.childcare_qip_actions(due_date)
  WHERE deleted_at IS NULL AND status NOT IN ('complete','cancelled');
ALTER TABLE public.childcare_qip_actions ENABLE ROW LEVEL SECURITY;

-- ── CHILD HEALTH RECORDS ───────────────────────────────────
CREATE TABLE IF NOT EXISTS public.childcare_child_health_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  enrolment_id uuid NOT NULL REFERENCES public.childcare_enrolments(id) ON DELETE CASCADE,
  allergies jsonb NOT NULL DEFAULT '[]'::jsonb,
  medical_conditions jsonb NOT NULL DEFAULT '[]'::jsonb,
  asthma_action_plan_attachment_id uuid,
  asthma_action_plan_expiry date,
  anaphylaxis_action_plan_attachment_id uuid,
  anaphylaxis_action_plan_expiry date,
  immunisation_status text CHECK (immunisation_status IN (
    'up_to_date','catching_up','medical_exemption','overdue','unknown'
  )) DEFAULT 'unknown',
  immunisation_history_statement_attachment_id uuid,
  immunisation_last_verified date,
  immunisation_next_due date,
  gp_name text,
  gp_phone text,
  medicare_number text,
  emergency_contact_name text,
  emergency_contact_phone text,
  emergency_contact_relationship text,
  notes text,
  updated_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (enrolment_id)
);
CREATE INDEX IF NOT EXISTS idx_health_immun_due ON public.childcare_child_health_records(immunisation_next_due)
  WHERE immunisation_status IN ('catching_up','overdue','unknown');
CREATE INDEX IF NOT EXISTS idx_health_asthma_expiry ON public.childcare_child_health_records(asthma_action_plan_expiry)
  WHERE asthma_action_plan_attachment_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_health_anaphylaxis_expiry ON public.childcare_child_health_records(anaphylaxis_action_plan_expiry)
  WHERE anaphylaxis_action_plan_attachment_id IS NOT NULL;
ALTER TABLE public.childcare_child_health_records ENABLE ROW LEVEL SECURITY;

-- ── ACECQA ASSESSMENT HISTORY (append-only) ────────────────
CREATE TABLE IF NOT EXISTS public.childcare_acecqa_assessments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  centre_id uuid NOT NULL REFERENCES public.childcare_centres(id) ON DELETE CASCADE,
  assessed_at date NOT NULL,
  overall_rating text NOT NULL CHECK (overall_rating IN (
    'excellent','exceeding','meeting','working_towards','significant_improvement_required'
  )),
  area_ratings jsonb NOT NULL,
  report_attachment_id uuid,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid
);
CREATE INDEX IF NOT EXISTS idx_acecqa_centre_date ON public.childcare_acecqa_assessments(centre_id, assessed_at DESC);
ALTER TABLE public.childcare_acecqa_assessments ENABLE ROW LEVEL SECURITY;
-- Append-only by design: no UPDATE or DELETE policies.

-- ── EDUCATOR QUALIFICATIONS ────────────────────────────────
CREATE TABLE IF NOT EXISTS public.childcare_educator_qualifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  employee_id uuid NOT NULL,
  qualification_type text NOT NULL CHECK (qualification_type IN (
    'wwcc','first_aid','cpr','anaphylaxis','asthma','cert_iii','diploma','ect'
  )),
  qualification_number text,
  state text CHECK (state IN ('ACT','NSW','NT','QLD','SA','TAS','VIC','WA')),
  issued_date date,
  expiry_date date NOT NULL,
  evidence_attachment_id uuid,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','expired','revoked')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  UNIQUE (employee_id, qualification_type, state)
);
CREATE INDEX IF NOT EXISTS idx_educator_quals_tenant ON public.childcare_educator_qualifications(tenant_id) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_educator_quals_expiry ON public.childcare_educator_qualifications(expiry_date)
  WHERE deleted_at IS NULL AND status = 'active';
CREATE INDEX IF NOT EXISTS idx_educator_quals_employee ON public.childcare_educator_qualifications(employee_id) WHERE deleted_at IS NULL;
ALTER TABLE public.childcare_educator_qualifications ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.auto_expire_educator_qualification()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.expiry_date < CURRENT_DATE AND NEW.status = 'active' THEN
    NEW.status := 'expired';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_qual_auto_expire ON public.childcare_educator_qualifications;
CREATE TRIGGER trg_qual_auto_expire
  BEFORE INSERT OR UPDATE ON public.childcare_educator_qualifications
  FOR EACH ROW EXECUTE FUNCTION public.auto_expire_educator_qualification();

-- ── ROSTERING OVERRIDE AUDIT (append-only) ─────────────────
CREATE TABLE IF NOT EXISTS public.childcare_rostering_overrides (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  employee_id uuid NOT NULL,
  shift_start timestamptz NOT NULL,
  shift_end timestamptz NOT NULL,
  blocked_reasons jsonb NOT NULL,
  override_justification text NOT NULL,
  overridden_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_rost_override_tenant ON public.childcare_rostering_overrides(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_rost_override_employee ON public.childcare_rostering_overrides(employee_id, created_at DESC);
ALTER TABLE public.childcare_rostering_overrides ENABLE ROW LEVEL SECURITY;

-- ============================================================
-- RLS POLICIES
-- ============================================================

-- NQF areas
DROP POLICY IF EXISTS "nqf_areas_tenant_select" ON public.childcare_nqf_quality_areas;
CREATE POLICY "nqf_areas_tenant_select" ON public.childcare_nqf_quality_areas
  FOR SELECT TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()));

DROP POLICY IF EXISTS "nqf_areas_manager_write" ON public.childcare_nqf_quality_areas;
CREATE POLICY "nqf_areas_manager_write" ON public.childcare_nqf_quality_areas
  FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()) AND public.is_childcare_manager(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()) AND public.is_childcare_manager(auth.uid()));

-- QIP actions
DROP POLICY IF EXISTS "qip_tenant_select" ON public.childcare_qip_actions;
CREATE POLICY "qip_tenant_select" ON public.childcare_qip_actions
  FOR SELECT TO authenticated
  USING (
    tenant_id = public.get_user_tenant_id(auth.uid())
    AND (deleted_at IS NULL OR public.has_role(auth.uid(), 'platform_admin'::app_role))
  );

DROP POLICY IF EXISTS "qip_manager_write" ON public.childcare_qip_actions;
CREATE POLICY "qip_manager_write" ON public.childcare_qip_actions
  FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()) AND public.is_childcare_manager(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()) AND public.is_childcare_manager(auth.uid()));

-- Owner-only status update for educators
DROP POLICY IF EXISTS "qip_owner_status_update" ON public.childcare_qip_actions;
CREATE POLICY "qip_owner_status_update" ON public.childcare_qip_actions
  FOR UPDATE TO authenticated
  USING (
    tenant_id = public.get_user_tenant_id(auth.uid())
    AND owner_employee_id IS NOT NULL
    AND owner_employee_id = auth.uid()
  )
  WITH CHECK (
    tenant_id = public.get_user_tenant_id(auth.uid())
    AND owner_employee_id = auth.uid()
  );

-- Health records (manager-only write for now; family-portal TODO)
DROP POLICY IF EXISTS "health_tenant_select" ON public.childcare_child_health_records;
CREATE POLICY "health_tenant_select" ON public.childcare_child_health_records
  FOR SELECT TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()));

DROP POLICY IF EXISTS "health_manager_write" ON public.childcare_child_health_records;
CREATE POLICY "health_manager_write" ON public.childcare_child_health_records
  FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()) AND public.is_childcare_manager(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()) AND public.is_childcare_manager(auth.uid()));
-- TODO(family-portal): add a SELECT/UPDATE policy that joins via
-- childcare_guardians + family_portal_users so verified parents can
-- read/update their own child's health record. Pattern not yet
-- standardised across other childcare tables — defer to Phase 5.

-- ACECQA — append-only
DROP POLICY IF EXISTS "acecqa_tenant_select" ON public.childcare_acecqa_assessments;
CREATE POLICY "acecqa_tenant_select" ON public.childcare_acecqa_assessments
  FOR SELECT TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()));

DROP POLICY IF EXISTS "acecqa_manager_insert" ON public.childcare_acecqa_assessments;
CREATE POLICY "acecqa_manager_insert" ON public.childcare_acecqa_assessments
  FOR INSERT TO authenticated
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()) AND public.is_childcare_manager(auth.uid()));
-- No UPDATE or DELETE policies. Past assessments are facts.

-- Educator qualifications
DROP POLICY IF EXISTS "edu_quals_tenant_select" ON public.childcare_educator_qualifications;
CREATE POLICY "edu_quals_tenant_select" ON public.childcare_educator_qualifications
  FOR SELECT TO authenticated
  USING (
    tenant_id = public.get_user_tenant_id(auth.uid())
    AND (deleted_at IS NULL OR public.has_role(auth.uid(), 'platform_admin'::app_role))
  );

DROP POLICY IF EXISTS "edu_quals_self_select" ON public.childcare_educator_qualifications;
CREATE POLICY "edu_quals_self_select" ON public.childcare_educator_qualifications
  FOR SELECT TO authenticated
  USING (employee_id = auth.uid());

DROP POLICY IF EXISTS "edu_quals_manager_write" ON public.childcare_educator_qualifications;
CREATE POLICY "edu_quals_manager_write" ON public.childcare_educator_qualifications
  FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()) AND public.is_childcare_manager(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()) AND public.is_childcare_manager(auth.uid()));

-- Rostering overrides — append-only by admins
DROP POLICY IF EXISTS "rost_override_tenant_select" ON public.childcare_rostering_overrides;
CREATE POLICY "rost_override_tenant_select" ON public.childcare_rostering_overrides
  FOR SELECT TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()));

DROP POLICY IF EXISTS "rost_override_admin_insert" ON public.childcare_rostering_overrides;
CREATE POLICY "rost_override_admin_insert" ON public.childcare_rostering_overrides
  FOR INSERT TO authenticated
  WITH CHECK (
    tenant_id = public.get_user_tenant_id(auth.uid())
    AND (
      public.has_role(auth.uid(), 'platform_admin'::app_role)
      OR public.has_role(auth.uid(), 'company_admin'::app_role)
    )
  );

-- ============================================================
-- CAPABILITY GATE TRIGGERS (6 new tables)
-- ============================================================
DROP TRIGGER IF EXISTS trg_nqf_areas_capability_gate ON public.childcare_nqf_quality_areas;
CREATE TRIGGER trg_nqf_areas_capability_gate
  BEFORE INSERT OR UPDATE OR DELETE ON public.childcare_nqf_quality_areas
  FOR EACH ROW EXECUTE FUNCTION public.enforce_childcare_capability();

DROP TRIGGER IF EXISTS trg_qip_actions_capability_gate ON public.childcare_qip_actions;
CREATE TRIGGER trg_qip_actions_capability_gate
  BEFORE INSERT OR UPDATE OR DELETE ON public.childcare_qip_actions
  FOR EACH ROW EXECUTE FUNCTION public.enforce_childcare_capability();

DROP TRIGGER IF EXISTS trg_health_records_capability_gate ON public.childcare_child_health_records;
CREATE TRIGGER trg_health_records_capability_gate
  BEFORE INSERT OR UPDATE OR DELETE ON public.childcare_child_health_records
  FOR EACH ROW EXECUTE FUNCTION public.enforce_childcare_capability();

DROP TRIGGER IF EXISTS trg_acecqa_capability_gate ON public.childcare_acecqa_assessments;
CREATE TRIGGER trg_acecqa_capability_gate
  BEFORE INSERT OR UPDATE OR DELETE ON public.childcare_acecqa_assessments
  FOR EACH ROW EXECUTE FUNCTION public.enforce_childcare_capability();

DROP TRIGGER IF EXISTS trg_edu_quals_capability_gate ON public.childcare_educator_qualifications;
CREATE TRIGGER trg_edu_quals_capability_gate
  BEFORE INSERT OR UPDATE OR DELETE ON public.childcare_educator_qualifications
  FOR EACH ROW EXECUTE FUNCTION public.enforce_childcare_capability();

DROP TRIGGER IF EXISTS trg_rost_override_capability_gate ON public.childcare_rostering_overrides;
CREATE TRIGGER trg_rost_override_capability_gate
  BEFORE INSERT OR UPDATE OR DELETE ON public.childcare_rostering_overrides
  FOR EACH ROW EXECUTE FUNCTION public.enforce_childcare_capability();

-- ============================================================
-- updated_at triggers (mutable tables only)
-- ============================================================
DROP TRIGGER IF EXISTS trg_nqf_areas_updated_at ON public.childcare_nqf_quality_areas;
CREATE TRIGGER trg_nqf_areas_updated_at BEFORE UPDATE ON public.childcare_nqf_quality_areas
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_qip_actions_updated_at ON public.childcare_qip_actions;
CREATE TRIGGER trg_qip_actions_updated_at BEFORE UPDATE ON public.childcare_qip_actions
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_health_records_updated_at ON public.childcare_child_health_records;
CREATE TRIGGER trg_health_records_updated_at BEFORE UPDATE ON public.childcare_child_health_records
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_edu_quals_updated_at ON public.childcare_educator_qualifications;
CREATE TRIGGER trg_edu_quals_updated_at BEFORE UPDATE ON public.childcare_educator_qualifications
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ============================================================
-- can_roster_educator helper
-- ============================================================
CREATE OR REPLACE FUNCTION public.can_roster_educator(
  _employee_id uuid,
  _shift_start timestamptz
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _reasons jsonb := '[]'::jsonb;
  _required text[] := ARRAY['wwcc','first_aid','cpr'];
  _qual_type text;
  _qual record;
BEGIN
  FOREACH _qual_type IN ARRAY _required LOOP
    SELECT * INTO _qual
      FROM public.childcare_educator_qualifications
      WHERE employee_id = _employee_id
        AND qualification_type = _qual_type
        AND deleted_at IS NULL
        AND status = 'active'
      ORDER BY expiry_date DESC
      LIMIT 1;

    IF NOT FOUND THEN
      _reasons := _reasons || jsonb_build_object(
        'qualification_type', _qual_type,
        'reason', 'missing'
      );
    ELSIF _qual.expiry_date < _shift_start::date THEN
      _reasons := _reasons || jsonb_build_object(
        'qualification_type', _qual_type,
        'reason', 'expired',
        'expiry_date', _qual.expiry_date
      );
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'ok', jsonb_array_length(_reasons) = 0,
    'reasons', _reasons
  );
END;
$$;

REVOKE ALL ON FUNCTION public.can_roster_educator(uuid, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.can_roster_educator(uuid, timestamptz) TO authenticated, service_role;

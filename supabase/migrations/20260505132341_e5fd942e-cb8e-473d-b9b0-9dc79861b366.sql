
-- 1. Qualification type enum
DO $$ BEGIN
  CREATE TYPE qualification_type_enum AS ENUM (
    'first_aid','cpr','police_check','manual_handling',
    'ndis_worker_screening','mental_health_first_aid',
    'wwcc_nsw','wwvp_act','blue_card_qld','wwcc_vic','wwcc_sa','wwcc_tas','wwcc_nt','wwcc_wa',
    'mandatory_reporter','child_protection','anaphylaxis_management','asthma_first_aid',
    'identifying_children_at_risk','ect_cert3','ect_diploma','ect_bachelor',
    'aged_care_quality_standards','dementia_training','medication_management','palliative_care'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- 2. Segment mapping
CREATE TABLE IF NOT EXISTS public.qualification_type_segments (
  qualification_type qualification_type_enum NOT NULL,
  segment text NOT NULL CHECK (segment IN ('ndis','aged_care','childcare','all')),
  PRIMARY KEY (qualification_type, segment)
);

ALTER TABLE public.qualification_type_segments ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "qts_read_all_authenticated" ON public.qualification_type_segments;
CREATE POLICY "qts_read_all_authenticated" ON public.qualification_type_segments
  FOR SELECT TO authenticated USING (true);

INSERT INTO public.qualification_type_segments (qualification_type, segment) VALUES
  ('first_aid','all'),('cpr','all'),('police_check','all'),('manual_handling','all'),
  ('ndis_worker_screening','ndis'),('mental_health_first_aid','ndis'),
  ('wwcc_nsw','childcare'),('wwvp_act','childcare'),('blue_card_qld','childcare'),
  ('wwcc_vic','childcare'),('wwcc_sa','childcare'),('wwcc_tas','childcare'),
  ('wwcc_nt','childcare'),('wwcc_wa','childcare'),
  ('mandatory_reporter','childcare'),('child_protection','childcare'),
  ('anaphylaxis_management','childcare'),('asthma_first_aid','childcare'),
  ('identifying_children_at_risk','childcare'),
  ('ect_cert3','childcare'),('ect_diploma','childcare'),('ect_bachelor','childcare'),
  ('aged_care_quality_standards','aged_care'),('dementia_training','aged_care'),
  ('medication_management','aged_care'),('palliative_care','aged_care')
ON CONFLICT DO NOTHING;

-- 3. employee_qualifications table
CREATE TABLE IF NOT EXISTS public.employee_qualifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  employee_id uuid NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  qualification_type qualification_type_enum NOT NULL,
  qualification_number text,
  issuing_state text,
  issue_date date,
  expiry_date date NOT NULL,
  document_url text,
  notes text,
  deleted_at timestamptz,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_emp_quals_employee ON public.employee_qualifications(employee_id) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_emp_quals_tenant_expiry ON public.employee_qualifications(tenant_id, expiry_date) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_emp_quals_type ON public.employee_qualifications(qualification_type) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_emp_quals_unique_active
  ON public.employee_qualifications(employee_id, qualification_type)
  WHERE deleted_at IS NULL;

ALTER TABLE public.employee_qualifications ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "emp_quals_tenant_isolation" ON public.employee_qualifications;
CREATE POLICY "emp_quals_tenant_isolation" ON public.employee_qualifications
  FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

CREATE OR REPLACE FUNCTION public.touch_employee_qualifications_updated_at()
RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public' AS $$
BEGIN NEW.updated_at = now(); RETURN NEW; END $$;

DROP TRIGGER IF EXISTS trg_emp_quals_updated_at ON public.employee_qualifications;
CREATE TRIGGER trg_emp_quals_updated_at
  BEFORE UPDATE ON public.employee_qualifications
  FOR EACH ROW EXECUTE FUNCTION public.touch_employee_qualifications_updated_at();

-- 4. SCHADS / grace columns on employees
ALTER TABLE public.employees
  ADD COLUMN IF NOT EXISTS schads_employment_type text,
  ADD COLUMN IF NOT EXISTS compliance_grace_until timestamptz;

DO $$ BEGIN
  ALTER TABLE public.employees
    ADD CONSTRAINT employees_schads_employment_type_check
    CHECK (schads_employment_type IS NULL OR schads_employment_type IN ('full_time','part_time','casual'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- 5. Backfill grace
UPDATE public.employees
   SET compliance_grace_until = now() + interval '14 days'
 WHERE compliance_grace_until IS NULL AND deleted_at IS NULL;

-- 6. RPCs
CREATE OR REPLACE FUNCTION public.list_employee_qualifications(_employee_id uuid)
RETURNS TABLE (
  id uuid, qualification_type qualification_type_enum, qualification_number text,
  issuing_state text, issue_date date, expiry_date date, document_url text, notes text,
  created_at timestamptz, is_expired boolean, days_until_expiry int
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT eq.id, eq.qualification_type, eq.qualification_number, eq.issuing_state,
         eq.issue_date, eq.expiry_date, eq.document_url, eq.notes, eq.created_at,
         (eq.expiry_date < CURRENT_DATE) AS is_expired,
         (eq.expiry_date - CURRENT_DATE)::int AS days_until_expiry
    FROM public.employee_qualifications eq
    JOIN public.employees e ON e.id = eq.employee_id
   WHERE eq.employee_id = _employee_id
     AND eq.deleted_at IS NULL
     AND e.tenant_id = public.get_user_tenant_id(auth.uid())
   ORDER BY eq.expiry_date ASC;
$$;
GRANT EXECUTE ON FUNCTION public.list_employee_qualifications(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.add_employee_qualification(
  _employee_id uuid,
  _qualification_type qualification_type_enum,
  _qualification_number text DEFAULT NULL,
  _issuing_state text DEFAULT NULL,
  _issue_date date DEFAULT NULL,
  _expiry_date date DEFAULT NULL,
  _notes text DEFAULT NULL
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE _tenant_id uuid; _new_id uuid;
BEGIN
  SELECT tenant_id INTO _tenant_id FROM public.employees WHERE id = _employee_id;
  IF _tenant_id IS NULL THEN RAISE EXCEPTION 'Employee not found'; END IF;
  IF _tenant_id <> public.get_user_tenant_id(auth.uid()) THEN
    RAISE EXCEPTION 'Cross-tenant write not permitted';
  END IF;
  IF _expiry_date IS NULL THEN RAISE EXCEPTION 'Expiry date is required'; END IF;

  UPDATE public.employee_qualifications SET deleted_at = now()
   WHERE employee_id = _employee_id
     AND qualification_type = _qualification_type
     AND deleted_at IS NULL;

  INSERT INTO public.employee_qualifications (
    tenant_id, employee_id, qualification_type, qualification_number,
    issuing_state, issue_date, expiry_date, notes, created_by
  ) VALUES (
    _tenant_id, _employee_id, _qualification_type, _qualification_number,
    _issuing_state, _issue_date, _expiry_date, _notes, auth.uid()
  ) RETURNING id INTO _new_id;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  VALUES (_tenant_id, auth.uid(), 'qualification_added', 'employees', _employee_id,
    jsonb_build_object('qualification_type', _qualification_type, 'expiry_date', _expiry_date));

  RETURN _new_id;
END $$;
GRANT EXECUTE ON FUNCTION public.add_employee_qualification(uuid, qualification_type_enum, text, text, date, date, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.delete_employee_qualification(_qualification_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE _tenant_id uuid;
BEGIN
  SELECT tenant_id INTO _tenant_id FROM public.employee_qualifications WHERE id = _qualification_id;
  IF _tenant_id IS NULL THEN RAISE EXCEPTION 'Qualification not found'; END IF;
  IF _tenant_id <> public.get_user_tenant_id(auth.uid()) THEN
    RAISE EXCEPTION 'Cross-tenant write not permitted';
  END IF;
  UPDATE public.employee_qualifications SET deleted_at = now() WHERE id = _qualification_id;
END $$;
GRANT EXECUTE ON FUNCTION public.delete_employee_qualification(uuid) TO authenticated;

-- 7. Update regulatory trigger to read employee_qualifications + honor grace
CREATE OR REPLACE FUNCTION public.client_shifts_regulatory_check()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  _employee record;
  _has_childcare boolean;
  _has_ndis boolean;
  _has_aged boolean;
  _required qualification_type_enum[];
  _missing text[];
  _expired text[];
  _wwcc_variants qualification_type_enum[] := ARRAY[
    'wwcc_nsw','wwvp_act','blue_card_qld','wwcc_vic','wwcc_sa','wwcc_tas','wwcc_nt','wwcc_wa'
  ]::qualification_type_enum[];
  _has_valid_wwcc boolean;
BEGIN
  IF NEW.regulatory_override IS TRUE THEN RETURN NEW; END IF;
  IF NEW.employee_id IS NULL OR NEW.shift_date IS NULL OR NEW.start_time IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT * INTO _employee FROM public.employees WHERE id = NEW.employee_id;
  IF NOT FOUND THEN RETURN NEW; END IF;

  IF _employee.compliance_grace_until IS NOT NULL
     AND _employee.compliance_grace_until > now() THEN
    RETURN NEW;
  END IF;

  SELECT public.tenant_has_capability(NEW.tenant_id,'care.childcare') INTO _has_childcare;
  SELECT public.tenant_has_capability(NEW.tenant_id,'care.ndis') INTO _has_ndis;
  SELECT public.tenant_has_capability(NEW.tenant_id,'care.aged_care') INTO _has_aged;

  -- Only enforce on care tenants
  IF NOT (COALESCE(_has_childcare,false) OR COALESCE(_has_ndis,false) OR COALESCE(_has_aged,false)) THEN
    RETURN NEW;
  END IF;

  _required := ARRAY['first_aid','police_check']::qualification_type_enum[];
  IF COALESCE(_has_ndis,false) THEN
    _required := _required || ARRAY['ndis_worker_screening']::qualification_type_enum[];
  END IF;
  IF COALESCE(_has_childcare,false) THEN
    _required := _required || ARRAY['mandatory_reporter']::qualification_type_enum[];
  END IF;

  WITH eq AS (
    SELECT qualification_type, expiry_date FROM public.employee_qualifications
     WHERE employee_id = NEW.employee_id AND deleted_at IS NULL
  )
  SELECT
    array_agg(req::text) FILTER (WHERE eq.qualification_type IS NULL),
    array_agg(req::text || ' (expired ' || to_char(eq.expiry_date,'DD Mon YYYY') || ')')
      FILTER (WHERE eq.qualification_type IS NOT NULL AND eq.expiry_date < CURRENT_DATE)
  INTO _missing, _expired
  FROM unnest(_required) AS req
  LEFT JOIN eq ON eq.qualification_type = req;

  -- Childcare: any one valid state WWCC variant
  IF COALESCE(_has_childcare,false) THEN
    SELECT EXISTS(
      SELECT 1 FROM public.employee_qualifications
       WHERE employee_id = NEW.employee_id AND deleted_at IS NULL
         AND qualification_type = ANY(_wwcc_variants)
         AND expiry_date >= CURRENT_DATE
    ) INTO _has_valid_wwcc;
    IF NOT _has_valid_wwcc THEN
      _missing := COALESCE(_missing, ARRAY[]::text[]) || ARRAY['working_with_children_check'];
    END IF;
  END IF;

  IF _missing IS NOT NULL AND array_length(_missing,1) > 0 THEN
    RAISE EXCEPTION USING ERRCODE='check_violation',
      MESSAGE = 'Cannot roster ' || _employee.full_name ||
                ': missing qualifications: ' || array_to_string(_missing, ', '),
      HINT = 'Add the qualifications on the employee profile, or use the override flow with a documented justification.';
  END IF;

  IF _expired IS NOT NULL AND array_length(_expired,1) > 0 THEN
    RAISE EXCEPTION USING ERRCODE='check_violation',
      MESSAGE = 'Cannot roster ' || _employee.full_name ||
                ': expired qualifications: ' || array_to_string(_expired, ', '),
      HINT = 'Renew the expired qualifications, or use the override flow.';
  END IF;

  RETURN NEW;
END $$;

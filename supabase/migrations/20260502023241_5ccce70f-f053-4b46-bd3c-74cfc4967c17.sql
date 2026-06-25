-- 1. Trigger function: enforces regulatory check at DB layer.
CREATE OR REPLACE FUNCTION public.client_shifts_regulatory_check()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _has_childcare boolean;
  _check_result jsonb;
  _shift_start_iso text;
BEGIN
  -- Skip if explicitly overridden (override flow writes its own audit).
  IF NEW.regulatory_override = true THEN
    RETURN NEW;
  END IF;

  -- Skip if tenant doesn't have childcare capability enabled.
  SELECT public.tenant_has_capability(NEW.tenant_id, 'care.childcare')
    INTO _has_childcare;

  IF _has_childcare IS NOT TRUE THEN
    RETURN NEW;
  END IF;

  -- Defensive: if employee or shift start is missing, let other validation handle it.
  IF NEW.employee_id IS NULL OR NEW.shift_date IS NULL OR NEW.start_time IS NULL THEN
    RETURN NEW;
  END IF;

  _shift_start_iso := (NEW.shift_date::text || ' ' || NEW.start_time::text);

  _check_result := public.can_roster_educator(
    NEW.employee_id,
    _shift_start_iso::timestamptz
  );

  IF (_check_result->>'ok')::boolean = false THEN
    RAISE EXCEPTION USING
      ERRCODE = 'check_violation',
      MESSAGE = 'Regulatory hard-block: educator qualifications insufficient for shift',
      DETAIL  = _check_result::text,
      HINT    = 'Use the override flow with a documented justification, or update the educator''s qualifications before rostering this shift.';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.client_shifts_regulatory_check() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.client_shifts_regulatory_check() TO authenticated, service_role;

DROP TRIGGER IF EXISTS trg_client_shifts_regulatory_check ON public.client_shifts;
CREATE TRIGGER trg_client_shifts_regulatory_check
  BEFORE INSERT OR UPDATE OF employee_id, shift_date, start_time, regulatory_override
    ON public.client_shifts
  FOR EACH ROW
  EXECUTE FUNCTION public.client_shifts_regulatory_check();

-- 2. Atomic override RPC: admin-only, justification-enforced.
CREATE OR REPLACE FUNCTION public.create_shift_with_override(
  _shift jsonb,
  _justification text,
  _blocked_reasons jsonb
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _user_id uuid := auth.uid();
  _tenant_id uuid;
  _employee_id uuid;
  _is_admin boolean;
  _shift_id uuid;
BEGIN
  IF _user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  SELECT public.has_role(_user_id, 'company_admin'::app_role)
      OR public.has_role(_user_id, 'platform_admin'::app_role)
    INTO _is_admin;

  IF NOT _is_admin THEN
    RAISE EXCEPTION 'Only company_admin or platform_admin may override the rostering hard-block';
  END IF;

  IF length(coalesce(_justification, '')) < 20 THEN
    RAISE EXCEPTION 'Override justification must be at least 20 characters';
  END IF;

  _tenant_id := (_shift->>'tenant_id')::uuid;
  _employee_id := (_shift->>'employee_id')::uuid;

  -- 1. Regulatory override audit row.
  INSERT INTO public.childcare_rostering_overrides (
    tenant_id, employee_id, shift_start, shift_end,
    blocked_reasons, override_justification, overridden_by
  ) VALUES (
    _tenant_id,
    _employee_id,
    ((_shift->>'shift_date') || 'T' || (_shift->>'start_time'))::timestamptz,
    ((_shift->>'shift_date') || 'T' || (_shift->>'end_time'))::timestamptz,
    _blocked_reasons,
    _justification,
    _user_id
  );

  -- 2. General audit log entry (uses this project's audit_logs columns).
  INSERT INTO public.audit_logs (
    tenant_id, user_id, action, entity_type, new_data
  ) VALUES (
    _tenant_id,
    _user_id,
    'childcare_rostering_override',
    'client_shifts',
    jsonb_build_object(
      'employee_id', _employee_id,
      'shift_start', (_shift->>'shift_date') || 'T' || (_shift->>'start_time'),
      'blocked_reasons', _blocked_reasons,
      'justification', _justification
    )
  );

  -- 3. Insert the shift with regulatory_override = true. Trigger short-circuits.
  INSERT INTO public.client_shifts (
    tenant_id, client_id, employee_id, shift_date, start_time, end_time,
    notes, ndis_support_item_number, unit_price, created_by,
    segment, status, compliance_status, regulatory_override
  ) VALUES (
    _tenant_id,
    (_shift->>'client_id')::uuid,
    _employee_id,
    (_shift->>'shift_date')::date,
    (_shift->>'start_time')::time,
    (_shift->>'end_time')::time,
    _shift->>'notes',
    _shift->>'ndis_support_item_number',
    coalesce((_shift->>'unit_price')::numeric, 0),
    _user_id::text,
    coalesce(_shift->>'segment', 'ndis'),
    'scheduled',
    'pending',
    true
  )
  RETURNING id INTO _shift_id;

  RETURN _shift_id;
END;
$$;

REVOKE ALL ON FUNCTION public.create_shift_with_override(jsonb, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.create_shift_with_override(jsonb, text, jsonb) TO authenticated;
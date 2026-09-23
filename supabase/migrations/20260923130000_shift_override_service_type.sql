-- create_shift_with_override: carry the aged-care service code.
--
-- Pricing/claiming for aged care keys on client_shifts.service_type (sah_price_guide.service_code,
-- see src/lib/automations/agedcare-rate-resolver.ts). The override path inserted the NDIS column
-- only, so an aged-care shift rostered through the hard-block override landed with no service
-- code and could not be priced or claimed. The client (ShiftsTab) already sends service_type.
--
-- Body is the LIVE prod definition (pg_get_functiondef, 2026-09-24) plus the one column — prod
-- carries functions that drift from repo migrations, so this is copied from prod, not from
-- 20260718130000_fix_high_definer_flaws.sql. SECURITY DEFINER is unchanged (existing function).

CREATE OR REPLACE FUNCTION public.create_shift_with_override(_shift jsonb, _justification text, _blocked_reasons jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _user_id uuid := auth.uid();
  _tenant_id uuid;
  _employee_id uuid;
  _client_id uuid;
  _is_admin boolean;
  _shift_id uuid;
BEGIN
  IF _user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  _tenant_id := public.get_user_tenant_id(_user_id);
  IF _tenant_id IS NULL THEN
    RAISE EXCEPTION 'Caller has no tenant';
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

  _employee_id := (_shift->>'employee_id')::uuid;
  _client_id   := (_shift->>'client_id')::uuid;

  IF NOT EXISTS (SELECT 1 FROM public.clients c WHERE c.id = _client_id AND c.tenant_id = _tenant_id) THEN
    RAISE EXCEPTION 'client_id % is not in the caller''s tenant', _client_id;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.employees e WHERE e.id = _employee_id AND e.tenant_id = _tenant_id) THEN
    RAISE EXCEPTION 'employee_id % is not in the caller''s tenant', _employee_id;
  END IF;

  INSERT INTO public.childcare_rostering_overrides (
    tenant_id, employee_id, shift_start, shift_end,
    blocked_reasons, override_justification, overridden_by
  ) VALUES (
    _tenant_id, _employee_id,
    ((_shift->>'shift_date') || 'T' || (_shift->>'start_time'))::timestamptz,
    ((_shift->>'shift_date') || 'T' || (_shift->>'end_time'))::timestamptz,
    _blocked_reasons, _justification, _user_id
  );

  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, new_data)
  VALUES (_tenant_id, _user_id, 'childcare_rostering_override', 'client_shifts',
    jsonb_build_object('employee_id', _employee_id,
      'shift_start', (_shift->>'shift_date') || 'T' || (_shift->>'start_time'),
      'blocked_reasons', _blocked_reasons, 'justification', _justification));

  INSERT INTO public.client_shifts (
    tenant_id, client_id, employee_id, shift_date, start_time, end_time,
    notes, ndis_support_item_number, service_type, unit_price, created_by,
    segment, status, compliance_status, regulatory_override
  ) VALUES (
    _tenant_id, _client_id, _employee_id,
    (_shift->>'shift_date')::date, (_shift->>'start_time')::time, (_shift->>'end_time')::time,
    _shift->>'notes', _shift->>'ndis_support_item_number', _shift->>'service_type',
    coalesce((_shift->>'unit_price')::numeric, 0), _user_id::text,
    coalesce(_shift->>'segment', 'ndis'), 'scheduled', 'pending', true
  )
  RETURNING id INTO _shift_id;

  RETURN _shift_id;
END;
$function$;

-- CSO follow-up: employee-qualification writes were tenant-scoped but not role-gated —
-- any authenticated tenant member could add/delete any employee's qualifications.
-- Add a manager/company_admin/platform_admin gate (screening/qualification records are
-- compliance-critical, §4.1).

CREATE OR REPLACE FUNCTION public.add_employee_qualification(_employee_id uuid, _qualification_type qualification_type_enum, _qualification_number text DEFAULT NULL::text, _issuing_state text DEFAULT NULL::text, _issue_date date DEFAULT NULL::date, _expiry_date date DEFAULT NULL::date, _notes text DEFAULT NULL::text)
 RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE _tenant_id uuid; _new_id uuid;
BEGIN
  IF NOT (public.has_role(auth.uid(),'company_admin'::app_role) OR public.has_role(auth.uid(),'platform_admin'::app_role) OR public.has_role(auth.uid(),'manager'::app_role)) THEN
    RAISE EXCEPTION 'Only managers or admins may modify employee qualifications';
  END IF;
  SELECT tenant_id INTO _tenant_id FROM public.employees WHERE id = _employee_id;
  IF _tenant_id IS NULL THEN RAISE EXCEPTION 'Employee not found'; END IF;
  IF _tenant_id <> public.get_user_tenant_id(auth.uid()) THEN
    RAISE EXCEPTION 'Cross-tenant write not permitted';
  END IF;
  IF _expiry_date IS NULL THEN RAISE EXCEPTION 'Expiry date is required'; END IF;

  UPDATE public.employee_qualifications SET deleted_at = now()
   WHERE employee_id = _employee_id AND qualification_type = _qualification_type AND deleted_at IS NULL;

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
END $function$;

CREATE OR REPLACE FUNCTION public.delete_employee_qualification(_qualification_id uuid)
 RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE _tenant_id uuid;
BEGIN
  IF NOT (public.has_role(auth.uid(),'company_admin'::app_role) OR public.has_role(auth.uid(),'platform_admin'::app_role) OR public.has_role(auth.uid(),'manager'::app_role)) THEN
    RAISE EXCEPTION 'Only managers or admins may modify employee qualifications';
  END IF;
  SELECT tenant_id INTO _tenant_id FROM public.employee_qualifications WHERE id = _qualification_id;
  IF _tenant_id IS NULL THEN RAISE EXCEPTION 'Qualification not found'; END IF;
  IF _tenant_id <> public.get_user_tenant_id(auth.uid()) THEN
    RAISE EXCEPTION 'Cross-tenant write not permitted';
  END IF;
  UPDATE public.employee_qualifications SET deleted_at = now() WHERE id = _qualification_id;
END $function$;

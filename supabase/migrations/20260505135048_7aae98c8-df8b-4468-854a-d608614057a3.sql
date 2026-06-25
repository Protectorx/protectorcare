CREATE OR REPLACE FUNCTION public.set_qualification_document_url(
  _qualification_id uuid,
  _document_url text
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _tenant uuid; _employee uuid; _is_admin boolean; _is_self boolean;
BEGIN
  SELECT e.tenant_id, eq.employee_id INTO _tenant, _employee
    FROM public.employee_qualifications eq
    JOIN public.employees e ON e.id = eq.employee_id
   WHERE eq.id = _qualification_id AND eq.deleted_at IS NULL;
  IF _tenant IS NULL THEN RAISE EXCEPTION 'Qualification not found'; END IF;

  SELECT (_tenant = public.get_user_tenant_id(auth.uid())
          AND EXISTS (SELECT 1 FROM public.user_roles ur
                      WHERE ur.user_id = auth.uid()
                        AND ur.role IN ('company_admin','manager','platform_admin')))
    INTO _is_admin;

  SELECT EXISTS (SELECT 1 FROM public.employees e
                 WHERE e.id = _employee AND e.user_id = auth.uid())
    INTO _is_self;

  IF NOT (_is_admin OR _is_self) THEN
    RAISE EXCEPTION 'Not authorised to set document for this qualification';
  END IF;

  UPDATE public.employee_qualifications
     SET document_url = _document_url, updated_at = now()
   WHERE id = _qualification_id;
END;
$$;
GRANT EXECUTE ON FUNCTION public.set_qualification_document_url(uuid, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.worker_mobile_list_qualifications(_session_token text)
RETURNS TABLE (
  id uuid, qualification_type qualification_type_enum, qualification_number text,
  issuing_state text, issue_date date, expiry_date date, document_url text,
  notes text, created_at timestamptz, is_expired boolean, days_until_expiry int
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE _session record;
BEGIN
  SELECT * INTO _session FROM public.worker_mobile_validate_session(_session_token) LIMIT 1;
  IF _session.session_id IS NULL THEN RAISE EXCEPTION 'Invalid or expired session'; END IF;
  RETURN QUERY
    SELECT eq.id, eq.qualification_type, eq.qualification_number, eq.issuing_state,
           eq.issue_date, eq.expiry_date, eq.document_url, eq.notes, eq.created_at,
           (eq.expiry_date < CURRENT_DATE) AS is_expired,
           (eq.expiry_date - CURRENT_DATE)::int AS days_until_expiry
      FROM public.employee_qualifications eq
     WHERE eq.employee_id = _session.employee_id
       AND eq.deleted_at IS NULL
     ORDER BY eq.expiry_date ASC;
END;
$$;
GRANT EXECUTE ON FUNCTION public.worker_mobile_list_qualifications(text) TO authenticated, anon;

CREATE OR REPLACE FUNCTION public.worker_mobile_set_qualification_document_url(
  _session_token text, _qualification_id uuid, _document_url text
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _session record; _emp uuid;
BEGIN
  SELECT * INTO _session FROM public.worker_mobile_validate_session(_session_token) LIMIT 1;
  IF _session.session_id IS NULL THEN RAISE EXCEPTION 'Invalid or expired session'; END IF;
  SELECT employee_id INTO _emp FROM public.employee_qualifications
   WHERE id = _qualification_id AND deleted_at IS NULL;
  IF _emp IS NULL OR _emp <> _session.employee_id THEN
    RAISE EXCEPTION 'Qualification not found or not yours';
  END IF;
  UPDATE public.employee_qualifications
     SET document_url = _document_url, updated_at = now()
   WHERE id = _qualification_id;
END;
$$;
GRANT EXECUTE ON FUNCTION public.worker_mobile_set_qualification_document_url(text, uuid, text) TO authenticated, anon;

CREATE OR REPLACE FUNCTION public.worker_mobile_get_qualification_meta(
  _session_token text, _qualification_id uuid
) RETURNS TABLE (tenant_id uuid, employee_id uuid, document_url text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE _session record;
BEGIN
  SELECT * INTO _session FROM public.worker_mobile_validate_session(_session_token) LIMIT 1;
  IF _session.session_id IS NULL THEN RAISE EXCEPTION 'Invalid or expired session'; END IF;
  RETURN QUERY
    SELECT _session.tenant_id, eq.employee_id, eq.document_url
      FROM public.employee_qualifications eq
     WHERE eq.id = _qualification_id
       AND eq.employee_id = _session.employee_id
       AND eq.deleted_at IS NULL
     LIMIT 1;
END;
$$;
GRANT EXECUTE ON FUNCTION public.worker_mobile_get_qualification_meta(text, uuid) TO authenticated, anon;
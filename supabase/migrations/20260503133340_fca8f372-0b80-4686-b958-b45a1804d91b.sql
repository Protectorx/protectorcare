CREATE OR REPLACE FUNCTION public.worker_mobile_get_today_shifts(_session_token text)
RETURNS TABLE (
  id uuid, shift_date date, start_time time, end_time time, notes text, status text,
  client_id uuid, client_name text, client_address text
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE _session record;
BEGIN
  SELECT * INTO _session FROM public.worker_mobile_validate_session(_session_token) LIMIT 1;
  IF _session.session_id IS NULL THEN RAISE EXCEPTION 'Invalid or expired session'; END IF;
  RETURN QUERY
  SELECT cs.id, cs.shift_date, cs.start_time, cs.end_time, cs.notes, cs.status,
         c.id, c.name, c.address
  FROM public.client_shifts cs
  LEFT JOIN public.clients c ON c.id = cs.client_id
  WHERE cs.tenant_id = _session.tenant_id
    AND cs.employee_id = _session.employee_id
    AND cs.shift_date = CURRENT_DATE
  ORDER BY cs.start_time ASC;
END; $$;
GRANT EXECUTE ON FUNCTION public.worker_mobile_get_today_shifts(text) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.worker_mobile_get_self(_session_token text)
RETURNS TABLE (employee_id uuid, full_name text, email text, job_position text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE _session record;
BEGIN
  SELECT * INTO _session FROM public.worker_mobile_validate_session(_session_token) LIMIT 1;
  IF _session.session_id IS NULL THEN RAISE EXCEPTION 'Invalid or expired session'; END IF;
  RETURN QUERY
  SELECT e.id, e.full_name, e.email, e."position"
    FROM public.employees e
   WHERE e.id = _session.employee_id AND e.tenant_id = _session.tenant_id
   LIMIT 1;
END; $$;
GRANT EXECUTE ON FUNCTION public.worker_mobile_get_self(text) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.worker_mobile_lookup_by_email(_email text)
RETURNS TABLE (employee_id uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  RETURN QUERY
  SELECT e.id FROM public.employees e
    JOIN public.worker_mobile_credentials wmc ON wmc.employee_id = e.id
   WHERE lower(e.email) = lower(_email)
     AND e.is_active = true AND e.deleted_at IS NULL
   LIMIT 1;
END; $$;
GRANT EXECUTE ON FUNCTION public.worker_mobile_lookup_by_email(text) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.worker_mobile_issue_session(_employee_id uuid, _device_info jsonb DEFAULT NULL)
RETURNS TABLE (session_token text, expires_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  _tenant_id uuid; _session_token text; _hash text;
  _expires_at timestamptz := now() + interval '30 days';
BEGIN
  SELECT tenant_id INTO _tenant_id FROM public.employees
   WHERE id = _employee_id AND is_active = true AND deleted_at IS NULL LIMIT 1;
  IF _tenant_id IS NULL THEN RAISE EXCEPTION 'Employee not found'; END IF;
  _session_token := replace(replace(replace(encode(gen_random_bytes(32),'base64'),'+','-'),'/','_'),'=','');
  _hash := encode(digest(_session_token,'sha256'),'hex');
  INSERT INTO public.worker_mobile_sessions (tenant_id, employee_id, session_token_hash, device_info, expires_at)
  VALUES (_tenant_id, _employee_id, _hash, _device_info, _expires_at);
  RETURN QUERY SELECT _session_token, _expires_at;
END; $$;
REVOKE ALL ON FUNCTION public.worker_mobile_issue_session(uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.worker_mobile_issue_session(uuid, jsonb) TO anon, authenticated;
-- Mobile clock-in/out. The mobile worker app authenticates by session token (no auth.uid),
-- so these validate the token via worker_mobile_validate_session and are anon-executable,
-- mirroring worker_mobile_get_today_shifts. Writes client_attendance (which feeds SCHADS
-- payroll) and advances the shift status. Added to the CI anon-definer allowlist.

CREATE OR REPLACE FUNCTION public.worker_mobile_clock_in(
  _session_token text, _shift_id uuid, _lat double precision DEFAULT NULL, _lng double precision DEFAULT NULL
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
DECLARE _session record; _shift record; _att_id uuid;
BEGIN
  SELECT * INTO _session FROM public.worker_mobile_validate_session(_session_token) LIMIT 1;
  IF _session.session_id IS NULL THEN RAISE EXCEPTION 'Invalid or expired session'; END IF;

  SELECT id, client_id, tenant_id, employee_id INTO _shift
  FROM public.client_shifts
  WHERE id = _shift_id AND tenant_id = _session.tenant_id AND employee_id = _session.employee_id;
  IF _shift.id IS NULL THEN RAISE EXCEPTION 'Shift not found for this worker'; END IF;

  SELECT id INTO _att_id FROM public.client_attendance
   WHERE shift_id = _shift_id AND employee_id = _session.employee_id AND check_out IS NULL
   ORDER BY check_in DESC LIMIT 1;
  IF _att_id IS NOT NULL THEN RETURN _att_id; END IF;

  INSERT INTO public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_in_lat, check_in_lng)
  VALUES (_shift.tenant_id, _shift.client_id, _session.employee_id, _shift_id, now(), _lat, _lng)
  RETURNING id INTO _att_id;

  UPDATE public.client_shifts SET status = 'in_progress', updated_at = now() WHERE id = _shift_id;
  RETURN _att_id;
END; $$;

CREATE OR REPLACE FUNCTION public.worker_mobile_clock_out(
  _session_token text, _shift_id uuid, _lat double precision DEFAULT NULL, _lng double precision DEFAULT NULL, _notes text DEFAULT NULL
) RETURNS numeric
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
DECLARE _session record; _att record; _hours numeric;
BEGIN
  SELECT * INTO _session FROM public.worker_mobile_validate_session(_session_token) LIMIT 1;
  IF _session.session_id IS NULL THEN RAISE EXCEPTION 'Invalid or expired session'; END IF;

  SELECT * INTO _att FROM public.client_attendance
   WHERE shift_id = _shift_id AND employee_id = _session.employee_id AND check_out IS NULL
     AND tenant_id = _session.tenant_id
   ORDER BY check_in DESC LIMIT 1;
  IF _att.id IS NULL THEN RAISE EXCEPTION 'No open attendance to clock out'; END IF;

  _hours := round((EXTRACT(EPOCH FROM (now() - _att.check_in)) / 3600.0)::numeric, 2);

  UPDATE public.client_attendance
     SET check_out = now(), check_out_lat = _lat, check_out_lng = _lng,
         worked_hours = _hours, notes = COALESCE(NULLIF(trim(_notes), ''), notes)
   WHERE id = _att.id;

  UPDATE public.client_shifts
     SET status = 'completed', completed_at = now(),
         notes = CASE WHEN _notes IS NOT NULL AND length(trim(_notes)) > 0
                      THEN COALESCE(notes || E'\n', '') || 'Service note: ' || trim(_notes)
                      ELSE notes END,
         updated_at = now()
   WHERE id = _shift_id AND tenant_id = _session.tenant_id AND employee_id = _session.employee_id;
  RETURN _hours;
END; $$;

REVOKE ALL ON FUNCTION public.worker_mobile_clock_in(text, uuid, double precision, double precision) FROM public;
REVOKE ALL ON FUNCTION public.worker_mobile_clock_out(text, uuid, double precision, double precision, text) FROM public;
GRANT EXECUTE ON FUNCTION public.worker_mobile_clock_in(text, uuid, double precision, double precision) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.worker_mobile_clock_out(text, uuid, double precision, double precision, text) TO anon, authenticated;

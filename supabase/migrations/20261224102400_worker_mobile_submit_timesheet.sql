-- Q08: a phone-app (PIN) worker can submit their weekly timesheet.
--
-- The only way to submit a week was submit_timesheet, which finds the worker from their login (auth.uid() via
-- my_employee_id()). A worker who uses only the phone app signs in with a PIN session (worker_mobile_sessions)
-- and has no login, so their weeks were never submitted: nothing reached Timesheet approvals or the payroll
-- export. The phone app's timesheet screen had no submit action either.
--
--   * _submit_timesheet_for(tenant, employee, week, actor, source): the body of submit_timesheet, unchanged
--     (20261223204100: the span from _timesheet_week_bounds, recorded as counted_from / counted_to; the same
--     checks and audit row), for a given worker. Internal: closed to anon and authenticated.
--   * submit_timesheet: now finds the worker from the login as before and calls it. Same behaviour.
--   * worker_mobile_submit_timesheet(_session_token, _week_start): the phone app's submit. It refuses a
--     subcontractor's worker first (_worker_mobile_space_guard, as the phone's other PRTCAS payroll requests do:
--     their pay is the subcontractor's), then checks the PIN session as every worker_mobile_* function does. The
--     week must start on a Monday and be over, so what is approved is the whole week; nothing in it may still be
--     clocked in, and it must have something to submit. It is refused while one of the week's manual entries is
--     still waiting for a manager: approving it afterwards would add attendance to a week already submitted, and
--     the week's totals would no longer match. Like the other worker_mobile_* functions it is callable by anon,
--     because the phone app has no login: the session token is the credential. The audit row names the worker's
--     login when they have one, and says it came from the phone app.
--   * worker_mobile_add_manual_timesheet: refuses a manual entry for a week already submitted or approved (the
--     other order of the same mismatch), after its space guard; otherwise unchanged.
--   * worker_mobile_get_timesheet_week: also says whether the worker is a subcontractor's, so the phone does not
--     offer them a submit; otherwise unchanged.

CREATE OR REPLACE FUNCTION public._submit_timesheet_for(_tenant_id uuid, _employee_id uuid, _week_start date, _actor uuid, _source text)
RETURNS jsonb LANGUAGE plpgsql SET search_path TO 'public','pg_catalog' AS $$
DECLARE v_hours numeric; v_lines int; v_id uuid; v_status text; v_from timestamptz; v_to timestamptz;
BEGIN
  SELECT b.counted_from, b.counted_to INTO v_from, v_to
    FROM public._timesheet_week_bounds(_tenant_id, _employee_id, _week_start, public.tenant_tz(_tenant_id)) b;
  SELECT COALESCE(sum(worked_hours),0), count(*) INTO v_hours, v_lines
    FROM public.client_attendance
   WHERE employee_id = _employee_id
     AND check_in >= v_from
     AND check_in <  v_to;
  SELECT id, status INTO v_id, v_status FROM public.worker_timesheets
    WHERE tenant_id=_tenant_id AND employee_id=_employee_id AND week_start=_week_start FOR UPDATE;
  IF v_status = 'approved' THEN RAISE EXCEPTION 'already_approved'; END IF;
  IF v_id IS NULL THEN
    INSERT INTO public.worker_timesheets (tenant_id, employee_id, week_start, status, total_hours, line_count, submitted_at, counted_from, counted_to)
      VALUES (_tenant_id, _employee_id, _week_start, 'submitted', v_hours, v_lines, now(), v_from, v_to) RETURNING id INTO v_id;
  ELSE
    UPDATE public.worker_timesheets
      SET status='submitted', total_hours=v_hours, line_count=v_lines, submitted_at=now(),
          reviewed_by=NULL, reviewed_at=NULL, review_note=NULL, updated_at=now(), counted_from=v_from, counted_to=v_to
      WHERE id=v_id;
  END IF;
  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    VALUES (_tenant_id, _actor, 'timesheet_submitted', 'worker_timesheet', v_id,
            jsonb_build_object('week_start',_week_start,'total_hours',v_hours,'line_count',v_lines)
              || CASE WHEN _source IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('source', _source) END);
  RETURN jsonb_build_object('id',v_id,'status','submitted','total_hours',v_hours,'line_count',v_lines);
END; $$;
REVOKE ALL ON FUNCTION public._submit_timesheet_for(uuid, uuid, date, uuid, text) FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.submit_timesheet(_week_start date)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
DECLARE v_emp uuid := public.my_employee_id(); v_tenant uuid := public.get_user_tenant_id(auth.uid());
BEGIN
  IF v_emp IS NULL OR v_tenant IS NULL THEN RAISE EXCEPTION 'not_a_worker'; END IF;
  RETURN public._submit_timesheet_for(v_tenant, v_emp, _week_start, auth.uid(), NULL);
END; $$;
REVOKE ALL ON FUNCTION public.submit_timesheet(date) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.submit_timesheet(date) TO authenticated;

CREATE OR REPLACE FUNCTION public.worker_mobile_submit_timesheet(_session_token text, _week_start date)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
DECLARE _session record; v_today date; v_uid uuid; v_from timestamptz; v_to timestamptz;
BEGIN
  PERFORM public._worker_mobile_space_guard(_session_token);
  SELECT * INTO _session FROM public.worker_mobile_validate_session(_session_token) LIMIT 1;
  IF _session.session_id IS NULL THEN RAISE EXCEPTION 'Invalid or expired session'; END IF;
  IF _week_start IS NULL OR extract(isodow FROM _week_start) <> 1 THEN RAISE EXCEPTION 'invalid_week'; END IF;
  v_today := (now() AT TIME ZONE public.tenant_tz(_session.tenant_id))::date;
  IF _week_start + 7 > v_today THEN RAISE EXCEPTION 'week_not_finished'; END IF;
  IF EXISTS (SELECT 1 FROM public.timesheet_manual_entries m
              WHERE m.employee_id = _session.employee_id AND m.status = 'pending'
                AND m.work_date BETWEEN _week_start AND _week_start + 6) THEN
    RAISE EXCEPTION 'manual_entries_pending';
  END IF;
  SELECT b.counted_from, b.counted_to INTO v_from, v_to
    FROM public._timesheet_week_bounds(_session.tenant_id, _session.employee_id, _week_start, public.tenant_tz(_session.tenant_id)) b;
  IF EXISTS (SELECT 1 FROM public.client_attendance a
              WHERE a.employee_id = _session.employee_id AND a.check_out IS NULL AND a.check_in >= v_from AND a.check_in < v_to) THEN
    RAISE EXCEPTION 'attendance_open';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.client_attendance a
                  WHERE a.employee_id = _session.employee_id AND a.check_out IS NOT NULL AND a.check_in >= v_from AND a.check_in < v_to) THEN
    RAISE EXCEPTION 'nothing_to_submit';
  END IF;
  SELECT e.user_id INTO v_uid FROM public.employees e WHERE e.id = _session.employee_id;
  RETURN public._submit_timesheet_for(_session.tenant_id, _session.employee_id, _week_start, v_uid, 'mobile');
END; $$;
REVOKE ALL ON FUNCTION public.worker_mobile_submit_timesheet(text, date) FROM public;
GRANT EXECUTE ON FUNCTION public.worker_mobile_submit_timesheet(text, date) TO anon, authenticated;

-- The phone's manual entry (the BR-1 space-guard wrapper of 20261002020900): no entry for a week already
-- submitted or approved; then the same body (worker_mobile_add_manual_timesheet__pre_br1).
CREATE OR REPLACE FUNCTION public.worker_mobile_add_manual_timesheet(_session_token text, _work_date date, _start time without time zone, _end time without time zone, _note text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE _session record;
BEGIN
  PERFORM public._worker_mobile_space_guard(_session_token);
  SELECT * INTO _session FROM public.worker_mobile_validate_session(_session_token) LIMIT 1;
  IF _session.session_id IS NOT NULL AND _work_date IS NOT NULL AND EXISTS (
       SELECT 1 FROM public.worker_timesheets t
        WHERE t.tenant_id = _session.tenant_id AND t.employee_id = _session.employee_id
          AND t.week_start = date_trunc('week', _work_date)::date AND t.status IN ('submitted', 'approved')) THEN
    RAISE EXCEPTION 'week_already_submitted';
  END IF;
  RETURN public.worker_mobile_add_manual_timesheet__pre_br1(_session_token, _work_date, _start, _end, _note);
END $function$;
COMMENT ON FUNCTION public.worker_mobile_add_manual_timesheet(text, date, time without time zone, time without time zone, text) IS
  'BR-1: refuses PRTCAS subcontractor-space workers (_worker_mobile_space_guard); Q08: refuses a week already submitted or approved; then calls worker_mobile_add_manual_timesheet__pre_br1.';

-- The phone's week view: its current definition, plus whether the worker is a subcontractor's.
CREATE OR REPLACE FUNCTION public.worker_mobile_get_timesheet_week(_session_token text, _week_start date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare _session record; v_ts record; v_level_ok boolean; v_rate_ok boolean; v_tz text;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  if _week_start is null then raise exception 'invalid_week'; end if;
  v_tz := public.tenant_tz(_session.tenant_id);
  select status, review_note into v_ts from public.worker_timesheets
   where employee_id = _session.employee_id and week_start = _week_start;
  v_level_ok := exists (select 1 from public.schads_worker_mapping m where m.employee_id = _session.employee_id and m.status = 'confirmed');
  v_rate_ok := public._worker_day_rate(_session.employee_id, _week_start) is not null
           and public._worker_day_rate(_session.employee_id, _week_start + 6) is not null;
  return jsonb_build_object(
    'status', coalesce(v_ts.status, 'open'),
    'review_note', v_ts.review_note,
    'verified', v_level_ok and v_rate_ok,
    'space_worker', exists (select 1 from public.employees e where e.id = _session.employee_id and e.subcontractor_entity_id is not null),
    'entries', coalesce((
      select jsonb_agg(e order by e->>'sort' desc) from (
        select jsonb_build_object(
                 'id', a.id, 'kind', 'check_in', 'sort', a.check_in,
                 'work_date', (a.check_in at time zone v_tz)::date, 'client', c.name,
                 'start', (a.check_in at time zone v_tz)::time, 'end', (a.check_out at time zone v_tz)::time,
                 'hours', a.worked_hours, 'ref', case when a.shift_id is not null then public._shift_ref(a.shift_id) end,
                 'status', case when coalesce(v_ts.status, 'open') = 'approved' or a.is_locked then 'approved' else 'pending' end) e
          from public.client_attendance a left join public.clients c on c.id = a.client_id
         where a.employee_id = _session.employee_id and a.check_out is not null
           and (a.check_in at time zone v_tz)::date between _week_start and _week_start + 6
           and not exists (select 1 from public.timesheet_manual_entries m where m.attendance_id = a.id)
        union all
        select jsonb_build_object(
                 'id', m.id, 'kind', 'manual', 'sort', (m.work_date + m.start_time),
                 'work_date', m.work_date, 'client', c.name, 'start', m.start_time, 'end', m.end_time,
                 'hours', m.hours, 'ref', null, 'status', m.status, 'review_note', m.review_note)
          from public.timesheet_manual_entries m left join public.clients c on c.id = m.client_id
         where m.employee_id = _session.employee_id and m.work_date between _week_start and _week_start + 6
      ) x(e)), '[]'::jsonb));
end; $function$;

-- P14 (4 of 4): a timesheet week is the organisation's own week, not a UTC week.
--
-- submit_timesheet counted, and review_timesheet locked on approval, the attendance with
--   check_in >= week_start::timestamptz and check_in < (week_start + 7)::timestamptz.
-- On the hosted database the session time zone is UTC, so for an organisation in Sydney a "week starting Monday"
-- ran from Monday 10:00 or 11:00 local time to the next Monday 10:00 or 11:00: a Monday-morning shift was counted
-- and locked in the PREVIOUS week's timesheet, approved with it, and missing from its own. The nightly
-- auto-approval (run_timesheet_automation, 20260809120000) already locked by the tenant's week
-- (tenant_tz), so the two approval paths locked different rows.
--
-- Both functions now use the tenant's local midnight, as the auto-approval does: week_start::timestamp at time
-- zone tenant_tz(tenant). Nothing else changes (same checks, same audit rows, same grants).
--
-- Existing timesheets keep the totals they were submitted with. A week already approved under the UTC rule whose
-- rows now count differently is reported by the payroll export (P12) as "approved with N h, records now hold M h"
-- and left out of the file, never paid on a guess.

CREATE OR REPLACE FUNCTION public.submit_timesheet(_week_start date)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
DECLARE v_emp uuid := public.my_employee_id(); v_tenant uuid := public.get_user_tenant_id(auth.uid());
        v_hours numeric; v_lines int; v_id uuid; v_status text; v_tz text;
BEGIN
  IF v_emp IS NULL OR v_tenant IS NULL THEN RAISE EXCEPTION 'not_a_worker'; END IF;
  v_tz := public.tenant_tz(v_tenant);
  SELECT COALESCE(sum(worked_hours),0), count(*) INTO v_hours, v_lines
    FROM public.client_attendance
   WHERE employee_id = v_emp
     AND check_in >= (_week_start::timestamp AT TIME ZONE v_tz)
     AND check_in <  ((_week_start + 7)::timestamp AT TIME ZONE v_tz);
  SELECT id, status INTO v_id, v_status FROM public.worker_timesheets
    WHERE tenant_id=v_tenant AND employee_id=v_emp AND week_start=_week_start FOR UPDATE;
  IF v_status = 'approved' THEN RAISE EXCEPTION 'already_approved'; END IF;
  IF v_id IS NULL THEN
    INSERT INTO public.worker_timesheets (tenant_id, employee_id, week_start, status, total_hours, line_count, submitted_at)
      VALUES (v_tenant, v_emp, _week_start, 'submitted', v_hours, v_lines, now()) RETURNING id INTO v_id;
  ELSE
    UPDATE public.worker_timesheets
      SET status='submitted', total_hours=v_hours, line_count=v_lines, submitted_at=now(),
          reviewed_by=NULL, reviewed_at=NULL, review_note=NULL, updated_at=now()
      WHERE id=v_id;
  END IF;
  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    VALUES (v_tenant, auth.uid(), 'timesheet_submitted', 'worker_timesheet', v_id,
            jsonb_build_object('week_start',_week_start,'total_hours',v_hours,'line_count',v_lines));
  RETURN jsonb_build_object('id',v_id,'status','submitted','total_hours',v_hours,'line_count',v_lines);
END; $$;
REVOKE ALL ON FUNCTION public.submit_timesheet(date) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.submit_timesheet(date) TO authenticated;

CREATE OR REPLACE FUNCTION public.review_timesheet(_timesheet_id uuid, _approve boolean, _note text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE v_uid uuid := auth.uid(); r public.worker_timesheets; v_new text; v_locked int := 0; v_tz text;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  SELECT * INTO r FROM public.worker_timesheets WHERE id=_timesheet_id FOR UPDATE;
  IF r.id IS NULL THEN RAISE EXCEPTION 'timesheet_not_found'; END IF;
  IF NOT (public.get_user_tenant_id(v_uid) IS NOT DISTINCT FROM r.tenant_id AND public.is_tenant_staff(v_uid)) THEN
    RAISE EXCEPTION 'not_authorised'; END IF;
  IF r.status <> 'submitted' THEN RAISE EXCEPTION 'not_pending_review'; END IF;
  v_new := CASE WHEN _approve THEN 'approved' ELSE 'rejected' END;
  UPDATE public.worker_timesheets
     SET status=v_new, reviewed_by=v_uid, reviewed_at=now(), review_note=_note, updated_at=now()
   WHERE id=_timesheet_id;
  IF _approve THEN
    v_tz := public.tenant_tz(r.tenant_id);
    UPDATE public.client_attendance
       SET is_locked=true, locked_at=now()
     WHERE tenant_id=r.tenant_id AND employee_id=r.employee_id
       AND check_in >= (r.week_start::timestamp AT TIME ZONE v_tz)
       AND check_in <  ((r.week_start + 7)::timestamp AT TIME ZONE v_tz)
       AND is_locked=false;
    GET DIAGNOSTICS v_locked = ROW_COUNT;
  END IF;
  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    VALUES (r.tenant_id, v_uid, 'timesheet_'||v_new, 'worker_timesheet', _timesheet_id,
            jsonb_build_object('note',_note,'employee_id',r.employee_id,'week_start',r.week_start,'attendance_locked',v_locked));
  RETURN jsonb_build_object('id',_timesheet_id,'status',v_new,'attendance_locked',v_locked);
END; $function$;
REVOKE ALL ON FUNCTION public.review_timesheet(uuid,boolean,text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.review_timesheet(uuid,boolean,text) TO authenticated;

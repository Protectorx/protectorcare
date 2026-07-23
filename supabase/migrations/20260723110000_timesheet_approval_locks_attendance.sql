-- On timesheet approval, lock that week's client_attendance rows so the worker can't alter approved
-- hours after the fact. Staff can still correct (is_tenant_staff bypass). Column add is metadata-only.
ALTER TABLE public.client_attendance
  ADD COLUMN IF NOT EXISTS is_locked boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS locked_at timestamptz;

-- A worker cannot UPDATE a locked attendance row (approved-week hours are frozen to them).
DROP POLICY IF EXISTS worker_locked_readonly ON public.client_attendance;
CREATE POLICY worker_locked_readonly ON public.client_attendance AS RESTRICTIVE FOR UPDATE TO authenticated
  USING (public.is_tenant_staff(auth.uid()) OR public.my_employee_id() IS NULL OR NOT is_locked);

-- review_timesheet: on approve, lock the worker's attendance rows for that week.
CREATE OR REPLACE FUNCTION public.review_timesheet(_timesheet_id uuid, _approve boolean, _note text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
DECLARE v_uid uuid := auth.uid(); r public.worker_timesheets; v_new text; v_locked int := 0;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  SELECT * INTO r FROM public.worker_timesheets WHERE id=_timesheet_id FOR UPDATE;
  IF r.id IS NULL THEN RAISE EXCEPTION 'timesheet_not_found'; END IF;
  IF NOT (public.get_user_tenant_id(v_uid) = r.tenant_id AND public.is_tenant_staff(v_uid)) THEN
    RAISE EXCEPTION 'not_authorised'; END IF;
  IF r.status <> 'submitted' THEN RAISE EXCEPTION 'not_pending_review'; END IF;
  v_new := CASE WHEN _approve THEN 'approved' ELSE 'rejected' END;
  UPDATE public.worker_timesheets
     SET status=v_new, reviewed_by=v_uid, reviewed_at=now(), review_note=_note, updated_at=now()
   WHERE id=_timesheet_id;
  IF _approve THEN
    UPDATE public.client_attendance
       SET is_locked=true, locked_at=now()
     WHERE tenant_id=r.tenant_id AND employee_id=r.employee_id
       AND check_in >= r.week_start::timestamptz AND check_in < (r.week_start + 7)::timestamptz
       AND is_locked=false;
    GET DIAGNOSTICS v_locked = ROW_COUNT;
  END IF;
  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    VALUES (r.tenant_id, v_uid, 'timesheet_'||v_new, 'worker_timesheet', _timesheet_id,
            jsonb_build_object('note',_note,'employee_id',r.employee_id,'week_start',r.week_start,'attendance_locked',v_locked));
  RETURN jsonb_build_object('id',_timesheet_id,'status',v_new,'attendance_locked',v_locked);
END; $$;
REVOKE ALL ON FUNCTION public.review_timesheet(uuid,boolean,text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.review_timesheet(uuid,boolean,text) TO authenticated;

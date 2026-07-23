-- Module 2 — weekly worker timesheets (submit→approve over client_attendance).
-- Header table (one per worker per week) carries the workflow; client_attendance stays the source
-- of truth for hours. READS via worker-scoped RLS; WRITES only via the definer RPCs below, so a
-- worker cannot self-approve (state machine is enforced in the functions).

CREATE TABLE IF NOT EXISTS public.worker_timesheets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  employee_id uuid NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  week_start date NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','submitted','approved','rejected')),
  total_hours numeric NOT NULL DEFAULT 0,
  line_count int NOT NULL DEFAULT 0,
  submitted_at timestamptz,
  reviewed_by uuid,
  reviewed_at timestamptz,
  review_note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS worker_timesheets_uk ON public.worker_timesheets (tenant_id, employee_id, week_start);
CREATE INDEX IF NOT EXISTS worker_timesheets_review_idx ON public.worker_timesheets (tenant_id, status) WHERE status='submitted';
ALTER TABLE public.worker_timesheets ENABLE ROW LEVEL SECURITY;

-- READ only: staff see all in-tenant, workers see own. No write policy → direct writes denied for
-- everyone (workers + staff); all mutations go through the RPCs (or service role).
CREATE POLICY wt_read ON public.worker_timesheets FOR SELECT TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()));
CREATE POLICY worker_self_scope ON public.worker_timesheets AS RESTRICTIVE FOR SELECT TO authenticated
  USING (public.is_tenant_staff(auth.uid()) OR public.my_employee_id() IS NULL OR employee_id = public.my_employee_id());

-- Worker submits their week: aggregate client_attendance, upsert the header to 'submitted'. Audit-logged.
CREATE OR REPLACE FUNCTION public.submit_timesheet(_week_start date)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
DECLARE v_emp uuid := public.my_employee_id(); v_tenant uuid := public.get_user_tenant_id(auth.uid());
        v_hours numeric; v_lines int; v_id uuid; v_status text;
BEGIN
  IF v_emp IS NULL OR v_tenant IS NULL THEN RAISE EXCEPTION 'not_a_worker'; END IF;
  SELECT COALESCE(sum(worked_hours),0), count(*) INTO v_hours, v_lines
    FROM public.client_attendance
   WHERE employee_id = v_emp
     AND check_in >= _week_start::timestamptz
     AND check_in <  (_week_start + 7)::timestamptz;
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

-- Staff approve/reject a submitted timesheet. Audit-logged. Only staff, only when 'submitted'.
CREATE OR REPLACE FUNCTION public.review_timesheet(_timesheet_id uuid, _approve boolean, _note text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
DECLARE v_uid uuid := auth.uid(); r public.worker_timesheets; v_new text;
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
  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    VALUES (r.tenant_id, v_uid, 'timesheet_'||v_new, 'worker_timesheet', _timesheet_id,
            jsonb_build_object('note',_note,'employee_id',r.employee_id,'week_start',r.week_start));
  RETURN jsonb_build_object('id',_timesheet_id,'status',v_new);
END; $$;
REVOKE ALL ON FUNCTION public.review_timesheet(uuid,boolean,text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.review_timesheet(uuid,boolean,text) TO authenticated;

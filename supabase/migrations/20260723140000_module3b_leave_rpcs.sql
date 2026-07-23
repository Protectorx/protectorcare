-- Module 3 Part B — leave request→approve. Worker requests via RPC; staff review via RPC; both
-- audit-logged. A restrictive policy blocks a worker from writing status='approved' (self-approval),
-- while leaving the back-office (staff) leave management (direct writes) working.

-- Worker submits a leave request (pending).
CREATE OR REPLACE FUNCTION public.request_leave(_type text, _start date, _end date, _reason text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
DECLARE v_emp uuid := public.my_employee_id(); v_tenant uuid := public.get_user_tenant_id(auth.uid()); v_id uuid;
BEGIN
  IF v_emp IS NULL OR v_tenant IS NULL THEN RAISE EXCEPTION 'not_a_worker'; END IF;
  IF _start IS NULL OR _end IS NULL OR _end < _start THEN RAISE EXCEPTION 'invalid_dates'; END IF;
  INSERT INTO public.leave_requests (tenant_id, employee_id, type, status, start_date, end_date, reason)
    VALUES (v_tenant, v_emp, _type::public.leave_type, 'pending', _start, _end, _reason)
    RETURNING id INTO v_id;
  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    VALUES (v_tenant, auth.uid(), 'leave_requested', 'leave_request', v_id,
            jsonb_build_object('type',_type,'start',_start,'end',_end));
  RETURN jsonb_build_object('id', v_id, 'status', 'pending');
END; $$;
REVOKE ALL ON FUNCTION public.request_leave(text,date,date,text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.request_leave(text,date,date,text) TO authenticated;

-- Staff approve/reject a pending leave request.
CREATE OR REPLACE FUNCTION public.review_leave(_leave_id uuid, _approve boolean, _note text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
DECLARE v_uid uuid := auth.uid(); r public.leave_requests; v_new text;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  SELECT * INTO r FROM public.leave_requests WHERE id=_leave_id FOR UPDATE;
  IF r.id IS NULL THEN RAISE EXCEPTION 'leave_not_found'; END IF;
  IF NOT (public.get_user_tenant_id(v_uid) = r.tenant_id AND public.is_tenant_staff(v_uid)) THEN
    RAISE EXCEPTION 'not_authorised'; END IF;
  IF r.status <> 'pending' THEN RAISE EXCEPTION 'not_pending'; END IF;
  v_new := CASE WHEN _approve THEN 'approved' ELSE 'rejected' END;
  UPDATE public.leave_requests
     SET status = v_new::public.leave_status, reviewed_by = v_uid, updated_at = now()
   WHERE id = _leave_id;
  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    VALUES (r.tenant_id, v_uid, 'leave_'||v_new, 'leave_request', _leave_id,
            jsonb_build_object('note',_note,'employee_id',r.employee_id,'type',r.type,'start',r.start_date,'end',r.end_date));
  RETURN jsonb_build_object('id',_leave_id,'status',v_new);
END; $$;
REVOKE ALL ON FUNCTION public.review_leave(uuid,boolean,text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.review_leave(uuid,boolean,text) TO authenticated;

-- A worker cannot write an approved status (self-approval) — only staff can. Back-office staff
-- writes (is_tenant_staff) and non-worker principals are unaffected; the RPC is the worker path.
DROP POLICY IF EXISTS leave_no_self_approve ON public.leave_requests;
CREATE POLICY leave_no_self_approve ON public.leave_requests AS RESTRICTIVE FOR ALL TO authenticated
  USING (true)
  WITH CHECK (public.is_tenant_staff(auth.uid()) OR public.my_employee_id() IS NULL OR status <> 'approved');

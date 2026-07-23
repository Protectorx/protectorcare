-- Module 3 Part A — worker unavailability (recurring day-of-week OR one-off date range, optional
-- time window). Worker-managed (own CRUD incl. delete — it's a scheduling preference, not an audit
-- record). Staff see all in-tenant. Rostering reads it to flag conflicts. day_of_week: 0=Sunday
-- (matches JS getDay / SQL extract(dow), which the allocation engine already uses).

CREATE TABLE IF NOT EXISTS public.worker_unavailability (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  employee_id uuid NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  is_recurring boolean NOT NULL DEFAULT false,
  day_of_week int CHECK (day_of_week BETWEEN 0 AND 6),   -- recurring
  start_date date,                                        -- one-off
  end_date date,
  start_time time,                                        -- optional; null = all day
  end_time time,
  reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT wu_shape CHECK (
    (is_recurring AND day_of_week IS NOT NULL)
    OR (NOT is_recurring AND start_date IS NOT NULL)
  )
);
CREATE INDEX IF NOT EXISTS worker_unavailability_emp_idx ON public.worker_unavailability (tenant_id, employee_id);
ALTER TABLE public.worker_unavailability ENABLE ROW LEVEL SECURITY;

-- Staff manage all in-tenant; workers manage their own (incl. delete — no delete-block here).
CREATE POLICY wu_tenant ON public.worker_unavailability FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));
CREATE POLICY worker_self_scope ON public.worker_unavailability AS RESTRICTIVE FOR ALL TO authenticated
  USING      (public.is_tenant_staff(auth.uid()) OR public.my_employee_id() IS NULL OR employee_id = public.my_employee_id())
  WITH CHECK (public.is_tenant_staff(auth.uid()) OR public.my_employee_id() IS NULL OR employee_id = public.my_employee_id());

-- Single conflict check for the assign-time warning: is this worker unavailable or on approved leave
-- for the given date/time? Staff-gated, tenant-scoped.
CREATE OR REPLACE FUNCTION public.worker_roster_conflicts(_employee_id uuid, _date date, _start time DEFAULT NULL, _end time DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
DECLARE v_unavail boolean := false; v_onleave boolean := false; v_dow int := extract(dow from _date)::int;
BEGIN
  IF NOT public.is_tenant_staff(auth.uid())
     OR NOT EXISTS (SELECT 1 FROM public.employees e WHERE e.id=_employee_id AND e.tenant_id=public.get_user_tenant_id(auth.uid()))
  THEN RETURN jsonb_build_object('unavailable', false, 'on_leave', false); END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.worker_unavailability u
     WHERE u.employee_id = _employee_id
       AND ( (u.is_recurring AND u.day_of_week = v_dow)
             OR (NOT u.is_recurring AND _date BETWEEN u.start_date AND COALESCE(u.end_date, u.start_date)) )
       AND ( u.start_time IS NULL OR u.end_time IS NULL OR _start IS NULL OR _end IS NULL
             OR (_start < u.end_time AND _end > u.start_time) )
  ) INTO v_unavail;

  SELECT EXISTS (
    SELECT 1 FROM public.leave_requests l
     WHERE l.employee_id = _employee_id AND l.status = 'approved'
       AND _date BETWEEN l.start_date AND l.end_date
  ) INTO v_onleave;

  RETURN jsonb_build_object('unavailable', v_unavail, 'on_leave', v_onleave);
END; $$;
REVOKE ALL ON FUNCTION public.worker_roster_conflicts(uuid,date,time,time) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.worker_roster_conflicts(uuid,date,time,time) TO authenticated;

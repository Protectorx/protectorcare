-- Timesheet automation: (A) chase workers who haven't submitted a timesheet for a
-- worked week, and (B) OPT-IN tolerance auto-approval — approve a submitted timesheet
-- automatically when the worker's actual attendance hours match what they were rostered
-- (client_shifts) within tolerance, and flag the rest for a manager. Reduces the manual
-- "chase + approve one-by-one" load. In-app notifications (no email dependency). Daily cron.
--
-- Model facts this relies on:
--   • worker_timesheets: weekly header, Monday-based week_start, status draft→submitted→
--     approved/rejected, total_hours = SUM(client_attendance.worked_hours) for the week
--     (set by submit_timesheet). So the meaningful reconciliation is actual-attendance vs
--     ROSTERED client_shifts hours — not attendance vs attendance.
--   • Auto-approval replicates review_timesheet's approve path (that RPC needs auth.uid(),
--     which is null under cron): set status=approved + lock that week's attendance + audit.
--   • Auto-approval is per-tenant OPT-IN (tenant_settings.settings->>'timesheet_auto_approve'
--     = 'true'); default OFF, so no tenant gets automated pay-approval without enabling it.

CREATE TABLE IF NOT EXISTS public.timesheet_automation_log (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL,
  employee_id uuid NOT NULL,
  week_start  date NOT NULL,
  kind        text NOT NULL,   -- 'chase' | 'auto_approved' | 'variance_flag'
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (employee_id, week_start, kind)
);
ALTER TABLE public.timesheet_automation_log ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS timesheet_automation_log_read ON public.timesheet_automation_log;
CREATE POLICY timesheet_automation_log_read ON public.timesheet_automation_log FOR SELECT TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()));

CREATE OR REPLACE FUNCTION public.run_timesheet_automation()
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog'
AS $$
DECLARE
  v_week date := (date_trunc('week', current_date) - interval '7 days')::date;  -- last completed Mon-week
  v_chased int := 0; v_approved int := 0; v_flagged int := 0;
  rec record; mgr record;
  v_rostered numeric; v_tol numeric; v_auto boolean;
BEGIN
  -- ── PART A: chase unsubmitted timesheets for the last completed week ──
  FOR rec IN
    SELECT DISTINCT cs.tenant_id, cs.employee_id, e.user_id, e.full_name
    FROM public.client_shifts cs
    JOIN public.employees e ON e.id = cs.employee_id
    WHERE cs.status = 'completed'
      AND cs.shift_date >= v_week AND cs.shift_date < v_week + 7
      AND NOT EXISTS (
        SELECT 1 FROM public.worker_timesheets wt
        WHERE wt.employee_id = cs.employee_id AND wt.week_start = v_week
          AND wt.status IN ('submitted','approved')
      )
  LOOP
    IF EXISTS (SELECT 1 FROM public.timesheet_automation_log
               WHERE employee_id=rec.employee_id AND week_start=v_week AND kind='chase') THEN
      CONTINUE;
    END IF;
    IF rec.user_id IS NOT NULL THEN
      INSERT INTO public.notifications (tenant_id, user_id, title, message, type, is_read, link)
      VALUES (rec.tenant_id, rec.user_id, 'Timesheet due',
        'Your timesheet for the week of '||to_char(v_week,'DD Mon')||' hasn''t been submitted yet. Please review your shifts and submit it for approval.',
        'timesheet', false, '/worker');
      v_chased := v_chased + 1;
    END IF;
    FOR mgr IN
      SELECT DISTINCT ur.user_id FROM public.user_roles ur JOIN public.profiles pr ON pr.id=ur.user_id
      WHERE pr.tenant_id=rec.tenant_id AND ur.role IN ('manager'::app_role,'company_admin'::app_role)
    LOOP
      INSERT INTO public.notifications (tenant_id, user_id, title, message, type, is_read, link)
      VALUES (rec.tenant_id, mgr.user_id, 'Timesheet outstanding',
        COALESCE(rec.full_name,'A worker')||' hasn''t submitted their timesheet for the week of '||to_char(v_week,'DD Mon')||'.',
        'timesheet', false, '/timesheets');
    END LOOP;
    INSERT INTO public.timesheet_automation_log (tenant_id, employee_id, week_start, kind)
      VALUES (rec.tenant_id, rec.employee_id, v_week, 'chase');
  END LOOP;

  -- ── PART B: tolerance auto-approval / variance flag (opt-in per tenant) ──
  FOR rec IN
    SELECT wt.id, wt.tenant_id, wt.employee_id, wt.week_start, wt.total_hours, e.full_name
    FROM public.worker_timesheets wt
    JOIN public.employees e ON e.id = wt.employee_id
    WHERE wt.status = 'submitted'
  LOOP
    SELECT COALESCE((ts.settings->>'timesheet_auto_approve')::boolean, false),
           COALESCE(NULLIF(ts.settings->>'timesheet_tolerance_hours','')::numeric, 0.5)
      INTO v_auto, v_tol
      FROM public.tenant_settings ts WHERE ts.tenant_id = rec.tenant_id;
    IF NOT COALESCE(v_auto, false) THEN CONTINUE; END IF;
    IF v_tol IS NULL THEN v_tol := 0.5; END IF;

    -- rostered hours for the week (handle overnight shifts where end < start)
    SELECT COALESCE(SUM(
      CASE WHEN cs.end_time >= cs.start_time
           THEN EXTRACT(epoch FROM (cs.end_time - cs.start_time))/3600.0
           ELSE EXTRACT(epoch FROM (cs.end_time - cs.start_time + interval '24 hours'))/3600.0 END
    ),0) INTO v_rostered
      FROM public.client_shifts cs
      WHERE cs.tenant_id=rec.tenant_id AND cs.employee_id=rec.employee_id AND cs.status='completed'
        AND cs.shift_date >= rec.week_start AND cs.shift_date < rec.week_start + 7;

    IF v_rostered > 0 AND abs(COALESCE(rec.total_hours,0) - v_rostered) <= GREATEST(v_tol, v_rostered*0.02) THEN
      -- Auto-approve (mirror review_timesheet's approve leg; auth.uid() is null under cron)
      UPDATE public.worker_timesheets
        SET status='approved', reviewed_at=now(),
            review_note='Auto-approved: attendance matched roster within tolerance', updated_at=now()
        WHERE id=rec.id AND status='submitted';
      UPDATE public.client_attendance
        SET is_locked=true, locked_at=now()
        WHERE tenant_id=rec.tenant_id AND employee_id=rec.employee_id
          AND check_in >= rec.week_start::timestamptz AND check_in < (rec.week_start + 7)::timestamptz
          AND is_locked=false;
      INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
        VALUES (rec.tenant_id, NULL, 'timesheet_approved', 'worker_timesheet', rec.id,
          jsonb_build_object('auto',true,'employee_id',rec.employee_id,'week_start',rec.week_start,
                             'submitted_hours',rec.total_hours,'rostered_hours',v_rostered));
      INSERT INTO public.timesheet_automation_log (tenant_id, employee_id, week_start, kind)
        VALUES (rec.tenant_id, rec.employee_id, rec.week_start, 'auto_approved') ON CONFLICT DO NOTHING;
      v_approved := v_approved + 1;
    ELSE
      -- Variance too large (or no roster to match) → flag managers once for manual review
      IF NOT EXISTS (SELECT 1 FROM public.timesheet_automation_log
                     WHERE employee_id=rec.employee_id AND week_start=rec.week_start AND kind='variance_flag') THEN
        FOR mgr IN
          SELECT DISTINCT ur.user_id FROM public.user_roles ur JOIN public.profiles pr ON pr.id=ur.user_id
          WHERE pr.tenant_id=rec.tenant_id AND ur.role IN ('manager'::app_role,'company_admin'::app_role)
        LOOP
          INSERT INTO public.notifications (tenant_id, user_id, title, message, type, is_read, link)
          VALUES (rec.tenant_id, mgr.user_id, 'Timesheet needs review',
            COALESCE(rec.full_name,'A worker')||'''s timesheet for the week of '||to_char(rec.week_start,'DD Mon')||
              ' ('||round(COALESCE(rec.total_hours,0),2)||'h worked vs '||round(v_rostered,2)||'h rostered) needs manual review.',
            'timesheet', false, '/timesheets');
        END LOOP;
        INSERT INTO public.timesheet_automation_log (tenant_id, employee_id, week_start, kind)
          VALUES (rec.tenant_id, rec.employee_id, rec.week_start, 'variance_flag') ON CONFLICT DO NOTHING;
        v_flagged := v_flagged + 1;
      END IF;
    END IF;
  END LOOP;

  RETURN jsonb_build_object('chased',v_chased,'auto_approved',v_approved,'flagged',v_flagged,
                            'week',v_week,'run_at',now());
END; $$;
-- Internal only (cron/service-role); writes cross-tenant notifications + approvals.
REVOKE ALL ON FUNCTION public.run_timesheet_automation() FROM PUBLIC, anon, authenticated;

-- Daily at 07:00 UTC.
SELECT cron.schedule('run-timesheet-automation', '0 7 * * *', 'SELECT public.run_timesheet_automation();');

-- Roster-gap fill suggester. Unfilled future shifts (client_shifts.status='scheduled'
-- with employee_id NULL) are spotted by hand today. This daily cron finds them and, for
-- each, lists the workers who could actually cover it — active + onboarding-approved, not
-- marked unavailable (worker_unavailability: date-range OR recurring day-of-week, with time
-- overlap), and not already rostered on an overlapping shift — and notifies managers. It
-- SUGGESTS (care suitability/consent means a human assigns); it never auto-assigns. Re-nudges
-- daily until filled. In-app notifications; idempotent per (shift, day).
--
-- Conventions verified against the app: worker_unavailability.day_of_week is 0=Sun..6=Sat
-- (JS getDay), matching extract(dow); onboarding_status enum, 'approved' = cleared to work.

CREATE TABLE IF NOT EXISTS public.roster_fill_log (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL,
  shift_id     uuid NOT NULL,
  suggested_on date NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (shift_id, suggested_on)
);
ALTER TABLE public.roster_fill_log ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS roster_fill_log_read ON public.roster_fill_log;
CREATE POLICY roster_fill_log_read ON public.roster_fill_log FOR SELECT TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()));

CREATE OR REPLACE FUNCTION public.suggest_roster_fills()
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog'
AS $$
DECLARE
  rec record; mgr record;
  v_all text[]; v_count int; v_names text;
  v_gaps int := 0; v_suggested int := 0;
BEGIN
  FOR rec IN
    SELECT cs.id, cs.tenant_id, cs.shift_date, cs.start_time, cs.end_time, c.name AS client_name
    FROM public.client_shifts cs
    LEFT JOIN public.clients c ON c.id = cs.client_id
    WHERE cs.status = 'scheduled' AND cs.employee_id IS NULL
      AND cs.shift_date >= current_date AND cs.shift_date < current_date + 14
  LOOP
    v_gaps := v_gaps + 1;
    IF EXISTS (SELECT 1 FROM public.roster_fill_log WHERE shift_id=rec.id AND suggested_on=current_date) THEN
      CONTINUE;
    END IF;

    -- Workers who could cover this shift.
    SELECT array_agg(e.full_name ORDER BY e.full_name) INTO v_all
    FROM public.employees e
    WHERE e.tenant_id = rec.tenant_id AND e.is_active = true AND e.onboarding_status = 'approved'
      AND NOT EXISTS (   -- not marked unavailable (date-range or recurring), honouring time bounds
        SELECT 1 FROM public.worker_unavailability wu
        WHERE wu.employee_id = e.id
          AND (
            (wu.is_recurring AND wu.day_of_week = extract(dow FROM rec.shift_date)::int)
            OR (NOT wu.is_recurring AND rec.shift_date BETWEEN wu.start_date AND COALESCE(wu.end_date, wu.start_date))
          )
          AND (
            wu.start_time IS NULL OR wu.end_time IS NULL OR rec.start_time IS NULL OR rec.end_time IS NULL
            OR (wu.start_time < rec.end_time AND wu.end_time > rec.start_time)
          )
      )
      AND NOT EXISTS (   -- not already rostered on an overlapping shift that day
        SELECT 1 FROM public.client_shifts cs2
        WHERE cs2.employee_id = e.id AND cs2.shift_date = rec.shift_date AND cs2.id <> rec.id
          AND cs2.status IN ('scheduled','completed')
          AND (rec.start_time IS NULL OR rec.end_time IS NULL
               OR (cs2.start_time < rec.end_time AND cs2.end_time > rec.start_time))
      );

    v_count := COALESCE(array_length(v_all, 1), 0);
    v_names := array_to_string(v_all[1:5], ', ');
    IF v_count > 5 THEN v_names := v_names || ' and ' || (v_count - 5) || ' more'; END IF;

    FOR mgr IN
      SELECT DISTINCT ur.user_id FROM public.user_roles ur JOIN public.profiles pr ON pr.id=ur.user_id
      WHERE pr.tenant_id=rec.tenant_id AND ur.role IN ('manager'::app_role,'company_admin'::app_role)
    LOOP
      INSERT INTO public.notifications (tenant_id, user_id, title, message, type, is_read, link)
      VALUES (rec.tenant_id, mgr.user_id,
        CASE WHEN v_count > 0 THEN 'Unfilled shift — workers available' ELSE 'Unfilled shift — no cover found' END,
        'Shift'||COALESCE(' for '||rec.client_name,'')||' on '||to_char(rec.shift_date,'DD Mon')||
          COALESCE(' at '||to_char(rec.start_time,'HH24:MI'),'')||' has no worker assigned. '||
          CASE WHEN v_count > 0 THEN v_count||' available to cover: '||v_names||'.'
               ELSE 'No available compliant workers found — please arrange cover.' END,
        CASE WHEN v_count > 0 THEN 'warning' ELSE 'error' END,
        false, '/planning');
    END LOOP;

    INSERT INTO public.roster_fill_log (tenant_id, shift_id, suggested_on)
      VALUES (rec.tenant_id, rec.id, current_date) ON CONFLICT DO NOTHING;
    v_suggested := v_suggested + 1;
  END LOOP;

  RETURN jsonb_build_object('gaps', v_gaps, 'suggested', v_suggested, 'run_at', now());
END; $$;
-- Internal only (cron/service-role); writes cross-tenant notifications.
REVOKE ALL ON FUNCTION public.suggest_roster_fills() FROM PUBLIC, anon, authenticated;

-- Daily at 08:15 UTC.
SELECT cron.schedule('suggest-roster-fills', '15 8 * * *', 'SELECT public.suggest_roster_fills();');

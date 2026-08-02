-- Proactive care alerts (reduce admin chasing): reassessment reminders as a plan nears its end, and
-- budget burn-rate alerts when funding is projected to run out before the plan ends. Posts IN-APP
-- notifications (no email dependency). Idempotent via care_alert_log (one alert per plan+type+threshold),
-- run daily by pg_cron. Uses data that already exists (care_plans + funding_buckets).

CREATE TABLE IF NOT EXISTS public.care_alert_log (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL,
  care_plan_id uuid NOT NULL,
  alert_type   text NOT NULL,   -- 'plan_expiry' | 'budget_burn'
  threshold    text NOT NULL,   -- '60d' | '30d' | 'overdue' | 'budget'
  notified_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (care_plan_id, alert_type, threshold)
);
ALTER TABLE public.care_alert_log ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS care_alert_log_read ON public.care_alert_log;
CREATE POLICY care_alert_log_read ON public.care_alert_log FOR SELECT TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()));

CREATE OR REPLACE FUNCTION public.generate_care_alerts()
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog'
AS $$
DECLARE
  cp record; mgr record;
  v_days_left int; v_threshold text; v_alerts int := 0;
  v_alloc numeric; v_used numeric; v_days_total int; v_days_elapsed int; v_daily numeric; v_exhaust date;
BEGIN
  -- ── Plan expiry / reassessment reminders (60d, 30d, overdue) ──
  FOR cp IN
    SELECT p.id, p.tenant_id, p.client_id, p.plan_end_date, c.name AS client_name, c.user_id AS client_user
    FROM public.care_plans p JOIN public.clients c ON c.id = p.client_id
    WHERE p.status='active' AND p.plan_end_date IS NOT NULL
      AND p.plan_end_date <= current_date + 60
  LOOP
    v_days_left := cp.plan_end_date - current_date;
    v_threshold := CASE WHEN v_days_left <= 0 THEN 'overdue'
                        WHEN v_days_left <= 30 THEN '30d'
                        ELSE '60d' END;
    IF EXISTS (SELECT 1 FROM public.care_alert_log WHERE care_plan_id=cp.id AND alert_type='plan_expiry' AND threshold=v_threshold) THEN
      CONTINUE;
    END IF;
    FOR mgr IN
      SELECT DISTINCT ur.user_id FROM public.user_roles ur JOIN public.profiles pr ON pr.id=ur.user_id
      WHERE pr.tenant_id = cp.tenant_id AND ur.role IN ('manager'::app_role,'company_admin'::app_role)
    LOOP
      INSERT INTO public.notifications (tenant_id, user_id, title, message, type, is_read, link)
      VALUES (cp.tenant_id, mgr.user_id,
        CASE WHEN v_threshold='overdue' THEN 'Plan review overdue' ELSE 'Plan review due soon' END,
        COALESCE(cp.client_name,'A participant') ||
          CASE WHEN v_days_left <= 0 THEN '''s plan ended on '||to_char(cp.plan_end_date,'DD Mon YYYY')||' — reassessment is overdue.'
               ELSE '''s plan ends on '||to_char(cp.plan_end_date,'DD Mon YYYY')||' ('||v_days_left||' days). Start their reassessment.' END,
        'plan_review', false, '/client-management');
      v_alerts := v_alerts + 1;
    END LOOP;
    IF cp.client_user IS NOT NULL THEN
      INSERT INTO public.notifications (tenant_id, user_id, title, message, type, is_read, link)
      VALUES (cp.tenant_id, cp.client_user, 'Your plan review is coming up',
        'Your plan ends on '||to_char(cp.plan_end_date,'DD Mon YYYY')||'. We can help you prepare — you can apply for a reassessment anytime.',
        'plan_review', false, '/request-plan-review');
      v_alerts := v_alerts + 1;
    END IF;
    INSERT INTO public.care_alert_log (tenant_id, care_plan_id, alert_type, threshold)
      VALUES (cp.tenant_id, cp.id, 'plan_expiry', v_threshold);
  END LOOP;

  -- ── Budget burn-rate alerts (funding projected to run out >14 days before plan end) ──
  FOR cp IN
    SELECT p.id, p.tenant_id, p.plan_start_date, p.plan_end_date, c.name AS client_name,
           COALESCE(sum(fb.allocated_amount),0) AS alloc,
           COALESCE(sum(fb.spent_amount),0) + COALESCE(sum(fb.committed_amount),0) AS used
    FROM public.care_plans p JOIN public.clients c ON c.id=p.client_id
    LEFT JOIN public.funding_buckets fb ON fb.care_plan_id=p.id AND fb.is_active
    WHERE p.status='active' AND p.plan_start_date IS NOT NULL AND p.plan_end_date IS NOT NULL
      AND p.plan_end_date > current_date
    GROUP BY p.id, p.tenant_id, p.plan_start_date, p.plan_end_date, c.name
  LOOP
    v_alloc := cp.alloc; v_used := cp.used;
    v_days_total := cp.plan_end_date - cp.plan_start_date;
    v_days_elapsed := current_date - cp.plan_start_date;
    IF v_alloc <= 0 OR v_used <= 0 OR v_days_elapsed < 14 OR v_days_total <= 0 THEN CONTINUE; END IF;
    v_daily := v_used / v_days_elapsed;
    IF v_daily <= 0 THEN CONTINUE; END IF;
    v_exhaust := cp.plan_start_date + floor(v_alloc / v_daily)::int;
    IF v_exhaust < cp.plan_end_date - 14 THEN
      IF EXISTS (SELECT 1 FROM public.care_alert_log WHERE care_plan_id=cp.id AND alert_type='budget_burn' AND threshold='budget') THEN
        CONTINUE;
      END IF;
      FOR mgr IN
        SELECT DISTINCT ur.user_id FROM public.user_roles ur JOIN public.profiles pr ON pr.id=ur.user_id
        WHERE pr.tenant_id=cp.tenant_id AND ur.role IN ('manager'::app_role,'company_admin'::app_role)
      LOOP
        INSERT INTO public.notifications (tenant_id, user_id, title, message, type, is_read, link)
        VALUES (cp.tenant_id, mgr.user_id, 'Funding running low',
          COALESCE(cp.client_name,'A participant')||'''s funding is on track to run out around '||to_char(v_exhaust,'DD Mon YYYY')||
            ', before their plan ends '||to_char(cp.plan_end_date,'DD Mon YYYY')||'. Review spend or plan a reassessment.',
          'budget_alert', false, '/client-management');
        v_alerts := v_alerts + 1;
      END LOOP;
      INSERT INTO public.care_alert_log (tenant_id, care_plan_id, alert_type, threshold)
        VALUES (cp.tenant_id, cp.id, 'budget_burn', 'budget');
    END IF;
  END LOOP;

  RETURN jsonb_build_object('alerts_created', v_alerts, 'run_at', now());
END; $$;
-- Internal only (cron/service-role); writes cross-tenant notifications.
REVOKE ALL ON FUNCTION public.generate_care_alerts() FROM PUBLIC, anon, authenticated;

SELECT cron.schedule('generate-care-alerts', '0 6 * * *', 'SELECT public.generate_care_alerts();');

-- Hygiene: archive system_events older than 30 days weekly (keeps the live event table lean; the
-- built-in archive_old_events() moves them to system_events_archive — no data loss).
SELECT cron.schedule('archive-old-system-events', '0 3 * * 0', 'SELECT public.archive_old_events();');

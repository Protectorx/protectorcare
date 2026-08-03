-- Regulatory notification deadline escalation. Reportable incidents auto-create a
-- regulatory_notifications row (route_incident_to_regulator) with a statutory due_at
-- (24h for priority-1, 7d NDIS/childcare or 30d aged-care for priority-2) and notify
-- managers ONCE. Nothing then chases the deadline — a human tracks the clock and clicks
-- "Mark submitted". This adds an SLA cron that escalates un-lodged reports as the deadline
-- nears and again once it passes, and flips pending→overdue so the dashboard reflects it
-- (previously nothing set the 'overdue' status). In-app notifications; idempotent per
-- (notification, threshold). Mirrors the escalate_overdue_approvals pattern.

CREATE TABLE IF NOT EXISTS public.regulatory_escalation_log (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL,
  notification_id uuid NOT NULL,
  threshold       text NOT NULL,   -- 'due_soon' | 'overdue'
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (notification_id, threshold)
);
ALTER TABLE public.regulatory_escalation_log ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS regulatory_escalation_log_read ON public.regulatory_escalation_log;
CREATE POLICY regulatory_escalation_log_read ON public.regulatory_escalation_log FOR SELECT TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()));

CREATE OR REPLACE FUNCTION public.escalate_regulatory_deadlines()
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog'
AS $$
DECLARE
  rec record; mgr record;
  v_lead interval; v_threshold text; v_soon int := 0; v_over int := 0;
BEGIN
  FOR rec IN
    SELECT rn.id, rn.tenant_id, rn.regulator, rn.program, rn.priority, rn.status, rn.due_at,
           c.name AS client_name
    FROM public.regulatory_notifications rn
    LEFT JOIN public.clients c ON c.id = rn.client_id
    WHERE rn.status IN ('pending','overdue') AND rn.due_at IS NOT NULL
  LOOP
    -- Lead time scales with urgency: priority-1 (24h statutory clock) escalates 6h out;
    -- priority-2 (7/30-day) escalates 2 days out.
    v_lead := CASE WHEN rec.priority = 1 THEN interval '6 hours' ELSE interval '2 days' END;

    IF now() >= rec.due_at THEN
      v_threshold := 'overdue';
      IF rec.status <> 'overdue' THEN
        UPDATE public.regulatory_notifications SET status='overdue', updated_at=now() WHERE id=rec.id;
      END IF;
    ELSIF now() >= rec.due_at - v_lead THEN
      v_threshold := 'due_soon';
    ELSE
      CONTINUE;  -- deadline not yet within the escalation window
    END IF;

    IF EXISTS (SELECT 1 FROM public.regulatory_escalation_log
               WHERE notification_id=rec.id AND threshold=v_threshold) THEN
      CONTINUE;
    END IF;

    FOR mgr IN
      SELECT DISTINCT ur.user_id FROM public.user_roles ur JOIN public.profiles pr ON pr.id=ur.user_id
      WHERE pr.tenant_id=rec.tenant_id AND ur.role IN ('manager'::app_role,'company_admin'::app_role)
    LOOP
      INSERT INTO public.notifications (tenant_id, user_id, title, message, type, is_read, link)
      VALUES (rec.tenant_id, mgr.user_id,
        CASE WHEN v_threshold='overdue' THEN 'Regulatory report OVERDUE' ELSE 'Regulatory report due soon' END,
        'The '||upper(rec.regulator)||' report'||COALESCE(' for '||rec.client_name, '')||
          CASE WHEN v_threshold='overdue'
               THEN ' was due '||to_char(rec.due_at,'DD Mon HH24:MI')||' and has NOT been lodged. Lodge it immediately.'
               ELSE ' is due '||to_char(rec.due_at,'DD Mon HH24:MI')||'. Lodge it before the statutory deadline.' END,
        CASE WHEN v_threshold='overdue' THEN 'error' ELSE 'warning' END,
        false, '/regulatory-notifications');
    END LOOP;

    INSERT INTO public.regulatory_escalation_log (tenant_id, notification_id, threshold)
      VALUES (rec.tenant_id, rec.id, v_threshold);
    IF v_threshold='overdue' THEN v_over := v_over + 1; ELSE v_soon := v_soon + 1; END IF;
  END LOOP;

  RETURN jsonb_build_object('due_soon', v_soon, 'overdue', v_over, 'run_at', now());
END; $$;
-- Internal only (cron/service-role); writes cross-tenant notifications + status flips.
REVOKE ALL ON FUNCTION public.escalate_regulatory_deadlines() FROM PUBLIC, anon, authenticated;

-- Hourly — tight enough for the priority-1 24h statutory clock; trivial query when idle.
SELECT cron.schedule('escalate-regulatory-deadlines', '0 * * * *', 'SELECT public.escalate_regulatory_deadlines();');

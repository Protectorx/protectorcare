-- SLA reminders + escalation for the approval engine. Generic over approval_instances, so it
-- covers every wired flow (care plan / incident / expense / leave / invoice / restrictive practice).
-- Notifies the current step's approvers when overdue (once/24h), and escalates to company_admin
-- after 48h. Runs directly under pg_cron (no edge function).
ALTER TABLE public.approval_instances ADD COLUMN IF NOT EXISTS last_reminder_at timestamptz;

CREATE OR REPLACE FUNCTION public.escalate_overdue_approvals()
RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
DECLARE v_count int := 0; r record; v_role text; v_hours numeric; v_escalate boolean;
BEGIN
  FOR r IN
    SELECT i.id, i.tenant_id, i.subject, i.entity_type, i.current_step, i.sla_deadline,
           (COALESCE(i.steps, w.steps)->i.current_step->>'approver_role') AS role
    FROM public.approval_instances i JOIN public.approval_workflows w ON w.id = i.workflow_id
    WHERE i.status = 'pending' AND i.sla_deadline IS NOT NULL AND i.sla_deadline < now()
      AND (i.last_reminder_at IS NULL OR i.last_reminder_at < now() - interval '24 hours')
  LOOP
    v_role := r.role;
    v_hours := round(EXTRACT(EPOCH FROM (now() - r.sla_deadline)) / 3600);
    v_escalate := v_hours > 48;

    INSERT INTO public.notifications (tenant_id, user_id, title, message, type, link)
    SELECT r.tenant_id, p.id, 'Approval overdue',
           COALESCE(r.subject, r.entity_type) || ' is awaiting your approval (' || v_hours || 'h overdue).',
           'warning', '/approvals'
    FROM public.profiles p JOIN public.user_roles ur ON ur.user_id = p.id
    WHERE p.tenant_id = r.tenant_id AND ur.role::text = v_role;

    IF v_escalate AND v_role <> 'company_admin' THEN
      INSERT INTO public.notifications (tenant_id, user_id, title, message, type, link)
      SELECT r.tenant_id, p.id, 'Approval escalation',
             COALESCE(r.subject, r.entity_type) || ' has been overdue ' || v_hours || 'h and needs attention.',
             'warning', '/approvals'
      FROM public.profiles p JOIN public.user_roles ur ON ur.user_id = p.id
      WHERE p.tenant_id = r.tenant_id AND ur.role::text = 'company_admin';
    END IF;

    UPDATE public.approval_instances
      SET last_reminder_at = now(),
          history = history || jsonb_build_object('event','reminder_sent','at',now(),'overdue_hours',v_hours,'escalated',v_escalate)
    WHERE id = r.id;
    v_count := v_count + 1;
  END LOOP;
  RETURN v_count;
END; $$;

REVOKE ALL ON FUNCTION public.escalate_overdue_approvals() FROM public, anon, authenticated;

SELECT cron.schedule('escalate-overdue-approvals', '0 */6 * * *', $cron$ SELECT public.escalate_overdue_approvals(); $cron$);

-- Let a fairness alert be acknowledged and resolved.
--
-- compute_fairness_metrics() raises fairness_alerts rows, and get_fairness_overview() reads them,
-- but nothing could ever close one: acknowledged_at / acknowledged_by / resolution / resolved_at /
-- ndis_notified had no write path. An alert that can only accumulate is noise — after the second
-- unclosable breach nobody looks at the list again.
--
-- ndis_notified matters specifically: a conflict-of-interest breach can be notifiable to the NDIS
-- Commission, and whether that notification was made is part of the compliance record, not a note.
create or replace function public.acknowledge_fairness_alert(
  _alert_id uuid,
  _resolution text default null,
  _ndis_notified boolean default null
)
returns void
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $function$
DECLARE v_uid uuid := auth.uid(); v_alert public.fairness_alerts;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  SELECT * INTO v_alert FROM public.fairness_alerts WHERE id = _alert_id;
  IF v_alert.id IS NULL THEN RAISE EXCEPTION 'alert not found'; END IF;

  IF NOT (
    public.has_role(v_uid, 'platform_admin'::app_role)
    OR (public.get_user_tenant_id(v_uid) = v_alert.tenant_id
        AND (public.has_role(v_uid, 'company_admin'::app_role)
          OR public.has_role(v_uid, 'manager'::app_role)))
  ) THEN
    RAISE EXCEPTION 'not authorised for this alert' USING ERRCODE = 'insufficient_privilege';
  END IF;

  UPDATE public.fairness_alerts
  SET acknowledged_at = COALESCE(acknowledged_at, now()),
      acknowledged_by = COALESCE(acknowledged_by, v_uid),
      resolution      = CASE WHEN _resolution IS NULL THEN resolution
                             ELSE NULLIF(btrim(_resolution), '') END,
      -- resolved_at is set only when a resolution is actually written, so "acknowledged" and
      -- "resolved" stay distinguishable in the record.
      resolved_at     = CASE WHEN NULLIF(btrim(COALESCE(_resolution, '')), '') IS NOT NULL
                             THEN COALESCE(resolved_at, now()) ELSE resolved_at END,
      ndis_notified   = COALESCE(_ndis_notified, ndis_notified)
  WHERE id = _alert_id;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, new_data)
  VALUES (v_alert.tenant_id, v_uid, 'fairness_alert_actioned', 'fairness_alerts',
          jsonb_build_object('alert_id', _alert_id, 'severity', v_alert.alert_severity,
                             'resolution', _resolution, 'ndis_notified', _ndis_notified));
END;
$function$;

comment on function public.acknowledge_fairness_alert(uuid, text, boolean) is
  'Acknowledge and optionally resolve a fairness alert. platform_admin any tenant; company_admin/manager their own. resolved_at is set only when a resolution is written, so acknowledged and resolved remain distinct. Records whether the NDIS Commission was notified. Audit-logged.';

revoke all on function public.acknowledge_fairness_alert(uuid, text, boolean) from public;
revoke all on function public.acknowledge_fairness_alert(uuid, text, boolean) from anon;
grant execute on function public.acknowledge_fairness_alert(uuid, text, boolean) to authenticated;

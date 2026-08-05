-- get_fairness_overview() returned the METRIC id but never the ALERT id, while the only write path
-- (acknowledge_fairness_alert) keys on the alert. Any UI built on this view would have had to pass
-- the metric id and would fail with 'alert not found' — the read and write sides didn't line up.
-- Return alert_id so an alert can actually be actioned from what you can see.
drop function if exists public.get_fairness_overview();

create or replace function public.get_fairness_overview()
returns table(
  metric_id uuid, alert_id uuid, tenant_id uuid, metric_name text,
  period_start date, period_end date,
  affiliated_value numeric, non_affiliated_value numeric, market_baseline_value numeric,
  delta_pct numeric, alert_threshold numeric, breached boolean,
  sample_size_affiliated integer, sample_size_non_affiliated integer,
  computed_at timestamp with time zone, alert_severity text, alert_message text,
  acknowledged_at timestamp with time zone, resolution text, ndis_notified boolean
)
language sql stable security definer set search_path to 'public'
as $function$
  SELECT m.id, a.id, m.tenant_id, m.metric_name, m.period_start, m.period_end,
         m.affiliated_value, m.non_affiliated_value, m.market_baseline_value, m.delta_pct,
         m.alert_threshold, m.breached, m.sample_size_affiliated, m.sample_size_non_affiliated,
         m.computed_at, a.alert_severity, a.alert_message, a.acknowledged_at, a.resolution,
         a.ndis_notified
  FROM public.fairness_metrics m
  LEFT JOIN public.fairness_alerts a ON a.metric_id = m.id
  WHERE public.has_role(auth.uid(), 'platform_admin'::app_role)
     OR (m.tenant_id = public.get_user_tenant_id(auth.uid())
         AND (public.has_role(auth.uid(), 'company_admin'::app_role)
           OR public.has_role(auth.uid(), 'manager'::app_role)))
  ORDER BY m.period_start DESC, m.breached DESC, m.metric_name;
$function$;

comment on function public.get_fairness_overview() is
  'Fairness metrics plus any raised alert (including alert_id, so it can be actioned via acknowledge_fairness_alert). platform_admin sees all tenants; a tenant manager/company_admin sees their own only.';

revoke all on function public.get_fairness_overview() from public;
revoke all on function public.get_fairness_overview() from anon;
grant execute on function public.get_fairness_overview() to authenticated;

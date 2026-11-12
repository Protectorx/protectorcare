CREATE OR REPLACE FUNCTION public.prtcas_roi_telemetry()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare v_claims int; v_first_pass int;
begin
  perform public._require_prtcas();
  select count(*), count(*) filter (where nc.reject_code is null and coalesce(nc.status, '') <> 'rejected')
    into v_claims, v_first_pass
    from public.ndis_claims nc where nc.submitted_at >= now() - interval '90 days';
  return jsonb_build_object(
    'tenants', (select count(*) from public.tenants t where not coalesce(t.is_platform, false) and coalesce(t.org_status, 'active') = 'active'),
    'tenants_by_plan', coalesce((select jsonb_object_agg(x.plan, x.n) from (
        select t.plan::text as plan, count(*) as n from public.tenants t
         where not coalesce(t.is_platform, false) and coalesce(t.org_status, 'active') = 'active' group by t.plan) x), '{}'::jsonb),
    'active_workers', (select count(*) from public.employees e where coalesce(e.is_active, true)),
    'modules_enabled', (select count(*) from public.tenant_modules tm where tm.is_enabled),
    'ai_connected_tenants', (select count(distinct c.tenant_id) from public.tenant_ai_connections c where c.is_active),
    'ai_usage_this_cycle', (select coalesce(sum(u.current_usage), 0) from public.tenant_ai_usage u),
    'claims_90d', v_claims, 'claims_first_pass', v_first_pass,
    'shifts_completed_30d', (select count(*) from public.client_shifts s where s.status = 'completed' and s.shift_date >= current_date - 30),
    'supervised_hours', (select coalesce(sum(r.supervised_hours), 0) from public.ai_automation_register r),
    'automations_past_minimum', (select count(*) from public.ai_automation_register r where r.tier = 'train' and r.supervised_hours >= r.required_hours),
    'automations_trained', (select count(*) from public.ai_automation_register r where r.tier = 'train'),
    'auto_act_mistakes', (select coalesce(sum(r.mistakes), 0) from public.ai_automation_register r));
end; $function$


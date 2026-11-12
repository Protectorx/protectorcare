CREATE OR REPLACE FUNCTION public.billing_ops_overview()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare v_tenant uuid := public._billing_staff_tenant(); v_from date := current_date - 90;
begin
  if v_tenant is null then return null; end if;
  return jsonb_build_object(
    'unbilled', (
      select coalesce(jsonb_object_agg(route, jsonb_build_object('shifts', n, 'clients', clients, 'hours', hours)), '{}'::jsonb)
        from (
          select public._billing_route(s.client_id) as route, count(*) as n, count(distinct s.client_id) as clients,
                 round(sum(extract(epoch from ((s.shift_date + s.end_time + case when s.end_time <= s.start_time then interval '1 day' else interval '0' end)
                                              - (s.shift_date + s.start_time))) / 3600.0)::numeric, 1) as hours
            from public.client_shifts s
           where s.tenant_id = v_tenant and s.status in ('completed','approved') and s.shift_date between v_from and current_date
             and s.start_time is not null and s.end_time is not null
             and not exists (select 1 from public.ndis_claims c where c.shift_id = s.id)
             and public.shift_invoice_id(s.id) is null
and not exists (select 1 from public.service_records sr join public.aged_care_claims a on a.service_record_id = sr.id
                              where sr.shift_id = s.id and coalesce(a.status, '') <> 'cancelled')
           group by 1) u),
    'ready', jsonb_build_object(
      'ndia_claim', (select jsonb_build_object('items', count(*), 'value', coalesce(sum(amount), 0), 'clients', count(distinct client_id))
                       from public._billing_run_candidates(v_tenant, 'ndia_claim', v_from, current_date)),
      'plan_managed_invoices', (select jsonb_build_object('items', count(*), 'value', coalesce(sum(amount), 0), 'clients', count(distinct client_id))
                       from public._billing_run_candidates(v_tenant, 'plan_managed_invoices', v_from, current_date)),
      'self_managed_invoices', (select jsonb_build_object('items', count(*), 'value', coalesce(sum(amount), 0), 'clients', count(distinct client_id))
                       from public._billing_run_candidates(v_tenant, 'self_managed_invoices', v_from, current_date)),
      'aged_care_statements', (select jsonb_build_object('items', count(*), 'value', coalesce(sum(amount), 0), 'clients', count(distinct client_id))
                       from public._billing_run_candidates(v_tenant, 'aged_care_statements', v_from, current_date))),
    'self_managed_overdue', (
      select jsonb_build_object('count', count(*), 'value', coalesce(sum(inv.total), 0), 'oldest_days', max(current_date - inv.due_date))
        from public.invoices inv
       where inv.tenant_id = v_tenant and inv.deleted_at is null and inv.status in ('sent','overdue')
         and inv.due_date < current_date
         and public._billing_route(public._invoice_client(inv.source_type, inv.source_id)) = 'self_managed'),
    'exceptions', jsonb_build_object(
      'rejected_claims', (select count(*) from public.ndis_claims where tenant_id = v_tenant and status = 'rejected')
                       + (select count(*) from public.aged_care_claims where tenant_id = v_tenant and status = 'rejected'),
      'disputed_invoices', (select count(*) from public.invoices where tenant_id = v_tenant and deleted_at is null and status in ('disputed','hold','rejected')))
  );
end; $function$


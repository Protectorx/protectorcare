CREATE OR REPLACE FUNCTION public._billing_run_candidates(_tenant uuid, _type text, _from date, _to date)
 RETURNS TABLE(kind text, ref_id uuid, client_id uuid, amount numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
  with taken as (
    select i.kind, i.ref_id from public.billing_run_items i join public.billing_runs r on r.id = i.run_id
     where r.tenant_id = _tenant and r.status <> 'cancelled'
  )
  select 'ndis_claim', c.id, c.client_id, coalesce(c.total, 0)
    from public.ndis_claims c
   where _type = 'ndia_claim' and c.tenant_id = _tenant
     and coalesce(c.status, 'draft') in ('draft','pending','validated')
     and coalesce(c.supports_delivered_to, c.claim_date) between _from and _to
     and public._billing_route(c.client_id) = 'ndia_managed'
     and not exists (select 1 from taken t where t.kind = 'ndis_claim' and t.ref_id = c.id)
  union all
  select 'invoice', v.id, v.client_id, coalesce(v.total, 0)
    from (select inv.*, public._invoice_client(inv.source_type, inv.source_id) as client_id
            from public.invoices inv
           where inv.tenant_id = _tenant and inv.deleted_at is null
             and inv.status in ('draft','approved')
             and not (inv.source_type = 'participant_week' and inv.status = 'draft')
and coalesce(inv.issued_date, inv.created_at::date) between _from and _to) v
   where _type in ('plan_managed_invoices','self_managed_invoices') and v.client_id is not null
     and public._billing_route(v.client_id) = case _type when 'plan_managed_invoices' then 'plan_managed' else 'self_managed' end
     and not exists (select 1 from taken t where t.kind = 'invoice' and t.ref_id = v.id)
  union all
  select 'aged_care_claim', a.id, a.client_id, coalesce(a.total, 0)
    from public.aged_care_claims a
   where _type = 'aged_care_statements' and a.tenant_id = _tenant
     and coalesce(a.status, 'draft') in ('draft','pending','validated')
     and coalesce(a.service_date_to, a.service_date_from) between _from and _to
     and not exists (select 1 from taken t where t.kind = 'aged_care_claim' and t.ref_id = a.id);
$function$


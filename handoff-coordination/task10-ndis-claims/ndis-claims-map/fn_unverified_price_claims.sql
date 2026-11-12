CREATE OR REPLACE FUNCTION public.unverified_price_claims(_tenant uuid DEFAULT NULL::uuid)
 RETURNS TABLE(id uuid, support_item_number text, unit_price numeric, service_date date, total numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
  select c.id, c.support_item_number, c.unit_price,
         coalesce(c.supports_delivered_from, c.claim_date), c.total
    from public.ndis_claims c
   where c.tenant_id = coalesce(_tenant, public.get_user_tenant_id(auth.uid()))
     and coalesce(c.price_cap_verified, false) = false
   order by c.created_at desc;
$function$


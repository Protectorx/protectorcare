CREATE OR REPLACE FUNCTION public._invoice_client(_source_type text, _source_id uuid)
 RETURNS uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
  select case _source_type
           when 'client_shift'     then (select client_id from public.client_shifts where id = _source_id)
           when 'shift'            then (select client_id from public.client_shifts where id = _source_id)
           when 'ndis_claim'       then (select client_id from public.ndis_claims where id = _source_id)
           when 'participant_week' then (select billing_client_id from public.invoices where id = _source_id)
         end;
$function$


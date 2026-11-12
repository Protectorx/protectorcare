CREATE OR REPLACE FUNCTION public._weekly_invoice_locked_claims(_invoice_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
  select coalesce(jsonb_agg(jsonb_build_object('claim_id', c.id, 'shift_id', c.shift_id, 'status', c.status,
                                               'claim_reference', c.claim_reference, 'total', c.total)
                            order by c.created_at), '[]'::jsonb)
    from public.ndis_claims c
   where c.invoice_id = _invoice_id
     and (coalesce(c.status, 'draft') <> 'draft' or c.claim_reference is not null
          or c.submitted_at is not null or c.payment_status is not null);
$function$


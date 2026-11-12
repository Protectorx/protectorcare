CREATE OR REPLACE FUNCTION public._mportal_reviews(_uid uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
  select coalesce(jsonb_agg(jsonb_build_object(
           'shift_id', s.id, 'note_id', n.id, 'client', c.name, 'client_id', c.id,
           'service', coalesce(nullif(btrim(s.service_type), ''), nullif(btrim(s.title), ''), 'Support'),
           'date', s.shift_date, 'start', s.start_time, 'end', s.end_time, 'worker', e.full_name,
           'worked_hours', (select a.worked_hours from public.client_attendance a where a.shift_id = s.id order by a.check_in desc limit 1),
           'km', s.mileage_km, 'route', public._billing_route(s.client_id),
           'invoice', (select i.invoice_number from public.invoices i where i.id = public.shift_invoice_id(s.id)),
'claim', exists (select 1 from public.ndis_claims nc where nc.shift_id = s.id))
           order by s.shift_date desc, s.start_time desc), '[]'::jsonb)
    from public.client_shifts s
    join public.clients c on c.id = s.client_id
    join lateral (select cn.id from public.client_notes cn
                   where cn.shift_id = s.id and cn.note_type = 'progress' and cn.quality_reviewed_at is null
                   order by cn.created_at desc limit 1) n on true
    left join public.employees e on e.id = s.employee_id
   where s.client_id in (select public._mportal_caseload(_uid)) and s.status = 'completed'
     and s.shift_date > current_date - 14;
$function$


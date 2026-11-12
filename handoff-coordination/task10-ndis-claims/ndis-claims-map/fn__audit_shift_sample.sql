CREATE OR REPLACE FUNCTION public._audit_shift_sample(_tenant uuid, _from date, _to date, _n integer)
 RETURNS TABLE(shift_id uuid, shift_date date, client_name text, worker_name text, has_note boolean, checked_in boolean, in_geofence boolean, billed boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
begin
  if _from is null or _to is null or _to < _from then raise exception 'invalid_period'; end if;
  return query
  select s.id, s.shift_date, c.name::text, e.full_name::text,
         (coalesce(btrim(s.notes), '') <> '' or exists (select 1 from public.shift_notes sn where sn.shift_id = s.id)),
         exists (select 1 from public.client_attendance ca where ca.shift_id = s.id and ca.check_in is not null),
         exists (select 1 from public.client_attendance ca where ca.shift_id = s.id and ca.is_within_geofence),
         public.shift_invoice_id(s.id) is not null
           or exists (select 1 from public.ndis_claims nc where nc.shift_id = s.id)
    from public.client_shifts s
    left join public.clients c on c.id = s.client_id
    left join public.employees e on e.id = s.employee_id
   where s.tenant_id = _tenant and s.status = 'completed' and s.shift_date between _from and _to
   order by random()
   limit greatest(1, least(coalesce(_n, 50), 200));
end $function$


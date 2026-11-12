CREATE OR REPLACE FUNCTION public.invoice_ndis_claims(_claim_ids uuid[], _submit boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare
  v_uid uuid := auth.uid();
  v_tenant uuid;
  v_ids uuid[];
  v_found int;
  v_bad text;
  r record;
  v_inv uuid;
  v_num text;
  v_invoices jsonb := '[]'::jsonb;
  v_already int := 0;
begin
  if v_uid is null then raise exception 'unauthenticated' using errcode = '42501'; end if;
  if not public.is_tenant_staff(v_uid) then
    raise exception 'Only managers and admins can invoice or submit NDIS claims' using errcode = '42501';
  end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  select array_agg(distinct x) into v_ids from unnest(_claim_ids) x where x is not null;
  if coalesce(array_length(v_ids, 1), 0) = 0 then raise exception 'Select at least one claim'; end if;

  perform 1 from public.ndis_claims where id = any(v_ids) for update;
  select count(*) into v_found from public.ndis_claims where id = any(v_ids) and tenant_id = v_tenant;
  if v_found <> array_length(v_ids, 1) then
    raise exception 'Some selected claims were not found in your organisation' using errcode = 'P0002';
  end if;

  select string_agg(format('%s %s (%s)', c.support_item_number, coalesce(c.supports_delivered_from, c.claim_date), coalesce(c.status, 'no status')), '; ')
    into v_bad
  from public.ndis_claims c where c.id = any(v_ids) and coalesce(c.status, 'draft') <> 'draft';
  if v_bad is not null then
    raise exception 'Only draft claims can be %: %', case when _submit then 'submitted' else 'invoiced' end, v_bad;
  end if;

  select count(*) into v_already
  from public.ndis_claims c join public.invoices i on i.id = c.invoice_id and i.deleted_at is null
  where c.id = any(v_ids);
  if not _submit and v_already > 0 then
    select string_agg(format('%s %s (invoice %s)', c.support_item_number, coalesce(c.supports_delivered_from, c.claim_date), i.invoice_number), '; ')
      into v_bad
    from public.ndis_claims c join public.invoices i on i.id = c.invoice_id and i.deleted_at is null
    where c.id = any(v_ids);
    raise exception 'These claims are already invoiced: %', v_bad;
  end if;

  for r in
    select c.client_id, min(c.id::text)::uuid as anchor, sum(coalesce(c.total, 0)) as total,
           count(*) as n, array_agg(c.id) as ids, max(cl.name) as client_name
    from public.ndis_claims c
    left join public.invoices i on i.id = c.invoice_id and i.deleted_at is null
    left join public.clients cl on cl.id = c.client_id
    where c.id = any(v_ids) and i.id is null
    group by c.client_id
  loop
    v_num := public.next_invoice_number(v_tenant, 'NDIS');
    insert into public.invoices (tenant_id, invoice_number, subtotal, tax_amount, total, status, due_date,
                                 created_by, source_type, source_id, reference, notes)
    values (v_tenant, v_num, r.total, 0, r.total, 'draft', current_date + 14,
            v_uid, 'ndis_claim', r.anchor, r.client_name,
            format('NDIS claims for %s: %s item(s)', coalesce(r.client_name, 'participant'), r.n))
    returning id into v_inv;

    insert into public.invoice_items (invoice_id, description, quantity, unit_price, total)
    select v_inv,
           format('NDIS %s — %s', c.support_item_number, coalesce(c.supports_delivered_from, c.claim_date)),
           coalesce(c.quantity, 0), coalesce(c.unit_price, 0), coalesce(c.total, 0)
    from public.ndis_claims c where c.id = any(r.ids);

    insert into public.invoice_line_items (tenant_id, invoice_id, description, quantity, unit_price, tax_rate,
                                           service_date, sort_order, support_item_number)
    select v_tenant, v_inv, format('NDIS %s', c.support_item_number), coalesce(c.quantity, 0),
           coalesce(c.unit_price, 0), 0, coalesce(c.supports_delivered_from, c.claim_date),
           row_number() over (order by coalesce(c.supports_delivered_from, c.claim_date), c.id)::int,
           c.support_item_number
    from public.ndis_claims c where c.id = any(r.ids);

    update public.ndis_claims set invoice_id = v_inv, updated_at = now() where id = any(r.ids);
    v_invoices := v_invoices || jsonb_build_object('invoice_id', v_inv, 'invoice_number', v_num,
                                                   'total', r.total, 'claims', r.n);
  end loop;

  if _submit then
    update public.ndis_claims set status = 'submitted', submitted_at = now(), updated_at = now()
    where id = any(v_ids);
  end if;

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (v_tenant, v_uid, case when _submit then 'ndis_claims_submitted' else 'ndis_claims_invoiced' end,
          'ndis_claims', null,
          jsonb_build_object('claim_ids', to_jsonb(v_ids), 'invoices', v_invoices, 'already_invoiced', v_already));

  return jsonb_build_object('claim_count', array_length(v_ids, 1), 'invoices', v_invoices,
                            'invoice_count', jsonb_array_length(v_invoices),
                            'already_invoiced', v_already, 'submitted', _submit);
end;
$function$


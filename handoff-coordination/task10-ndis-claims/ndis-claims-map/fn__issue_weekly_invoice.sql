CREATE OR REPLACE FUNCTION public._issue_weekly_invoice(_invoice_id uuid, _actor uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare
  inv record; l record;
  v_prefix text; v_route text; v_number text; v_total numeric; v_lines int; v_today date;
  v_claims int := 0; v_claim_errors int := 0; v_claims_relinked int := 0; v_pm uuid; v_pm_error text;
  v_claim record;
begin
  select * into inv from public.invoices where id = _invoice_id for update;
  if not found or inv.source_type is distinct from 'participant_week' then
    return jsonb_build_object('issued', false, 'invoice_id', _invoice_id, 'reason', 'not_a_weekly_invoice');
  end if;
  if inv.deleted_at is not null then
    return jsonb_build_object('issued', false, 'invoice_id', _invoice_id, 'reason', 'deleted');
  end if;
  if inv.status <> 'draft' then
    return jsonb_build_object('issued', false, 'invoice_id', _invoice_id, 'reason', 'already_issued',
                              'invoice_number', inv.invoice_number);
  end if;
  if inv.reopened_at is not null then
    return jsonb_build_object('issued', false, 'invoice_id', _invoice_id, 'reason', 'reopened_use_reissue',
                              'invoice_number', inv.invoice_number);
  end if;

  select count(*), coalesce(round(sum(li.subtotal), 2), 0) into v_lines, v_total
    from public.invoice_line_items li where li.invoice_id = inv.id;
  if v_lines = 0 or v_total <= 0 then
    -- Every line was removed: withdraw the empty draft rather than issue a $0 invoice.
    update public.invoices
       set deleted_at = now(), updated_at = now(),
           notes = coalesce(notes || ' ', '') || '[Withdrawn at week close: no billable lines]'
     where id = inv.id;
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    values (inv.tenant_id, _actor, 'weekly_invoice_withdrawn_empty', 'invoice', inv.id,
            jsonb_build_object('week_start', inv.billing_week_start));
    return jsonb_build_object('issued', false, 'invoice_id', _invoice_id, 'reason', 'empty');
  end if;

  select cc.invoice_prefix, cc.claim_route into v_prefix, v_route
    from public.classification_configs cc where cc.key = inv.billing_config_key;
  v_prefix := coalesce(v_prefix, 'NDIS');
  v_number := public.next_invoice_number(inv.tenant_id, v_prefix);
  v_today  := (now() at time zone public.tenant_tz(inv.tenant_id))::date;

  perform set_config('protectorcare.weekly_invoice_issue', inv.id::text, true);
  update public.invoices
     set invoice_number = v_number, status = 'approved',
         subtotal = v_total, tax_amount = 0, total = v_total,
         issued_date = v_today, due_date = v_today + 14,
         approved_at = now(), approved_by = _actor,
         is_locked = true, locked_at = now(), updated_at = now()
   where id = inv.id;
  perform set_config('protectorcare.weekly_invoice_issue', '', true);

  -- Plan-manager review queue only where the route collects via a plan manager.
  if v_route = 'plan_manager_invoice' then
    begin
      v_pm := public.ensure_pm_invoice_review(inv.id);
      if v_pm is null then
        v_pm_error := 'no active plan-manager engagement for this participant';
      end if;
    exception when others then
      v_pm_error := sqlerrm;
    end;
    if v_pm_error is not null then
      perform public._notify_tenant_managers(inv.tenant_id,
        'Weekly invoice not queued for plan-manager review',
        format('%s (%s, week of %s) was issued but could not be queued for plan-manager review: %s',
               v_number, inv.reference, to_char(inv.billing_week_start, 'FMDD Mon'), v_pm_error),
        'warning', '/finance');
    end if;
  end if;

  -- NDIA/PRODA lodgement: one draft claim per billed line, only when the ROUTE says so.
  if v_route = 'ndia_proda' then
    for l in
      select li.id, li.shift_id, li.support_item_number, li.quantity, li.unit_price, li.subtotal,
             li.service_date, li.unit, li.gst_treatment, cs.client_id, cs.employee_id, c.name as client_name
        from public.invoice_line_items li
        join public.client_shifts cs on cs.id = li.shift_id
        join public.clients c on c.id = cs.client_id
       where li.invoice_id = inv.id and li.shift_id is not null and li.support_item_number is not null
       order by li.sort_order
    loop
      -- One claim per shift, ever. If the shift already has a claim that is still a DRAFT and whose invoice
      -- was deleted (the shift was freed and re-billed), point it at this invoice with this line's values,
      -- so no claim is left on a deleted invoice. A submitted/paid claim is never touched.
      select c.id, c.status, c.invoice_id into v_claim
        from public.ndis_claims c
       where c.tenant_id = inv.tenant_id and c.shift_id = l.shift_id
       order by c.created_at desc limit 1;
      if found then
        if coalesce(v_claim.status, 'draft') = 'draft'
           and (v_claim.invoice_id is null
                or not exists (select 1 from public.invoices i2 where i2.id = v_claim.invoice_id and i2.deleted_at is null)) then
          begin
            update public.ndis_claims
               set invoice_id = inv.id, quantity = l.quantity, unit_price = l.unit_price, total = round(l.subtotal, 2),
                   updated_at = now()
             where id = v_claim.id;
            v_claims_relinked := v_claims_relinked + 1;
          exception when others then
            v_claim_errors := v_claim_errors + 1;
            perform public._raise_shift_alert(inv.tenant_id, l.shift_id, l.client_id, l.employee_id,
              'claim_draft_failed', 'medium',
              'Invoice issued but the existing NDIS claim could not be moved to it',
              format('%s — %s (invoice %s): %s', l.client_name, l.service_date, v_number, sqlerrm));
          end;
        end if;
        continue;
      end if;
      begin
        insert into public.ndis_claims
          (tenant_id, client_id, support_item_number, quantity, unit_price, total,
           claim_date, supports_delivered_from, supports_delivered_to, hours, gst_code,
           status, invoice_id, shift_id, notes, engagement_classification_id)
        values
          (inv.tenant_id, l.client_id, l.support_item_number, l.quantity, l.unit_price, round(l.subtotal, 2),
           l.service_date, l.service_date, l.service_date,
           case when coalesce(l.unit, 'H') in ('H', 'Hour') then l.quantity end,
           case l.gst_treatment::text when 'taxable' then 'P1' when 'out_of_scope' then 'P5' else 'P2' end,
           'draft', inv.id, l.shift_id,
           format('Auto-generated from weekly invoice %s (service %s)', v_number, l.service_date),
           inv.engagement_classification_id);
        v_claims := v_claims + 1;
      exception when others then
        v_claim_errors := v_claim_errors + 1;
        perform public._raise_shift_alert(inv.tenant_id, l.shift_id, l.client_id, l.employee_id,
          'claim_draft_failed', 'medium',
          'Invoice issued but NDIS claim was refused',
          format('%s — %s (invoice %s): %s', l.client_name, l.service_date, v_number, sqlerrm));
      end;
    end loop;
  end if;

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (inv.tenant_id, _actor, 'weekly_invoice_issued', 'invoice', inv.id,
          jsonb_build_object('invoice_number', v_number, 'week_start', inv.billing_week_start,
                             'lines', v_lines, 'total', v_total, 'claim_route', v_route,
                             'ndis_claims_created', v_claims, 'ndis_claims_relinked', v_claims_relinked,
                             'ndis_claim_errors', v_claim_errors,
                             'pm_review_id', v_pm, 'pm_review_error', v_pm_error,
                             'issued_by', case when _actor is null then 'schedule' else 'staff' end));

  return jsonb_build_object('issued', true, 'invoice_id', inv.id, 'invoice_number', v_number,
    'total', v_total, 'lines', v_lines, 'week_start', inv.billing_week_start, 'claim_route', v_route,
    'ndis_claims_created', v_claims, 'ndis_claims_relinked', v_claims_relinked, 'ndis_claim_errors', v_claim_errors,
    'pm_review_id', v_pm, 'pm_review_error', v_pm_error);
end; $function$


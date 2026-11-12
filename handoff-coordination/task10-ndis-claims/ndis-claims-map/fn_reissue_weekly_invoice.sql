CREATE OR REPLACE FUNCTION public.reissue_weekly_invoice(_invoice_id uuid, _reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare
  v_tenant uuid := public._weekly_invoice_staff_tenant();
  inv record; l record; c record;
  v_route text; v_rev int; v_number text; v_total numeric; v_lines int; v_today date; v_prev_total numeric;
  v_claims_created int := 0; v_claims_updated int := 0; v_claims_removed int := 0; v_claim_errors int := 0;
  v_mismatch jsonb := '[]'::jsonb; v_pm uuid; v_pm_status text; v_pm_error text; v_warnings text[] := '{}';
begin
  if coalesce(length(btrim(_reason)), 0) < 5 then
    raise exception 'Say how the dispute was resolved (at least 5 characters)' using errcode = '22023';
  end if;
  select * into inv from public.invoices where id = _invoice_id for update;
  if not found or inv.tenant_id is distinct from v_tenant or inv.deleted_at is not null then
    raise exception 'Invoice not found' using errcode = 'P0002';
  end if;
  if inv.source_type is distinct from 'participant_week' or inv.status <> 'draft' or inv.reopened_at is null then
    raise exception 'Only a disputed weekly invoice that was reverted to draft can be re-issued' using errcode = '22023';
  end if;

  select count(*), coalesce(round(sum(li.subtotal), 2), 0) into v_lines, v_total
    from public.invoice_line_items li where li.invoice_id = inv.id;
  if v_lines = 0 or v_total <= 0 then
    raise exception 'This invoice has no billable lines left. Cancel or delete it instead of re-issuing it.' using errcode = '22023';
  end if;

  -- The total the participant/payer last saw: the one recorded when it was reverted to draft.
  select r.total_before into v_prev_total from public.invoice_revisions r
   where r.invoice_id = inv.id and r.event = 'reopened' order by r.created_at desc limit 1;

  v_rev := inv.revision + 1;
  v_number := coalesce(inv.base_invoice_number, inv.invoice_number) || '-' || lpad(v_rev::text, 2, '0');
  if exists (select 1 from public.invoices o
              where o.tenant_id = inv.tenant_id and o.invoice_number = v_number
                and o.deleted_at is null and o.id <> inv.id
                and (o.invoice_type <> 'payable' or o.source_type is distinct from 'pm_intake')) then
    raise exception 'Can''t re-issue as %: another invoice already has that number. Rename or delete that invoice first.', v_number
      using errcode = '23505';
  end if;
  v_today := (now() at time zone public.tenant_tz(inv.tenant_id))::date;
  select cc.claim_route into v_route from public.classification_configs cc where cc.key = inv.billing_config_key;

  perform set_config('protectorcare.weekly_invoice_issue', inv.id::text, true);
  update public.invoices
     set invoice_number = v_number, status = 'approved', revision = v_rev,
         base_invoice_number = coalesce(base_invoice_number, invoice_number),
         subtotal = v_total, tax_amount = 0, total = v_total,
         issued_date = v_today, due_date = v_today + 14,
         approved_at = now(), approved_by = auth.uid(),
         is_locked = true, locked_at = now(),
         reopened_at = null, reopened_by = null, reopen_reason = null,
         updated_at = now()
   where id = inv.id;
  perform set_config('protectorcare.weekly_invoice_issue', '', true);

  -- NDIS: draft claims follow the corrected lines; submitted/paid claims are never touched.
  if v_route = 'ndia_proda' then
    for l in
      select li.id, li.shift_id, li.support_item_number, li.quantity, li.unit_price, li.subtotal,
             li.service_date, li.unit, li.gst_treatment, cs.client_id, cs.employee_id, cl.name as client_name
        from public.invoice_line_items li
        join public.client_shifts cs on cs.id = li.shift_id
        join public.clients cl on cl.id = cs.client_id
       where li.invoice_id = inv.id and li.shift_id is not null and li.support_item_number is not null
       order by li.sort_order
    loop
      select cl2.* into c from public.ndis_claims cl2
       where cl2.tenant_id = inv.tenant_id and cl2.shift_id = l.shift_id
       order by cl2.created_at desc limit 1;
      if found then
        if coalesce(c.status, 'draft') = 'draft' and c.claim_reference is null and c.submitted_at is null
           and c.payment_status is null then
          begin
            update public.ndis_claims
               set invoice_id = inv.id, support_item_number = l.support_item_number,
                   quantity = l.quantity, unit_price = l.unit_price, total = round(l.subtotal, 2),
                   hours = case when coalesce(l.unit, 'H') in ('H', 'Hour') then l.quantity end,
                   notes = concat_ws(e'\n', c.notes, format('Updated from re-issued invoice %s', v_number)),
                   updated_at = now()
             where id = c.id;
            v_claims_updated := v_claims_updated + 1;
          exception when others then
            v_claim_errors := v_claim_errors + 1;
            perform public._raise_shift_alert(inv.tenant_id, l.shift_id, l.client_id, l.employee_id,
              'claim_draft_failed', 'medium', 'Invoice re-issued but its NDIS draft claim could not be updated',
              format('%s — %s (invoice %s): %s', l.client_name, l.service_date, v_number, sqlerrm));
          end;
        elsif c.quantity is distinct from l.quantity or c.unit_price is distinct from l.unit_price
              or c.total is distinct from round(l.subtotal, 2) then
          v_mismatch := v_mismatch || jsonb_build_object('claim_id', c.id, 'shift_id', l.shift_id, 'status', c.status,
            'claim_reference', c.claim_reference, 'claim_total', c.total, 'line_total', round(l.subtotal, 2));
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
           format('Auto-generated from re-issued weekly invoice %s (service %s)', v_number, l.service_date),
           inv.engagement_classification_id);
        v_claims_created := v_claims_created + 1;
      exception when others then
        v_claim_errors := v_claim_errors + 1;
        perform public._raise_shift_alert(inv.tenant_id, l.shift_id, l.client_id, l.employee_id,
          'claim_draft_failed', 'medium', 'Invoice re-issued but NDIS claim was refused',
          format('%s — %s (invoice %s): %s', l.client_name, l.service_date, v_number, sqlerrm));
      end;
    end loop;

    -- Claims on this invoice whose shift is no longer billed on it.
    for c in
      select cl3.* from public.ndis_claims cl3
       where cl3.invoice_id = inv.id
         and not exists (select 1 from public.invoice_line_items li
                          where li.invoice_id = inv.id and li.shift_id = cl3.shift_id)
    loop
      if coalesce(c.status, 'draft') = 'draft' and c.claim_reference is null and c.submitted_at is null
         and c.payment_status is null then
        delete from public.ndis_claims where id = c.id;
        v_claims_removed := v_claims_removed + 1;
      else
        v_mismatch := v_mismatch || jsonb_build_object('claim_id', c.id, 'shift_id', c.shift_id, 'status', c.status,
          'claim_reference', c.claim_reference, 'claim_total', c.total, 'line_total', 0);
      end if;
    end loop;
  end if;

  if jsonb_array_length(v_mismatch) > 0 then
    v_warnings := v_warnings || format('%s NDIS claim(s) were already submitted or paid and were NOT changed; they no longer match %s. Adjust or cancel them with the NDIA.',
                                       jsonb_array_length(v_mismatch), v_number);
  end if;

  -- Plan manager: the review follows the re-issued invoice.
  if v_route = 'plan_manager_invoice' then
    begin
      select pr.id, pr.decision into v_pm, v_pm_status from public.pm_invoice_reviews pr where pr.invoice_id = inv.id;
      if v_pm is not null then
        update public.pm_invoice_reviews
           set decision = 'pending', reviewer_id = null, decided_at = null,
               reasoning = concat_ws(e'\n', reasoning,
                 format('Re-issued as %s (previous decision: %s): %s', v_number, v_pm_status, btrim(_reason)))
         where id = v_pm;
        perform public._notify_entity_members(pr.entity_id, 'Re-issued invoice to review',
                  format('Invoice %s replaces %s and is waiting for your decision.', v_number, inv.invoice_number),
                  'info', '/entity?s=claims', true)
          from public.pm_invoice_reviews pr where pr.id = v_pm and pr.entity_id is not null;
      else
        v_pm := public.ensure_pm_invoice_review(inv.id);
        if v_pm is null then v_pm_error := 'no active plan-manager engagement for this participant'; end if;
      end if;
    exception when others then
      v_pm_error := sqlerrm;
    end;
    if v_pm_error is not null then
      v_warnings := v_warnings || format('Not queued for plan-manager review: %s', v_pm_error);
    end if;
  end if;

  if inv.external_id is not null then
    v_warnings := v_warnings || format('This invoice was already sent to %s as %s. The accounting system still holds that version; update or credit it there.',
                                       coalesce(inv.external_provider, 'the accounting system'), inv.invoice_number);
  end if;

  insert into public.invoice_revisions
    (tenant_id, invoice_id, event, revision, number_before, number_after, total_before, total_after, reason, details, actor)
  values
    (inv.tenant_id, inv.id, 'reissued', v_rev, inv.invoice_number, v_number, coalesce(v_prev_total, inv.total), v_total,
     btrim(_reason),
     jsonb_build_object('lines', v_lines, 'claim_route', v_route,
                        'ndis_claims_updated', v_claims_updated, 'ndis_claims_created', v_claims_created,
                        'ndis_claims_removed', v_claims_removed, 'ndis_claim_errors', v_claim_errors,
                        'claims_not_changed', v_mismatch, 'pm_review_id', v_pm, 'pm_review_error', v_pm_error,
                        'warnings', to_jsonb(v_warnings)),
     auth.uid());
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (inv.tenant_id, auth.uid(), 'weekly_invoice_reissued', 'invoice', inv.id,
          jsonb_build_object('number_before', inv.invoice_number, 'number_after', v_number, 'revision', v_rev,
                             'total_before', coalesce(v_prev_total, inv.total), 'total_after', v_total,
                             'reason', btrim(_reason), 'warnings', to_jsonb(v_warnings)));
  if array_length(v_warnings, 1) > 0 then
    perform public._notify_tenant_managers(inv.tenant_id, format('Re-issued invoice %s needs attention', v_number),
      array_to_string(v_warnings, ' '), 'warning', '/finance');
  end if;

  return jsonb_build_object('reissued', true, 'invoice_id', inv.id, 'invoice_number', v_number,
    'number_before', inv.invoice_number, 'revision', v_rev,
    'total_before', coalesce(v_prev_total, inv.total), 'total', v_total, 'lines', v_lines, 'claim_route', v_route,
    'ndis_claims_updated', v_claims_updated, 'ndis_claims_created', v_claims_created,
    'ndis_claims_removed', v_claims_removed, 'ndis_claim_errors', v_claim_errors,
    'claims_not_changed', v_mismatch, 'pm_review_id', v_pm, 'pm_review_error', v_pm_error,
    'warnings', to_jsonb(v_warnings));
end $function$


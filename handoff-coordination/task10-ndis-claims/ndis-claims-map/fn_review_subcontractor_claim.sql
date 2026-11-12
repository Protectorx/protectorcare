CREATE OR REPLACE FUNCTION public.review_subcontractor_claim(_claim_id uuid, _decision text, _gross numeric DEFAULT NULL::numeric, _fee_pct numeric DEFAULT NULL::numeric, _fee_tier text DEFAULT NULL::text, _note text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare v_uid uuid := auth.uid(); r public.subcontractor_shift_claims;
        v_tier text; v_frac numeric;
        v_gross numeric; v_fee_pct numeric; v_fee numeric; v_remit numeric; v_remit_id uuid;
        v_invoice_id uuid; v_invoice_no text; v_hours numeric; v_unit numeric;
        v_pname text; v_item text; v_bucket uuid; v_code text;
        v_umbrella_invoiced boolean := false; v_ndis_drafted boolean := false;
        v_cfg jsonb; v_plan uuid; v_class_id uuid; v_route text; v_prefix text;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  select * into r from public.subcontractor_shift_claims where id = _claim_id for update;
  if r.id is null then raise exception 'claim_not_found'; end if;
  if not (public.get_user_tenant_id(v_uid) = r.tenant_id
      and (public.has_role(v_uid,'manager'::app_role) or public.has_role(v_uid,'company_admin'::app_role) or public.has_role(v_uid,'platform_admin'::app_role))) then
    raise exception 'not_authorised';
  end if;
  if r.status <> 'pending_review' then raise exception 'already_reviewed'; end if;

  if _decision = 'reject' then
    update public.subcontractor_shift_claims
      set status='rejected', review_note=_note, reviewed_by=v_uid, reviewed_at=now(), updated_at=now()
      where id=_claim_id;
    return jsonb_build_object('status', 'reject');
  elsif _decision <> 'authorize' then
    raise exception 'invalid decision';
  end if;

  if _gross is null or _gross <= 0 then raise exception 'a positive gross claim amount is required'; end if;
  v_gross := round(_gross, 2);

  -- Tier recorded for history only; the fee is flat.
  v_tier := lower(coalesce(_fee_tier, 'direct'));
  if v_tier not in ('direct','sil','sleepover','group','coordination') then v_tier := 'direct'; end if;
  v_frac := public.umbrella_fee_fraction();
  v_fee_pct := round(v_frac * 100, 2);
  v_fee := round(v_gross * v_frac, 2);
  v_remit := round(v_gross - v_fee, 2);

  insert into public.provider_remittances (tenant_id, provider_id, client_id, shift_id, gross_amount,
    platform_fee_pct, platform_fee_amount, remittance_amount, status, created_by, fee_tier)
  values (r.tenant_id, r.provider_id, r.participant_id, r.shift_id, v_gross,
    v_fee_pct, v_fee, v_remit, 'pending', v_uid, v_tier)
  returning id into v_remit_id;

  update public.subcontractor_shift_claims
    set status='authorized', review_note=_note, reviewed_by=v_uid, reviewed_at=now(), remittance_id=v_remit_id, updated_at=now()
    where id=_claim_id;

  begin
    v_hours := r.hours;
    v_unit  := case when coalesce(v_hours,0) > 0 then round(v_gross / v_hours, 2) else v_gross end;
    if coalesce(v_hours,0) <= 0 then v_hours := 1; end if;

    select ndis_support_item_number into v_item from public.client_shifts where id = r.shift_id;
    if v_item is null
       and r.service_type is not null
       and lower(r.service_type) not in ('direct','sil','sleepover','group','coordination') then
      v_item := r.service_type;
    end if;

    select name into v_pname from public.clients where id = r.participant_id;

    -- Route from the participant's ENGAGEMENT classification as at the service date (Phase 0).
    select cp.id into v_plan from public.care_plans cp
     where cp.client_id = r.participant_id
       and r.shift_date between cp.plan_start_date and cp.plan_end_date
     order by cp.created_at limit 1;
    v_cfg := case when v_plan is null then null else public.resolve_engagement_config(v_plan, r.shift_date) end;
    v_route := coalesce(v_cfg->>'claim_route', 'none');
    v_prefix := coalesce(v_cfg->>'invoice_prefix', 'NDIS');
    v_class_id := nullif(v_cfg->>'classification_id','')::uuid;

    v_invoice_no := public.next_invoice_number(r.tenant_id, v_prefix);

    insert into public.invoices
      (tenant_id, invoice_number, subtotal, tax_amount, total, due_date, created_by,
       source_type, source_id, reference, notes, engagement_classification_id)
    values
      (r.tenant_id, v_invoice_no, v_gross, 0, v_gross, (current_date + 14), v_uid,
       'subcontractor_claim', _claim_id, coalesce(v_pname, 'Participant'),
       format('Subcontractor delivery on %s, authorised via claim review. Route %s.',
              r.shift_date, v_route),
       v_class_id)
    on conflict (tenant_id, source_type, source_id) where (deleted_at is null and source_type is not null and source_id is not null)
    do nothing
    returning id into v_invoice_id;

    if v_invoice_id is not null then
      v_umbrella_invoiced := true;

      insert into public.invoice_line_items
        (tenant_id, invoice_id, description, quantity, unit_price, tax_rate, service_date, support_item_number, sort_order)
      values
        (r.tenant_id, v_invoice_id,
         format('Subcontracted support %s(%sh)', coalesce('['||v_item||'] ',''), v_hours),
         v_hours, v_unit, 0, r.shift_date, v_item, 1);

      if v_route = 'plan_manager_invoice' then
        begin perform public.ensure_pm_invoice_review(v_invoice_id); exception when others then null; end;
      end if;

      if v_item is not null and v_route = 'ndia_proda' and not exists (
        select 1 from public.ndis_claims where tenant_id = r.tenant_id and shift_id = r.shift_id
      ) then
        begin
          insert into public.ndis_claims
            (tenant_id, client_id, support_item_number, quantity, unit_price, total,
             claim_date, status, invoice_id, shift_id, notes, engagement_classification_id)
          values
            (r.tenant_id, r.participant_id, v_item, v_hours, v_unit, v_gross,
             r.shift_date, 'draft', v_invoice_id, r.shift_id,
             format('Auto-drafted from authorised subcontractor claim %s', _claim_id), v_class_id);
          v_ndis_drafted := true;
        exception when others then
          insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
          values (r.tenant_id, v_uid, 'claim_ndis_draft_failed', 'subcontractor_shift_claims', _claim_id,
                  jsonb_build_object('error', sqlerrm));
        end;
      end if;

      v_code := public.ndis_item_bucket_code(v_item);
      select b.id into v_bucket from public.funding_buckets b
      where b.client_id = r.participant_id and coalesce(b.is_active, true)
        and (v_code is null or b.category_code = v_code)
      order by b.created_at limit 1;
      if v_bucket is not null then
        insert into public.budget_ledger
          (tenant_id, client_id, funding_bucket_id, entry_type, amount,
           source_type, source_id, invoice_id, idempotency_key, description, created_by)
        values
          (r.tenant_id, r.participant_id, v_bucket, 'debit', v_gross,
           'subcontractor_claim', _claim_id, v_invoice_id, 'debit:claim:' || _claim_id::text,
           'Participant budget debit (subcontractor claim)', v_uid)
        on conflict (idempotency_key) where idempotency_key is not null do nothing;
      end if;

      insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
      values (r.tenant_id, v_uid, 'umbrella_invoice_from_claim', 'invoice', v_invoice_id,
              jsonb_build_object('claim_id', _claim_id, 'participant_id', r.participant_id,
                                 'gross', v_gross, 'item', v_item, 'claim_route', v_route,
                                 'fee_pct', v_fee_pct, 'fee_model', 'flat',
                                 'ndia_claim_drafted', v_ndis_drafted));
    end if;
  exception when others then
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    values (r.tenant_id, v_uid, 'umbrella_invoice_from_claim_failed', 'subcontractor_shift_claims', _claim_id,
            jsonb_build_object('error', sqlerrm));
  end;

  return jsonb_build_object(
    'status', 'authorize', 'remittance_id', v_remit_id, 'fee_pct', v_fee_pct, 'fee_tier', v_tier,
    'umbrella_invoiced', v_umbrella_invoiced, 'invoice_id', v_invoice_id,
    'ndia_claim_drafted', v_ndis_drafted, 'item', v_item, 'claim_route', v_route);
end; $function$


-- Audit follow-up #3: the umbrella invoice/claim from an authorised subcontractor claim must
-- carry the REAL NDIS line item, and PRTCAS must only lodge an NDIA (PRODA) claim for
-- agency-managed participants.
--
-- Two distinct concepts were being conflated onto one field:
--   * FEE TIER ('direct'/'sil'/'sleepover'/'group'/'coordination') — drives the umbrella fee %.
--   * NDIS LINE ITEM ('01_011_0107_1_1' …)                          — the thing you claim/invoice.
-- tg_stage_subcontractor_claim stored COALESCE(service_type, ndis_support_item_number), preferring
-- the tier keyword, so when a tier was set the real item was discarded and the claim carried
-- 'direct' as its "item" — which would produce an NDIA claim with a junk item code (rejection).
--
-- Fix: keep using the tier keyword for the remittance fee (its correct job), but read the ACTUAL
-- ndis_support_item_number from the subcontractor's shift for the invoice line and NDIA claim.
-- (The function is SECURITY DEFINER, so it can read the sub's own-tenant shift by id.)
--
-- And gate the NDIA claim on management type:
--   ndia_managed  → draft the NDIA/PRODA claim (PRTCAS lodges).
--   plan_managed  → no NDIA claim; the plan-manager review queue is the collection route
--                   (ensure_pm_invoice_review is already called).
--   self_managed  → no NDIA claim; the participant pays PRTCAS's invoice directly.
--   NULL/unknown  → no NDIA claim (a wrong PRODA lodgement is worse than a draft an operator can
--                   add). The invoice still exists for manual handling.
-- The participant-budget debit still happens for every management type (their plan is consumed
-- regardless of who administers payment) — only when a matching bucket exists.

create or replace function public.review_subcontractor_claim(
  _claim_id uuid, _decision text, _gross numeric default null,
  _fee_pct numeric default null, _fee_tier text default null, _note text default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_uid uuid := auth.uid(); r public.subcontractor_shift_claims;
        v_tier text; v_sched jsonb; v_flat numeric; v_base numeric; v_complex boolean; v_frac numeric;
        v_gross numeric; v_fee_pct numeric; v_fee numeric; v_remit numeric; v_remit_id uuid;
        v_invoice_id uuid; v_invoice_no text; v_hours numeric; v_unit numeric;
        v_pname text; v_item text; v_mgmt text; v_bucket uuid; v_code text;
        v_umbrella_invoiced boolean := false; v_ndis_drafted boolean := false;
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

  -- FEE TIER → remittance fee % (unchanged; the tier keyword is the correct input here).
  v_tier := lower(coalesce(_fee_tier, 'direct'));
  if v_tier not in ('direct','sil','sleepover','group','coordination') then v_tier := 'direct'; end if;
  select umbrella_fee_schedule, umbrella_fee_percent into v_sched, v_flat from public.tenants where id = r.tenant_id;
  v_base := nullif(v_sched->>v_tier, '')::numeric;
  if v_base is null or v_base <= 0 or v_base >= 1 then
    v_base := case v_tier when 'direct' then 0.17 when 'coordination' then 0.15 else 0.20 end;
    if v_tier = 'direct' and v_flat is not null and v_flat > 0 and v_flat < 1 then v_base := v_flat; end if;
  end if;
  select is_complex into v_complex from public.clients where id = r.participant_id;
  v_frac := v_base + case when v_complex then 0.02 else 0 end;
  if v_frac >= 1 then v_frac := 0.99; end if;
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

    -- REAL NDIS line item: from the subcontractor's shift first; fall back to the claim's
    -- service_type ONLY if it isn't a fee-tier keyword (i.e. staging happened to store an item).
    select ndis_support_item_number into v_item from public.client_shifts where id = r.shift_id;
    if v_item is null
       and r.service_type is not null
       and lower(r.service_type) not in ('direct','sil','sleepover','group','coordination') then
      v_item := r.service_type;
    end if;

    select name, plan_management_type::text into v_pname, v_mgmt from public.clients where id = r.participant_id;

    v_invoice_no := public.next_invoice_number(r.tenant_id, 'INV-CARE');

    insert into public.invoices
      (tenant_id, invoice_number, subtotal, tax_amount, total, due_date, created_by,
       source_type, source_id, reference, notes)
    values
      (r.tenant_id, v_invoice_no, v_gross, 0, v_gross, (current_date + 14), v_uid,
       'subcontractor_claim', _claim_id, coalesce(v_pname, 'Participant'),
       format('Subcontractor delivery on %s, authorised via claim review. NDIS-claimable %s.',
              r.shift_date, v_gross))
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

      begin perform public.ensure_pm_invoice_review(v_invoice_id); exception when others then null; end;

      -- NDIA claim ONLY for agency-managed participants, and only with a real line item.
      if v_item is not null and v_mgmt = 'ndia_managed' and not exists (
        select 1 from public.ndis_claims where tenant_id = r.tenant_id and shift_id = r.shift_id
      ) then
        begin
          insert into public.ndis_claims
            (tenant_id, client_id, support_item_number, quantity, unit_price, total,
             claim_date, status, invoice_id, shift_id, notes)
          values
            (r.tenant_id, r.participant_id, v_item, v_hours, v_unit, v_gross,
             r.shift_date, 'draft', v_invoice_id, r.shift_id,
             format('Auto-drafted from authorised subcontractor claim %s', _claim_id));
          v_ndis_drafted := true;
        exception when others then
          insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
          values (r.tenant_id, v_uid, 'claim_ndis_draft_failed', 'subcontractor_shift_claims', _claim_id,
                  jsonb_build_object('error', sqlerrm));
        end;
      end if;

      -- Debit the participant's budget (all management types; only if a bucket exists). Uses the
      -- REAL item to resolve the funding category, so a tier keyword can no longer mis-route it.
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
                                 'gross', v_gross, 'item', v_item, 'management', v_mgmt,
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
    'ndia_claim_drafted', v_ndis_drafted, 'item', v_item, 'management', v_mgmt);
end; $$;

comment on function public.review_subcontractor_claim(uuid,text,numeric,numeric,text,text) is
  'Authorise/reject a subcontractor mirror-delivery claim. On authorise: pay the subcontractor (remittance, fee from the tier keyword), and raise the umbrella-side participant invoice in the umbrella tenant carrying the REAL NDIS line item (read from the sub''s shift, not the fee-tier keyword). NDIA/PRODA claim is drafted only for ndia_managed participants; plan_managed goes to PM review, self_managed pays the invoice. Budget debit for all when a bucket exists.';

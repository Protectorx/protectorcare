-- Completes audit finding #2 (subcontractor authorization) for the MIRROR-delivery model.
--
-- Background: a subcontractor logs a delivery in THEIR OWN tenant against a mirror client;
-- stage_subcontractor_claim copies it into subcontractor_shift_claims with tenant_id = the
-- UMBRELLA (PRTCAS) tenant, participant_id = the REAL participant (umbrella tenant), and
-- shift_id = the sub's own-tenant mirror shift. Authorising the claim paid the subcontractor
-- (provider_remittances) but PRTCAS never invoiced the participant or drafted an NDIS claim — so
-- the umbrella paid out and could never claim back. (An earlier attempt closed this by calling
-- bill_completed_shift on shift_id — WRONG: that shift is in the subcontractor's tenant, so it
-- produced records in the wrong workspace. Reverted.)
--
-- The correct fix operates ENTIRELY in the umbrella tenant, against the real participant, keyed to
-- the CLAIM — never the sub's shift:
--   * invoice: tenant = claim.tenant_id (umbrella), source_type 'subcontractor_claim',
--     source_id = claim id → idempotent via idx_invoices_source_dedup.
--   * NDIS claim draft: tenant = umbrella, client_id = real participant. PRTCAS is the registered
--     provider of record, so enforce_claim_registration passes. Best-effort — a refusal alerts,
--     never blocks the payout/authorization that already succeeded.
--   * budget debit against the participant's bucket, idempotency 'debit:claim:<id>'.
-- Amount is the reviewed gross (what NDIA pays PRTCAS): the participant's plan is consumed by the
-- full gross; the fee split lives only in the remittance to the sub.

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
        v_pname text; v_item text; v_bucket uuid; v_umbrella_invoiced boolean := false;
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

  -- ── authorize ──────────────────────────────────────────────────────────────────────────
  if _gross is null or _gross <= 0 then raise exception 'a positive gross claim amount is required'; end if;
  v_gross := round(_gross, 2);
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

  -- 1. Pay the subcontractor (unchanged).
  insert into public.provider_remittances (tenant_id, provider_id, client_id, shift_id, gross_amount,
    platform_fee_pct, platform_fee_amount, remittance_amount, status, created_by, fee_tier)
  values (r.tenant_id, r.provider_id, r.participant_id, r.shift_id, v_gross,
    v_fee_pct, v_fee, v_remit, 'pending', v_uid, v_tier)
  returning id into v_remit_id;

  update public.subcontractor_shift_claims
    set status='authorized', review_note=_note, reviewed_by=v_uid, reviewed_at=now(), remittance_id=v_remit_id, updated_at=now()
    where id=_claim_id;

  -- 2. NEW: umbrella-side participant invoice + NDIS claim + budget debit, all in r.tenant_id
  --    (umbrella) against r.participant_id (the real participant). Keyed to the claim, never the
  --    sub's shift. Best-effort: a failure here must not unwind the payout/authorization above.
  begin
    v_hours := r.hours;
    v_unit  := case when coalesce(v_hours,0) > 0 then round(v_gross / v_hours, 2) else v_gross end;
    if coalesce(v_hours,0) <= 0 then v_hours := 1; end if;
    v_item  := nullif(r.service_type, '');
    select name into v_pname from public.clients where id = r.participant_id;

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

      -- PM review enrolment if the participant is plan-managed (no-op otherwise).
      begin perform public.ensure_pm_invoice_review(v_invoice_id); exception when others then null; end;

      -- NDIS claim draft in the umbrella tenant, against the real participant.
      if v_item is not null and not exists (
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
        exception when others then
          insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
          values (r.tenant_id, v_uid, 'claim_ndis_draft_failed', 'subcontractor_shift_claims', _claim_id,
                  jsonb_build_object('error', sqlerrm));
        end;
      end if;

      -- Debit the participant's budget for the full gross consumed from their plan.
      select b.id into v_bucket from public.funding_buckets b
      where b.client_id = r.participant_id and coalesce(b.is_active, true)
        and (public.ndis_item_bucket_code(v_item) is null or b.category_code = public.ndis_item_bucket_code(v_item))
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
              jsonb_build_object('claim_id', _claim_id, 'participant_id', r.participant_id, 'gross', v_gross));
    end if;
  exception when others then
    -- Payout + authorization stand; surface the umbrella-invoicing failure for follow-up.
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    values (r.tenant_id, v_uid, 'umbrella_invoice_from_claim_failed', 'subcontractor_shift_claims', _claim_id,
            jsonb_build_object('error', sqlerrm));
  end;

  return jsonb_build_object(
    'status', 'authorize', 'remittance_id', v_remit_id, 'fee_pct', v_fee_pct, 'fee_tier', v_tier,
    'umbrella_invoiced', v_umbrella_invoiced, 'invoice_id', v_invoice_id);
end; $$;

comment on function public.review_subcontractor_claim(uuid,text,numeric,numeric,text,text) is
  'Authorise/reject a subcontractor mirror-delivery claim. On authorise: pay the subcontractor (remittance) AND raise the umbrella-side participant invoice + NDIS claim draft + budget debit in the umbrella tenant against the real participant, keyed to the claim (never the sub''s own-tenant shift). Umbrella-invoicing is best-effort and never unwinds the payout.';

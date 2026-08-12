-- PHASE 2: umbrella platform fee becomes a FLAT 18% (subcontractor receives 82%).
-- Operator ruling 2026-08-10, superseding the tiered schedule (direct 17% / SIL 20% / sleepover 20% /
-- group 20% / coordination 15%, plus a +2% complex-RP levy).
--
-- Scope decisions:
--   * The fee TIER is still classified and recorded on provider_remittances.fee_tier — useful for
--     reporting and dispute history. It no longer drives the rate.
--   * History is NOT recomputed: existing remittances keep the rate they were written with, per the
--     spec's own "no retroactive re-routing" principle. (At cutover: 0 remittances, 42 tenants all on
--     the 0.17 default, 0 tenants with a custom schedule — nothing to migrate, no money moved.)
--   * tenants.umbrella_fee_percent / umbrella_fee_schedule are retained for interpretability but no
--     longer influence pricing. umbrella_fee_fraction() is the single source of truth, so a config
--     edit cannot silently change what a subcontractor is paid.
--
-- bill_completed_shift and review_subcontractor_claim are re-emitted here with the flat fee. Every
-- other guard (engagement/classification gate, authorisation gate, strict-overnight hours, funding
-- debit, two-strike hold) is carried over unchanged from Phase 0/1.

create or replace function public.umbrella_fee_fraction()
returns numeric
language sql
immutable
as $$ select 0.18::numeric $$;

comment on function public.umbrella_fee_fraction() is
  'The single umbrella platform fee fraction (flat 18%; subcontractor receives 82%). One source of truth for every server-side fee calculation — change it here, not in each billing function.';

alter table public.tenants alter column umbrella_fee_percent set default 0.18;
update public.tenants set umbrella_fee_percent = 0.18 where umbrella_fee_percent is distinct from 0.18;

comment on column public.tenants.umbrella_fee_percent is
  'RETAINED FOR HISTORY ONLY. The umbrella fee is a flat 18% resolved by umbrella_fee_fraction(); this column no longer influences pricing.';
comment on column public.tenants.umbrella_fee_schedule is
  'RETAINED FOR HISTORY ONLY. Per-service-type umbrella pricing is retired — the fee is a flat 18%.';

-- ---------------------------------------------------------------------------
-- bill_completed_shift — flat fee (all other guards unchanged from Phase 0)
-- ---------------------------------------------------------------------------
create or replace function public.bill_completed_shift(_shift_id uuid, _actor uuid DEFAULT NULL::uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  s record;
  v_provider uuid;
  v_hours numeric;
  v_total numeric;
  v_invoice_id uuid;
  v_invoice_number text;
  v_prefix text;
  v_partner uuid;
  v_billing_name text;
  v_claim_created boolean := false;
  v_claim_error text := null;
  v_bucket uuid;
  v_code text;
  v_debited boolean := false;
  v_remit boolean := false;
  v_fee_tier text; v_fee_frac numeric; v_fee numeric; v_remit_amt numeric;
  v_on_hold boolean := false;
  v_desc text;
  v_eng jsonb; v_cfg jsonb; v_plan uuid; v_class_id uuid; v_route text;
begin
  select cs.*, c.name as client_name
    into s
  from public.client_shifts cs
  join public.clients c on c.id = cs.client_id
  where cs.id = _shift_id;
  if not found then return jsonb_build_object('billed', false, 'reason', 'shift_not_found'); end if;
  if s.status <> 'completed' then
    return jsonb_build_object('billed', false, 'reason', 'not_completed');
  end if;
  if coalesce(s.segment, 'ndis') not in ('ndis', 'aged_care') then
    return jsonb_build_object('billed', false, 'reason', 'segment_not_billable');
  end if;

  -- ---- ENGAGEMENT + CLASSIFICATION GATE (replaces client-level mgmt/segment routing) ----
  v_eng := public.resolve_shift_engagement(_shift_id);
  if not coalesce((v_eng->>'resolved')::boolean, false) then
    perform public._raise_shift_alert(s.tenant_id, _shift_id, s.client_id, s.employee_id,
      'engagement_unresolved', 'high',
      'Shift not billed: engagement could not be determined',
      format('%s — %s: %s. Bind the shift to the correct plan/package before billing.',
             s.client_name, s.shift_date, v_eng->>'reason'));
    return jsonb_build_object('billed', false, 'reason', v_eng->>'reason');
  end if;
  v_plan := (v_eng->>'care_plan_id')::uuid;

  -- Classification AS AT THE SERVICE DATE governs — not the client's current state.
  v_cfg := public.resolve_engagement_config(v_plan, s.shift_date);
  if not coalesce((v_cfg->>'claimable')::boolean, false) then
    perform public._raise_shift_alert(s.tenant_id, _shift_id, s.client_id, s.employee_id,
      'classification_not_claimable', 'high',
      'Shift not billed: engagement classification is not confirmed',
      format('%s — %s: %s. Confirm the programme and management type on the plan, then billing will retry.',
             s.client_name, s.shift_date, coalesce(v_cfg->>'reason','not claimable')));
    return jsonb_build_object('billed', false, 'reason', coalesce(v_cfg->>'reason','classification_not_claimable'));
  end if;
  v_class_id := nullif(v_cfg->>'classification_id','')::uuid;
  v_route    := v_cfg->>'claim_route';
  v_prefix   := coalesce(v_cfg->>'invoice_prefix', 'NDIS');

  v_provider := null;
  if s.employee_id is not null then
    select e.provider_id into v_provider from public.employees e where e.id = s.employee_id;
  end if;
  if v_provider is null and s.delivered_by_entity_id is not null then
    select be.provider_id into v_provider
    from public.business_entities be where be.id = s.delivered_by_entity_id;
  end if;

  if v_provider is not null and coalesce(s.authorization_status, 'pending') <> 'authorized' then
    update public.client_shifts
    set subcontractor_liability = true, updated_at = now()
    where id = _shift_id and coalesce(subcontractor_liability, false) = false;

    begin
      perform public.record_contractor_fault(
        s.tenant_id, v_provider, 'unauthorized_delivery',
        format('Shift on %s delivered without SC+PRTCAS authorization', s.shift_date),
        _shift_id, s.employee_id);
    exception when others then null;
    end;

    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    values (s.tenant_id, _actor, 'subcontractor_liability_unauthorized', 'client_shift', _shift_id,
            jsonb_build_object('client', s.client_name, 'authorization_status', s.authorization_status));

    perform public._raise_shift_alert(s.tenant_id, _shift_id, s.client_id, s.employee_id,
      'unauthorized_subcontractor', 'high',
      'Shift not billed: subcontractor not authorized',
      format('%s — %s. The subcontractor bears the cost until the support coordinator and PRTCAS authorize the shift.',
             s.client_name, s.shift_date));

    return jsonb_build_object('billed', false, 'reason', 'unauthorized_subcontractor');
  end if;

  if coalesce(s.unit_price, 0) <= 0 then
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    values (s.tenant_id, _actor, 'invoice_skipped_no_rate', 'client_shift', _shift_id,
            jsonb_build_object('reason', 'no_ndis_unit_price', 'client', s.client_name));
    perform public._raise_shift_alert(s.tenant_id, _shift_id, s.client_id, s.employee_id,
      'billing_blocked_no_rate', 'medium',
      'Shift not billed: no price set',
      format('%s — %s. Set the support-item price (NDIS price guide), then billing will retry automatically.',
             s.client_name, s.shift_date));
    return jsonb_build_object('billed', false, 'reason', 'no_unit_price');
  end if;

  select round(sum(a.worked_hours)::numeric, 2) into v_hours
  from public.client_attendance a
  where a.shift_id = _shift_id and a.worked_hours is not null;
  if v_hours is null or v_hours <= 0 then
    v_hours := round((extract(epoch from (
      (s.shift_date + s.end_time + case when s.end_time < s.start_time then interval '24 hours' else interval '0' end)
      - (s.shift_date + s.start_time)
    )) / 3600.0)::numeric, 2);
  end if;
  if v_hours is null or v_hours <= 0 then
    perform public._raise_shift_alert(s.tenant_id, _shift_id, s.client_id, s.employee_id,
      'billing_blocked_no_hours', 'medium',
      'Shift not billed: no worked hours',
      format('%s — %s has no attendance hours and no usable rostered span.', s.client_name, s.shift_date));
    return jsonb_build_object('billed', false, 'reason', 'no_hours');
  end if;

  v_total := round(v_hours * s.unit_price, 2);
  if v_total <= 0 then
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    values (s.tenant_id, _actor, 'invoice_skipped_zero_total', 'client_shift', _shift_id,
            jsonb_build_object('hours', v_hours, 'unit_price', s.unit_price));
    return jsonb_build_object('billed', false, 'reason', 'zero_total');
  end if;

  select id into v_invoice_id from public.invoices
  where tenant_id = s.tenant_id and source_type = 'client_shift' and source_id = _shift_id
    and deleted_at is null;
  if v_invoice_id is not null then
    return jsonb_build_object('billed', true, 'invoice_id', v_invoice_id, 'existing', true);
  end if;

  select coalesce(nullif(trim(cp.plan_manager), ''), nullif(trim(cp.support_coordinator), ''))
    into v_billing_name
  from public.care_plans cp
  where cp.id = v_plan;

  if v_billing_name is not null then
    select id into v_partner from public.partners
    where tenant_id = s.tenant_id and name = v_billing_name and deleted_at is null limit 1;
    if v_partner is null then
      insert into public.partners (tenant_id, name, is_customer, is_vendor, notes, created_by)
      values (s.tenant_id, v_billing_name, true, false,
              'Auto-created from care plan billing contact (server-side billing)', _actor)
      returning id into v_partner;
    end if;
  end if;

  v_invoice_number := public.next_invoice_number(s.tenant_id, v_prefix);
  v_desc := case when s.ndis_support_item_number is not null
                 then format('NDIS %s: %s (%sh)', s.ndis_support_item_number, s.client_name, v_hours)
                 else format('Care shift: %s (%sh)', s.client_name, v_hours) end;

  insert into public.invoices
    (tenant_id, invoice_number, subtotal, tax_amount, total, due_date, created_by,
     source_type, source_id, partner_id, reference, notes, engagement_classification_id)
  values
    (s.tenant_id, v_invoice_number, v_total, 0, v_total,
     (current_date + 14), _actor, 'client_shift', _shift_id, v_partner, s.client_name,
     format('%s care shift%s: %s on %s. %sh x $%s/h = $%s. (server-billed, route %s)',
            case when v_cfg->>'program' = 'aged_care' then 'Aged-care' else 'NDIS' end,
            case when s.ndis_support_item_number is not null then ' [' || s.ndis_support_item_number || ']' else '' end,
            s.client_name, s.shift_date, v_hours, s.unit_price, v_total, v_route),
     v_class_id)
  on conflict (tenant_id, source_type, source_id) where (deleted_at is null and source_type is not null and source_id is not null)
  do nothing
  returning id into v_invoice_id;

  if v_invoice_id is null then
    select id into v_invoice_id from public.invoices
    where tenant_id = s.tenant_id and source_type = 'client_shift' and source_id = _shift_id
      and deleted_at is null;
    return jsonb_build_object('billed', true, 'invoice_id', v_invoice_id, 'existing', true);
  end if;

  -- Plan-manager review queue only where the route actually collects via a plan manager.
  if v_route = 'plan_manager_invoice' then
    begin
      perform public.ensure_pm_invoice_review(v_invoice_id);
    exception when others then null;
    end;
  end if;

  insert into public.invoice_items (invoice_id, description, quantity, unit_price, total)
  values (v_invoice_id, v_desc || ' — ' || s.shift_date, v_hours, s.unit_price, v_total);

  insert into public.invoice_line_items
    (tenant_id, invoice_id, description, quantity, unit_price, tax_rate, service_date, sort_order)
  values (s.tenant_id, v_invoice_id, v_desc, v_hours, s.unit_price, 0, s.shift_date, 1);

  -- NDIA/PRODA lodgement only when the resolved ROUTE says so (was: client-level mgmt type).
  if s.ndis_support_item_number is not null and v_route = 'ndia_proda' then
    if exists (select 1 from public.ndis_claims where tenant_id = s.tenant_id and shift_id = _shift_id) then
      v_claim_created := true;
    else
      begin
        insert into public.ndis_claims
          (tenant_id, client_id, support_item_number, quantity, unit_price, total,
           claim_date, status, invoice_id, shift_id, notes, engagement_classification_id)
        values
          (s.tenant_id, s.client_id, s.ndis_support_item_number, v_hours, s.unit_price, v_total,
           s.shift_date, 'draft', v_invoice_id, _shift_id,
           format('Auto-generated from completed shift on %s (server-billed)', s.shift_date),
           v_class_id);
        v_claim_created := true;
      exception when others then
        v_claim_error := sqlerrm;
        perform public._raise_shift_alert(s.tenant_id, _shift_id, s.client_id, s.employee_id,
          'claim_draft_failed', 'medium',
          'Invoice created but NDIS claim was refused',
          format('%s — %s: %s', s.client_name, s.shift_date, sqlerrm));
      end;
    end if;
  end if;

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (s.tenant_id, _actor, 'created', 'invoice', v_invoice_id,
          jsonb_build_object('invoice_number', v_invoice_number, 'source', 'client_shift',
                             'shift_id', _shift_id, 'ndis_support_item', s.ndis_support_item_number,
                             'rate_source', 'ndis_price_guide', 'ndis_claim_created', v_claim_created,
                             'claim_route', v_route, 'config_key', v_cfg->>'config_key',
                             'classification_id', v_class_id,
                             'classification_version', v_cfg->>'classification_version',
                             'care_plan_id', v_plan, 'billed_by', 'server'));

  v_code := public.ndis_item_bucket_code(s.ndis_support_item_number);
  select b.id into v_bucket from public.funding_buckets b
  where b.client_id = s.client_id and b.segment = coalesce(s.segment, 'ndis')
    and coalesce(b.is_active, true)
    and (v_code is null or b.category_code = v_code)
  order by b.created_at limit 1;

  if v_bucket is not null then
    begin
      insert into public.budget_ledger
        (tenant_id, client_id, funding_bucket_id, entry_type, amount,
         source_type, source_id, invoice_id, idempotency_key, description, created_by)
      values
        (s.tenant_id, s.client_id, v_bucket, 'debit', v_total,
         'invoice', v_invoice_id, v_invoice_id, 'debit:invoice:' || v_invoice_id::text,
         'Invoice debit (invoice)', _actor)
      on conflict (idempotency_key) where idempotency_key is not null do nothing;
      v_debited := true;
    exception when others then
      perform public._raise_shift_alert(s.tenant_id, _shift_id, s.client_id, s.employee_id,
        'budget_debit_failed', 'medium',
        'Invoice created but the budget was not debited',
        format('%s — %s: %s', s.client_name, s.shift_date, sqlerrm));
    end;
  end if;

  if v_provider is not null
     and not exists (select 1 from public.provider_remittances pr
                     where pr.shift_id = _shift_id
                        or (pr.invoice_id is not null and pr.invoice_id = v_invoice_id)) then
    begin
      -- FLAT fee. The tier is still recorded for reporting/dispute history but does not set the rate.
      v_fee_tier := public.classify_umbrella_fee_tier(s.ndis_support_item_number, s.notes, s.service_type);
      v_fee_frac := public.umbrella_fee_fraction();
      v_fee := round(v_total * v_fee_frac, 2);
      v_remit_amt := round(v_total - v_fee, 2);

      begin
        select public.contractor_on_hold(v_provider) into v_on_hold;
      exception when others then v_on_hold := false;
      end;

      insert into public.provider_remittances
        (tenant_id, provider_id, client_id, shift_id, invoice_id, gross_amount,
         platform_fee_pct, platform_fee_amount, remittance_amount, fee_tier, status, created_by)
      values
        (s.tenant_id, v_provider, s.client_id, _shift_id, v_invoice_id, v_total,
         round(v_fee_frac * 100, 2), v_fee, v_remit_amt, v_fee_tier,
         case when v_on_hold then 'held' else 'pending' end, _actor);
      v_remit := true;

      insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
      values (s.tenant_id, _actor, 'provider_remittance_created', 'provider_remittances', v_invoice_id,
              jsonb_build_object('provider_id', v_provider, 'gross', v_total,
                                 'fee_pct', round(v_fee_frac * 100, 2), 'fee', v_fee,
                                 'remittance', v_remit_amt, 'fee_tier', v_fee_tier,
                                 'fee_model', 'flat'));
    exception when others then
      perform public._raise_shift_alert(s.tenant_id, _shift_id, s.client_id, s.employee_id,
        'remittance_failed', 'high',
        'Invoice created but the subcontractor remittance was not recorded',
        format('%s — %s: %s', s.client_name, s.shift_date, sqlerrm));
    end;
  end if;

  update public.client_shifts set is_locked = true, locked_at = now() where id = _shift_id;
  update public.invoices set is_locked = true, locked_at = now() where id = v_invoice_id;

  return jsonb_build_object(
    'billed', true, 'invoice_id', v_invoice_id, 'invoice_number', v_invoice_number,
    'total', v_total, 'hours', v_hours,
    'claim_route', v_route, 'config_key', v_cfg->>'config_key',
    'classification_version', v_cfg->>'classification_version',
    'ndis_claim_created', v_claim_created, 'claim_error', v_claim_error,
    'budget_debited', v_debited, 'remittance_created', v_remit,
    'fee_pct', round(v_fee_frac * 100, 2));
end; $function$;

comment on function public.bill_completed_shift(uuid,uuid) is
  'Bills a completed shift. Routing comes from the ENGAGEMENT classification as at the SERVICE DATE; the umbrella fee is a FLAT 18% via umbrella_fee_fraction() (the recorded fee_tier is descriptive only).';

-- ---------------------------------------------------------------------------
-- review_subcontractor_claim — flat fee + engagement-routed umbrella invoice
-- ---------------------------------------------------------------------------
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
end; $$;

comment on function public.review_subcontractor_claim(uuid,text,numeric,numeric,text,text) is
  'Authorise/reject a subcontractor mirror-delivery claim. On authorise: pay the subcontractor (flat 18% platform fee, 82% remitted; the recorded fee_tier is descriptive only) and raise the umbrella-side participant invoice, routed from the participant engagement classification as at the service date. NDIA/PRODA claim only when the resolved route is ndia_proda.';

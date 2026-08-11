-- Coordinator Portal — PHASE 0 (slice 2 of 2): bind services to engagements, make `pending` BLOCK
-- money, and enforce the one-shift-at-a-time roster rule.
--
-- Depends on 20260811100000 (classification_configs / engagement_classifications / resolvers).
--
-- Three changes:
--   1. resolve_shift_engagement() — deterministic shift -> engagement resolution that BLOCKS on
--      ambiguity instead of guessing (same philosophy as the incident triage fail-safe).
--   2. bill_completed_shift() re-emitted to route from the CONFIG RESOLVER instead of client-level
--      fields: invoice prefix, PRODA-vs-invoice routing and claimability now come from the
--      engagement's classification AS AT THE SERVICE DATE. An unresolved/ambiguous/pending
--      engagement is not billable — it raises an operator alert rather than inventing a route.
--   3. HARD ROSTER RULE: a client can never hold two concurrent shifts (one shift, one worker, and
--      that shift is either NDIS or aged care). Enforced declaratively by an exclusion constraint,
--      so it is race-safe rather than a check some code path can skip.
--
-- SCOPE NOTE on the umbrella/mirror model: the constraint is keyed on client_id (the client ROW being
-- rostered). A subcontractor delivering in their own tenant does so against a MIRROR client row, so
-- this deliberately does NOT block a mirror shift running alongside the umbrella-side record — that
-- would break authorised subcontractor delivery. Cross-tenant de-duplication for the same real
-- participant is a separate decision, flagged rather than assumed.

-- ---------------------------------------------------------------------------
-- 1. Bind money records to the classification version that governed them
-- ---------------------------------------------------------------------------
alter table public.invoices
  add column if not exists engagement_classification_id uuid references public.engagement_classifications(id);
alter table public.ndis_claims
  add column if not exists engagement_classification_id uuid references public.engagement_classifications(id);

comment on column public.invoices.engagement_classification_id is
  'The engagement classification VERSION that governed this invoice, captured at billing time. Immutable evidence of which rules applied — a later re-classification never retro-changes it.';

-- ---------------------------------------------------------------------------
-- 2. Deterministic shift -> engagement resolution
-- ---------------------------------------------------------------------------
create or replace function public.resolve_shift_engagement(_shift_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare s record; v_plan uuid; v_n int; v_seg text;
begin
  select cs.id, cs.client_id, cs.care_plan_id, cs.shift_date, coalesce(cs.segment,'ndis') as segment
    into s
  from public.client_shifts cs where cs.id = _shift_id;
  if s.id is null then
    return jsonb_build_object('resolved', false, 'reason', 'shift_not_found');
  end if;

  -- (a) Explicit binding wins, provided it really is this client's engagement.
  if s.care_plan_id is not null then
    select cp.id into v_plan from public.care_plans cp
     where cp.id = s.care_plan_id and cp.client_id = s.client_id;
    if v_plan is not null then
      return jsonb_build_object('resolved', true, 'care_plan_id', v_plan, 'via', 'shift.care_plan_id');
    end if;
    return jsonb_build_object('resolved', false, 'reason', 'care_plan_not_for_client');
  end if;

  -- (b) Otherwise: the client's engagement(s) of the SAME programme covering the service date.
  v_seg := case when s.segment in ('aged_care','agedcare','hcp','sah') then 'aged_care' else s.segment end;
  select count(*) into v_n
  from public.care_plans cp
  where cp.client_id = s.client_id
    and case when coalesce(cp.segment, cp.plan_type) in ('aged_care','agedcare','hcp','sah')
             then 'aged_care' else coalesce(cp.segment, cp.plan_type) end = v_seg
    and s.shift_date between cp.plan_start_date and cp.plan_end_date;

  if v_n = 0 then
    return jsonb_build_object('resolved', false, 'reason', 'no_engagement_for_service_date');
  elsif v_n > 1 then
    -- Never guess between concurrent engagements — the operator must bind the shift explicitly.
    return jsonb_build_object('resolved', false, 'reason', 'ambiguous_engagement', 'candidates', v_n);
  end if;

  select cp.id into v_plan
  from public.care_plans cp
  where cp.client_id = s.client_id
    and case when coalesce(cp.segment, cp.plan_type) in ('aged_care','agedcare','hcp','sah')
             then 'aged_care' else coalesce(cp.segment, cp.plan_type) end = v_seg
    and s.shift_date between cp.plan_start_date and cp.plan_end_date;
  return jsonb_build_object('resolved', true, 'care_plan_id', v_plan, 'via', 'derived_from_segment_and_date');
end; $$;

comment on function public.resolve_shift_engagement(uuid) is
  'Resolves the engagement (care_plans row) a shift belongs to: the shift''s explicit care_plan_id if it belongs to the client, else the single same-programme engagement covering the service date. Returns resolved=false with reason ambiguous_engagement when a client holds concurrent engagements — callers must refuse to bill rather than pick one.';

revoke all on function public.resolve_shift_engagement(uuid) from public, anon;
grant execute on function public.resolve_shift_engagement(uuid) to authenticated, service_role;

-- Backfill the explicit link wherever it is unambiguous, so existing shifts stop relying on derivation.
update public.client_shifts cs
   set care_plan_id = (public.resolve_shift_engagement(cs.id) ->> 'care_plan_id')::uuid
 where cs.care_plan_id is null
   and (public.resolve_shift_engagement(cs.id) ->> 'resolved')::boolean is true;

-- ---------------------------------------------------------------------------
-- 3. HARD ROSTER RULE — one shift per client at a time, across programmes
-- ---------------------------------------------------------------------------
create extension if not exists btree_gist;

-- Immutable span helper (handles overnight shifts, matching the billing/hours logic: a STRICT
-- end < start means the shift crosses midnight; end = start is a zero-length data-entry slip).
create or replace function public.shift_span(_shift_date date, _start time, _end time)
returns tsrange
language sql
immutable
as $$
  select tsrange(
    (_shift_date + _start),
    (_shift_date + _end + case when _end < _start then interval '24 hours' else interval '0' end),
    '[)');
$$;

comment on function public.shift_span(date,time,time) is
  'Immutable half-open [start,end) timestamp range for a shift, adding 24h only for a STRICT overnight (end < start). Used by the no-overlap exclusion constraint.';

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'client_shifts_no_client_overlap'
      and conrelid = 'public.client_shifts'::regclass
  ) then
    alter table public.client_shifts
      add constraint client_shifts_no_client_overlap
      exclude using gist (
        client_id with =,
        public.shift_span(shift_date, start_time, end_time) with &&
      )
      where (status <> 'cancelled' and coalesce(is_demo_data,false) = false);
  end if;
end $$;

comment on constraint client_shifts_no_client_overlap on public.client_shifts is
  'A client can never hold two concurrent shifts — one shift, one worker, NDIS or aged care. Declarative and race-safe. Cancelled and demo rows are excluded. Keyed on client_id, so an umbrella-side record and a subcontractor mirror record (a different client row) do not collide.';

-- ---------------------------------------------------------------------------
-- 4. bill_completed_shift — routing now comes from the config resolver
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
  v_is_complex boolean := false;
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
    declare
      v_schedule jsonb; v_flat numeric; v_base numeric;
    begin
      select t.umbrella_fee_schedule, t.umbrella_fee_percent into v_schedule, v_flat
      from public.tenants t where t.id = s.tenant_id;
      select coalesce(c2.is_complex, false) into v_is_complex from public.clients c2 where c2.id = s.client_id;

      v_fee_tier := public.classify_umbrella_fee_tier(s.ndis_support_item_number, s.notes, s.service_type);
      v_base := case v_fee_tier
        when 'direct' then coalesce(nullif((v_schedule->>'direct')::numeric, 0),
                                    case when v_flat > 0 and v_flat < 1 then v_flat end, 0.17)
        when 'sil' then coalesce(nullif((v_schedule->>'sil')::numeric, 0), 0.20)
        when 'sleepover' then coalesce(nullif((v_schedule->>'sleepover')::numeric, 0), 0.20)
        when 'group' then coalesce(nullif((v_schedule->>'group')::numeric, 0), 0.20)
        when 'coordination' then coalesce(nullif((v_schedule->>'coordination')::numeric, 0), 0.15)
        else 0.17 end;
      if v_base <= 0 or v_base >= 1 then v_base := 0.17; end if;
      v_fee_frac := least(v_base + case when v_is_complex then 0.02 else 0 end, 0.99);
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
                                 'remittance', v_remit_amt, 'fee_tier', v_fee_tier));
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
    'budget_debited', v_debited, 'remittance_created', v_remit);
end; $function$;

comment on function public.bill_completed_shift(uuid,uuid) is
  'Bills a completed shift. Routing (invoice prefix, NDIA-vs-invoice collection, claimability) is resolved from the ENGAGEMENT classification as at the SERVICE DATE via resolve_shift_engagement + resolve_engagement_config — not from client-level fields. An unresolved, ambiguous or unconfirmed (pending) classification is not billable and raises an operator alert. The governing classification version is stamped onto the invoice and any NDIA claim.';

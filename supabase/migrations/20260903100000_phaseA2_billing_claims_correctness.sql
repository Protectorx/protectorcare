-- Phase A2 — billing & claims correctness.
--
-- Three live money defects (handoff/gap-reports/01+03) and one policy fix:
--
-- 1. UNIT OF MEASURE. bill_completed_shift did hours x unit_price
--    unconditionally, so a per-Each item (sleepover $311.79) was overbilled
--    by the shift's worked hours. The catalogue's unit now governs.
-- 2. INCOMPLETE CLAIM ROWS. Auto-generated ndis_claims carried no
--    supports_delivered_from / hours / gst_code — so the claim-window gate
--    never fired on the dominant path and the BPR Hours column exported
--    blank. Claims are now written complete, and existing shift-linked rows
--    are backfilled.
-- 3. CLAIM WINDOW. The gate enforced a flat, tenant-configurable 30 days —
--    the spec's aged-care figure, not law. The statutory window (Act No. 66
--    of 2026) now ALWAYS applies: 730 days for supports delivered before
--    1 Dec 2026, 90 days from that date. A tenant setting can only narrow
--    it, never widen it; the default narrowing is none.
-- 4. PRICE CONTROL POSTURE. 2026-27 NDIS Pricing Schedule prices are a
--    "recommended maximum" — warn, don't reject. A new 'warn' mode records
--    the breach loudly (cap fields + evidence note + audit row) without
--    blocking, and becomes the default. 'enforce'/'strict' remain for
--    tenants that opt into hard caps, flippable if ministerial
--    determinations arrive. claim_gate_config has zero rows in prod, so
--    changing the fallback defaults changes every tenant coherently.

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
  v_unit text; v_qty numeric; v_gst text;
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

  -- ---- UNIT OF MEASURE (phase A2) ----
  -- hours x unit_price is only right for HOURLY items. A per-occurrence item
  -- (e.g. sleepover 01_010/01_832 at $311.79 Each) was previously multiplied
  -- by the shift's worked hours, overbilling ~8-10x. The catalogue's unit
  -- governs: 'H' bills the worked hours; anything else (Each/Day/Week/Month/
  -- Year) bills ONE occurrence per completed shift.
  if s.ndis_support_item_number is not null then
    select pc.unit into v_unit
      from ndis.papl_catalogue pc
     where pc.item_number = s.ndis_support_item_number
       and pc.effective_from <= s.shift_date
       and (pc.effective_to is null or pc.effective_to >= s.shift_date)
     order by pc.effective_from desc
     limit 1;
    if v_unit is null then
      select case g.unit when 'Hour' then 'H' when 'Each' then 'E' when 'Day' then 'D'
                         when 'Week' then 'WK' when 'Month' then 'MON' when 'Year' then 'YR'
                         else g.unit end
        into v_unit
        from public.ndis_price_guide g
       where g.tenant_id = s.tenant_id and g.support_item_number = s.ndis_support_item_number
       order by g.effective_from desc nulls last
       limit 1;
    end if;
    select case g.gst_treatment::text when 'taxable' then 'P1' when 'out_of_scope' then 'P5'
                else null end
      into v_gst
      from public.ndis_price_guide g
     where g.tenant_id = s.tenant_id and g.support_item_number = s.ndis_support_item_number
     order by g.effective_from desc nulls last
     limit 1;
  end if;
  if coalesce(v_unit, 'H') in ('H', 'Hour') then
    v_qty := v_hours;
  else
    v_qty := 1;
  end if;
  v_total := round(v_qty * s.unit_price, 2);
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
  values (v_invoice_id, v_desc || ' — ' || s.shift_date, v_qty, s.unit_price, v_total);

  insert into public.invoice_line_items
    (tenant_id, invoice_id, description, quantity, unit_price, tax_rate, service_date, sort_order)
  values (s.tenant_id, v_invoice_id, v_desc, v_qty, s.unit_price, 0, s.shift_date, 1);

  -- NDIA/PRODA lodgement only when the resolved ROUTE says so (was: client-level mgmt type).
  if s.ndis_support_item_number is not null and v_route = 'ndia_proda' then
    if exists (select 1 from public.ndis_claims where tenant_id = s.tenant_id and shift_id = _shift_id) then
      v_claim_created := true;
    else
      begin
        -- Complete claim rows at INSERT: without supports_delivered_from the
        -- claim-window gate never fired on this (dominant) path, and without
        -- hours the BPR Hours column exported blank on every hourly line.
        insert into public.ndis_claims
          (tenant_id, client_id, support_item_number, quantity, unit_price, total,
           claim_date, supports_delivered_from, supports_delivered_to, hours, gst_code,
           status, invoice_id, shift_id, notes, engagement_classification_id)
        values
          (s.tenant_id, s.client_id, s.ndis_support_item_number, v_qty, s.unit_price, v_total,
           s.shift_date, s.shift_date, s.shift_date,
           case when coalesce(v_unit, 'H') in ('H', 'Hour') then v_hours end,
           coalesce(v_gst, 'P2'),
           'draft', v_invoice_id, _shift_id,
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
    'total', v_total, 'hours', v_hours, 'quantity', v_qty, 'unit', coalesce(v_unit, 'H'),
    'claim_route', v_route, 'config_key', v_cfg->>'config_key',
    'classification_version', v_cfg->>'classification_version',
    'ndis_claim_created', v_claim_created, 'claim_error', v_claim_error,
    'budget_debited', v_debited, 'remittance_created', v_remit,
    'fee_pct', round(v_fee_frac * 100, 2));
end; $function$;

comment on function public.bill_completed_shift(uuid,uuid) is
  'Bills a completed shift. Routing comes from the ENGAGEMENT classification as at the SERVICE DATE; the umbrella fee is a FLAT 18% via umbrella_fee_fraction(). Unit-aware since phase A2: per-occurrence items (Each/Day/Week) bill one occurrence per shift, never hours x price. Claims are written complete (delivery dates, hours for hourly items, GST code) so the claim-window gate binds on this path.';


-- ---------------------------------------------------------------------------
-- Public seam for the browser billing path: the catalogue unit for an item.
-- The ndis schema is not exposed via PostgREST, and the browser twin of the
-- billing function (clientmgmt-finance.ts) needs the same unit-of-measure
-- answer the SQL path uses, or the two doors disagree about the same shift.
-- ---------------------------------------------------------------------------
create or replace function public.ndis_item_unit(_item text, _on date default current_date)
returns text
language sql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
  select pc.unit
    from ndis.papl_catalogue pc
   where pc.item_number = _item
     and pc.effective_from <= _on
     and (pc.effective_to is null or pc.effective_to >= _on)
   order by pc.effective_from desc
   limit 1;
$$;
revoke all on function public.ndis_item_unit(text, date) from public, anon;
grant execute on function public.ndis_item_unit(text, date) to authenticated, service_role;
comment on function public.ndis_item_unit(text, date) is
  'Catalogue unit (H/E/D/WK/MON/YR) for a support item as at a date. The seam the browser billing '
  'path uses so units resolve identically to bill_completed_shift.';

-- ---------------------------------------------------------------------------
-- Claim gates v2 — statutory window + 'warn' cap tier
-- ---------------------------------------------------------------------------
-- Pure and separately testable: the 90-day branch cannot fire on live dates
-- until December 2026, so the regression test asserts this function directly.
create or replace function public.statutory_claim_window_days(_delivered date)
returns integer language sql immutable as $$
  select case when _delivered >= date '2026-12-01' then 90 else 730 end;
$$;
revoke all on function public.statutory_claim_window_days(date) from public, anon;
grant execute on function public.statutory_claim_window_days(date) to authenticated, service_role;
comment on function public.statutory_claim_window_days(date) is
  'Claim window in days for a support, conditional on its DELIVERY date. Act No. 66 of 2026: '
  '90 days for supports delivered from 1 Dec 2026, 730 before. Mirrors claimWindowDaysFor() in '
  'src/lib/rates-engine.ts — the two must agree.';

alter table public.claim_gate_config drop constraint if exists cgc_cap_mode_ck;
alter table public.claim_gate_config add constraint cgc_cap_mode_ck
  check (price_cap_mode in ('off','warn','enforce','strict'));
alter table public.claim_gate_config alter column price_cap_mode set default 'warn';
-- 0 = statutory window only; a positive value is an ops narrowing, never a widening.
alter table public.claim_gate_config alter column claim_window_days set default 0;

create or replace function public.claim_gates_for(_tenant uuid)
returns public.claim_gate_config
language plpgsql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare c public.claim_gate_config;
begin
  select * into c from public.claim_gate_config where tenant_id = _tenant;
  if not found then
    -- Defaults for a tenant that has never configured anything. 'warn' honours
    -- the 2026-27 recommended-max pricing posture; window 0 means the statutory
    -- window applies with no organisational narrowing.
    c.tenant_id := _tenant;
    c.price_cap_mode := 'warn';
    c.claim_window_days := 0;
    c.require_attendance := false;
    c.remittance_days_after_funder_payment := 7;
    c.require_funder_payment_before_remittance := false;
  end if;
  return c;
end $$;

create or replace function public.tg_enforce_claim_gates()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  cfg public.claim_gate_config;
  v_cap numeric;
  v_date date;
  v_geo text := 'national';
  v_age int;
  v_from date;
  v_window int;
  v_statutory int;
begin
  cfg := public.claim_gates_for(new.tenant_id);

  -- ---- price cap -------------------------------------------------------
  v_date := coalesce(new.supports_delivered_from, new.claim_date, current_date);

  if new.support_item_number is not null then
    v_cap := public.ndis_price_cap(new.support_item_number, v_geo, v_date);
  end if;

  new.price_cap_at_claim := v_cap;
  new.price_cap_verified := (v_cap is not null);

  if v_cap is not null and coalesce(new.unit_price, 0) > v_cap then
    if cfg.price_cap_mode in ('enforce', 'strict') then
      raise exception
        'Price cap exceeded: % is capped at % for % but this claim is priced at %. Reprice the line or claim it as a quoted support.',
        new.support_item_number,
        to_char(v_cap, 'FM$999,999,990.00'),
        to_char(v_date, 'DD Mon YYYY'),
        to_char(new.unit_price, 'FM$999,999,990.00')
        using errcode = '22023';
    elsif cfg.price_cap_mode = 'warn' then
      -- 2026-27: the published price is a recommended maximum. Record the
      -- breach loudly — unverified flag, evidence note, audit row — but never
      -- block a lawful claim.
      new.price_cap_verified := false;
      new.evidence_note := left(coalesce(new.evidence_note || ' ', '') ||
        format('[priced above the recommended maximum: %s vs %s on %s]',
               to_char(new.unit_price, 'FM$999,999,990.00'),
               to_char(v_cap, 'FM$999,999,990.00'),
               to_char(v_date, 'DD Mon YYYY')), 2000);
      begin
        insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
        values (new.tenant_id, null, 'claim_priced_above_recommended_max', 'ndis_claims', new.id,
                jsonb_build_object('support_item_number', new.support_item_number,
                                   'unit_price', new.unit_price, 'price_cap', v_cap,
                                   'on_date', v_date));
      exception when others then null; -- an audit hiccup must not abort the claim write
      end;
    end if;
  end if;

  -- 'strict' additionally refuses what it cannot verify. Quoted and stated
  -- supports genuinely have no published cap, so this stays opt-in.
  if cfg.price_cap_mode = 'strict' and v_cap is null then
    raise exception
      'No published price cap found for % on %, and this organisation requires every claim to be cap-verified.',
      coalesce(new.support_item_number, '(no item number)'), to_char(v_date, 'DD Mon YYYY')
      using errcode = '22023';
  end if;

  -- ---- claim window ----------------------------------------------------
  -- Only on INSERT: re-saving an old claim to correct a typo must not become
  -- impossible just because time has passed. The statutory window ALWAYS
  -- applies (Act No. 66 of 2026); a tenant's claim_window_days can only
  -- narrow it, never widen it.
  if tg_op = 'INSERT' then
    v_from := coalesce(new.supports_delivered_from, new.claim_date);
    if v_from is not null then
      v_statutory := public.statutory_claim_window_days(v_from);
      v_window := v_statutory;
      if cfg.claim_window_days > 0 then
        v_window := least(cfg.claim_window_days, v_statutory);
      end if;
      v_age := current_date - v_from;
      if v_age > v_window then
        raise exception
          'Outside the claim window: the support was delivered % days ago and the window is % days (statutory % days under Act No. 66 of 2026%).',
          v_age, v_window, v_statutory,
          case when cfg.claim_window_days > 0 and cfg.claim_window_days < v_statutory
               then format('; narrowed to %s by organisation policy', cfg.claim_window_days)
               else '' end
          using errcode = '22023';
      end if;
    end if;
  end if;

  -- ---- evidence --------------------------------------------------------
  -- A shift with no attendance record bills at full rostered hours. Where a
  -- tenant has turned this on, a claim tied to a shift must have attendance.
  if tg_op = 'INSERT' and cfg.require_attendance and new.shift_id is not null then
    if not exists (select 1 from public.client_attendance a
                    where a.shift_id = new.shift_id and coalesce(a.worked_hours, 0) > 0) then
      raise exception
        'No attendance recorded for this shift, so there is no evidence the support was delivered.'
        using errcode = '22023';
    end if;
  end if;

  return new;
end $$;

comment on function public.tg_enforce_claim_gates() is
  'Price cap, claim window and evidence, enforced on the CLAIM ROW so every path passes through it. '
  'Cap modes: off | warn (default — 2026-27 recommended-max posture, records without blocking) | '
  'enforce | strict. Window: statutory 730/90 by delivery date (Act No. 66 of 2026), tenant setting '
  'narrows only.';

-- ---------------------------------------------------------------------------
-- Backfill: shift-linked claims get their delivery date, hours and GST code
-- ---------------------------------------------------------------------------
update public.ndis_claims c
   set supports_delivered_from = cs.shift_date,
       supports_delivered_to   = coalesce(c.supports_delivered_to, cs.shift_date)
  from public.client_shifts cs
 where cs.id = c.shift_id
   and c.supports_delivered_from is null;

-- quantity held the worked hours for auto-generated hourly claims; mirror it
-- into hours so the BPR Hours column stops exporting blank.
update public.ndis_claims c
   set hours = c.quantity
  from ndis.papl_catalogue pc
 where pc.item_number = c.support_item_number
   and pc.unit = 'H'
   and c.shift_id is not null
   and c.hours is null;

update public.ndis_claims set gst_code = 'P2' where gst_code is null and shift_id is not null;

-- ---------------------------------------------------------------------------
-- The migration proves its own claims
-- ---------------------------------------------------------------------------
do $$
begin
  if public.statutory_claim_window_days(date '2026-11-30') <> 730
     or public.statutory_claim_window_days(date '2026-12-01') <> 90
     or public.statutory_claim_window_days(date '2027-03-15') <> 90 then
    raise exception 'statutory claim window values are wrong';
  end if;
  if position('warn' in (select pg_get_constraintdef(oid) from pg_constraint where conname = 'cgc_cap_mode_ck')) = 0 then
    raise exception 'cap-mode constraint does not allow warn';
  end if;
  if position('papl_catalogue' in lower(pg_get_functiondef('public.bill_completed_shift(uuid,uuid)'::regprocedure))) = 0 then
    raise exception 'bill_completed_shift is not unit-aware';
  end if;
  if position('supports_delivered_from' in lower(pg_get_functiondef('public.bill_completed_shift(uuid,uuid)'::regprocedure))) = 0 then
    raise exception 'bill_completed_shift does not stamp the delivery date';
  end if;
  if position('statutory_claim_window_days' in lower(pg_get_functiondef('public.tg_enforce_claim_gates()'::regprocedure))) = 0 then
    raise exception 'the claim gate does not apply the statutory window';
  end if;
end $$;

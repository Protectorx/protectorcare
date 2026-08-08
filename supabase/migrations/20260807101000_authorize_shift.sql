-- Audit fix #2: subcontractor authorization was permanently stuck.
--
-- client_shifts.authorization_status was written exactly once — 'pending' at insert — and NO code
-- path ever advanced it. The F2 design (coordinator + PRTCAS both authorize, then the shift is
-- billable) referenced an authorize_shift RPC that was never built. Consequences, both live:
--   * every subcontractor-delivered shift was unbillable forever (the completion gate correctly
--     refuses unauthorized shifts — but nothing could authorize one);
--   * review_subcontractor_claim('authorize') paid the provider's remittance WITHOUT unblocking
--     the shift: PRTCAS paid out and could never invoice the participant or claim from the NDIA.
--
-- Three changes:
--   1. authorize_shift(shift, role, approve): the missing RPC. Coordinator leg = manager+,
--      provider leg = platform_admin. Both legs → authorized → liability cleared → if the shift
--      is already completed it is billed immediately through bill_completed_shift.
--   2. review_subcontractor_claim now ALSO authorizes the shift it pays (the PRTCAS review is
--      the umbrella's authorization decision), backfills a unit price derived from the reviewed
--      gross when the shift has none, and bills the shift.
--   3. bill_completed_shift dedupes remittances BY SHIFT, not by invoice — the claim-review
--      remittance has no invoice_id, and without this the newly-unblocked billing would have
--      created a second remittance for the same delivery. One remittance per shift, whoever
--      created it.

-- ---------------------------------------------------------------------------
-- 1. The missing RPC.
-- ---------------------------------------------------------------------------
create or replace function public.authorize_shift(
  _shift_id uuid,
  _role text,               -- 'coordinator' | 'provider'
  _approve boolean,
  _note text default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_uid uuid := auth.uid();
  s record;
  v_bill jsonb := null;
  v_coord boolean;
  v_prov boolean;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if _role not in ('coordinator', 'provider') then
    raise exception 'role must be coordinator or provider';
  end if;

  select * into s from public.client_shifts where id = _shift_id for update;
  if s.id is null then raise exception 'shift_not_found'; end if;

  if public.get_user_tenant_id(v_uid) <> s.tenant_id then
    raise exception 'not_authorised' using errcode = '42501';
  end if;

  -- Coordinator leg: any manager-level staff. Provider (umbrella) leg: platform admin only —
  -- PRTCAS is the registered provider of record and carries the claim risk.
  if _role = 'coordinator' then
    if not (public.has_role(v_uid, 'manager'::app_role)
         or public.has_role(v_uid, 'company_admin'::app_role)
         or public.has_role(v_uid, 'platform_admin'::app_role)) then
      raise exception 'not_authorised' using errcode = '42501';
    end if;
  else
    if not public.has_role(v_uid, 'platform_admin'::app_role) then
      raise exception 'not_authorised' using errcode = '42501';
    end if;
  end if;

  if s.authorization_status = 'authorized' then
    return jsonb_build_object('status', 'authorized', 'already', true);
  end if;

  if not _approve then
    update public.client_shifts
    set authorization_status = 'rejected', updated_at = now()
    where id = _shift_id;
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    values (s.tenant_id, v_uid, 'shift_authorization_rejected', 'client_shift', _shift_id,
            jsonb_build_object('role', _role, 'note', _note));
    return jsonb_build_object('status', 'rejected');
  end if;

  if _role = 'coordinator' then
    update public.client_shifts
    set coordinator_authorized_by = v_uid, coordinator_authorized_at = now(), updated_at = now()
    where id = _shift_id;
  else
    update public.client_shifts
    set provider_authorized_by = v_uid, provider_authorized_at = now(), updated_at = now()
    where id = _shift_id;
  end if;

  select coordinator_authorized_at is not null, provider_authorized_at is not null
    into v_coord, v_prov
  from public.client_shifts where id = _shift_id;

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (s.tenant_id, v_uid, 'shift_authorization_leg', 'client_shift', _shift_id,
          jsonb_build_object('role', _role, 'coordinator_done', v_coord, 'provider_done', v_prov, 'note', _note));

  if v_coord and v_prov then
    update public.client_shifts
    set authorization_status = 'authorized', subcontractor_liability = false, updated_at = now()
    where id = _shift_id;

    -- The liability alert is resolved by the authorization itself.
    update public.shift_alerts
    set status = 'resolved', resolved_at = now(), resolved_by = v_uid,
        resolution_notes = 'Shift authorized (coordinator + provider)'
    where shift_id = _shift_id and alert_type = 'unauthorized_subcontractor' and status = 'open';

    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    values (s.tenant_id, v_uid, 'shift_authorized', 'client_shift', _shift_id,
            jsonb_build_object('note', _note));

    -- Money follows immediately for an already-completed shift; the hourly sweeper is backstop.
    if s.status = 'completed' then
      begin
        v_bill := public.bill_completed_shift(_shift_id, v_uid);
      exception when others then
        perform public._raise_shift_alert(s.tenant_id, _shift_id, s.client_id, s.employee_id,
          'billing_failed', 'high', 'Shift authorized but billing failed', sqlerrm);
      end;
    end if;
  end if;

  return jsonb_build_object(
    'status', case when v_coord and v_prov then 'authorized' else 'pending' end,
    'coordinator_done', v_coord, 'provider_done', v_prov, 'billing', v_bill);
end; $$;

comment on function public.authorize_shift(uuid, text, boolean, text) is
  'The missing F2 RPC: record the coordinator (manager+) and provider (platform_admin) authorization legs on a subcontractor-delivered shift. Both legs → authorized, liability cleared, and a completed shift is billed immediately.';

revoke all on function public.authorize_shift(uuid, text, boolean, text) from public, anon;
grant execute on function public.authorize_shift(uuid, text, boolean, text) to authenticated;

-- ---------------------------------------------------------------------------
-- Reader for the authorization queue UI.
-- ---------------------------------------------------------------------------
create or replace function public.get_shifts_awaiting_authorization()
returns table (
  shift_id uuid, shift_date date, start_time time, end_time time, status text,
  client_name text, employee_name text, provider_name text,
  authorization_status text, subcontractor_liability boolean,
  coordinator_done boolean, provider_done boolean, unit_price numeric
)
language sql
stable
security definer
set search_path to 'public'
as $$
  select cs.id, cs.shift_date, cs.start_time, cs.end_time, cs.status,
         c.name,
         e.full_name,
         p.entity_name,
         cs.authorization_status, coalesce(cs.subcontractor_liability, false),
         cs.coordinator_authorized_at is not null,
         cs.provider_authorized_at is not null,
         cs.unit_price
  from public.client_shifts cs
  join public.clients c on c.id = cs.client_id
  left join public.employees e on e.id = cs.employee_id
  left join ndis.providers p on p.id = coalesce(
    e.provider_id,
    (select be.provider_id from public.business_entities be where be.id = cs.delivered_by_entity_id))
  where cs.tenant_id = public.get_user_tenant_id(auth.uid())
    and (public.has_role(auth.uid(), 'manager'::app_role)
         or public.has_role(auth.uid(), 'company_admin'::app_role)
         or public.has_role(auth.uid(), 'platform_admin'::app_role))
    and coalesce(cs.authorization_status, 'pending') in ('pending', 'rejected')
    and (e.provider_id is not null or cs.delivered_by_entity_id is not null)
  order by cs.shift_date desc, cs.start_time;
$$;

comment on function public.get_shifts_awaiting_authorization() is
  'Subcontractor-delivered shifts whose SC+PRTCAS authorization is incomplete — the queue behind authorize_shift. Rejected shifts stay visible so a wrong rejection can be re-authorized.';

revoke all on function public.get_shifts_awaiting_authorization() from public, anon;
grant execute on function public.get_shifts_awaiting_authorization() to authenticated;

-- ---------------------------------------------------------------------------
-- 2. Claim review now authorizes + bills the shift it pays.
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
        v_tier text; v_sched jsonb; v_flat numeric; v_base numeric; v_complex boolean; v_frac numeric;
        v_gross numeric; v_fee_pct numeric; v_fee numeric; v_remit numeric; v_remit_id uuid;
        v_shift record; v_hours numeric; v_bill jsonb := null;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  select * into r from public.subcontractor_shift_claims where id = _claim_id for update;
  if r.id is null then raise exception 'claim_not_found'; end if;
  if not (public.get_user_tenant_id(v_uid) = r.tenant_id
      and (public.has_role(v_uid,'manager'::app_role) or public.has_role(v_uid,'company_admin'::app_role) or public.has_role(v_uid,'platform_admin'::app_role))) then
    raise exception 'not_authorised';
  end if;
  if r.status <> 'pending_review' then raise exception 'already_reviewed'; end if;

  if _decision = 'authorize' then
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
    insert into public.provider_remittances (tenant_id, provider_id, client_id, shift_id, gross_amount,
      platform_fee_pct, platform_fee_amount, remittance_amount, status, created_by, fee_tier)
    values (r.tenant_id, r.provider_id, r.participant_id, r.shift_id, v_gross,
      v_fee_pct, v_fee, v_remit, 'pending', v_uid, v_tier)
    returning id into v_remit_id;
    update public.subcontractor_shift_claims
      set status='authorized', review_note=_note, reviewed_by=v_uid, reviewed_at=now(), remittance_id=v_remit_id, updated_at=now()
      where id=_claim_id;

    -- Audit fix #2: authorizing the CLAIM is the umbrella's authorization of the SHIFT. Before
    -- this, the remittance was paid while the shift stayed 'pending' forever — PRTCAS paid the
    -- subcontractor and could never invoice the participant or draft the NDIS claim.
    if r.shift_id is not null then
      select * into v_shift from public.client_shifts where id = r.shift_id;
      if v_shift.id is not null then
        -- Backfill a unit price from the REVIEWED gross when the shift has none. The shift's
        -- span is the same divisor bill_completed_shift will use, so invoice ≈ gross.
        if coalesce(v_shift.unit_price, 0) <= 0 then
          select round(sum(a.worked_hours)::numeric, 2) into v_hours
          from public.client_attendance a where a.shift_id = r.shift_id and a.worked_hours is not null;
          if v_hours is null or v_hours <= 0 then
            v_hours := round((extract(epoch from (
              (v_shift.shift_date + v_shift.end_time
                + case when v_shift.end_time <= v_shift.start_time then interval '24 hours' else interval '0' end)
              - (v_shift.shift_date + v_shift.start_time))) / 3600.0)::numeric, 2);
          end if;
          if coalesce(v_hours, 0) > 0 then
            update public.client_shifts set unit_price = round(v_gross / v_hours, 2), updated_at = now()
            where id = r.shift_id;
            insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
            values (r.tenant_id, v_uid, 'unit_price_backfilled_from_claim', 'client_shift', r.shift_id,
                    jsonb_build_object('gross', v_gross, 'hours', v_hours, 'claim_id', _claim_id));
          end if;
        end if;

        update public.client_shifts
        set authorization_status = 'authorized',
            coordinator_authorized_by = coalesce(coordinator_authorized_by, v_uid),
            coordinator_authorized_at = coalesce(coordinator_authorized_at, now()),
            provider_authorized_by = coalesce(provider_authorized_by, v_uid),
            provider_authorized_at = coalesce(provider_authorized_at, now()),
            subcontractor_liability = false,
            updated_at = now()
        where id = r.shift_id;

        update public.shift_alerts
        set status = 'resolved', resolved_at = now(), resolved_by = v_uid,
            resolution_notes = 'Authorized via subcontractor claim review'
        where shift_id = r.shift_id and alert_type = 'unauthorized_subcontractor' and status = 'open';

        insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
        values (r.tenant_id, v_uid, 'shift_authorized', 'client_shift', r.shift_id,
                jsonb_build_object('via', 'subcontractor_claim_review', 'claim_id', _claim_id));

        if v_shift.status = 'completed' then
          begin
            v_bill := public.bill_completed_shift(r.shift_id, v_uid);
          exception when others then
            perform public._raise_shift_alert(r.tenant_id, r.shift_id, r.participant_id, v_shift.employee_id,
              'billing_failed', 'high', 'Claim authorized but billing failed', sqlerrm);
          end;
        end if;
      end if;
    end if;
  elsif _decision = 'reject' then
    update public.subcontractor_shift_claims
      set status='rejected', review_note=_note, reviewed_by=v_uid, reviewed_at=now(), updated_at=now()
      where id=_claim_id;
  else
    raise exception 'invalid decision';
  end if;

  return jsonb_build_object('status', _decision, 'remittance_id', v_remit_id, 'fee_pct', v_fee_pct,
                            'fee_tier', v_tier, 'billing', v_bill);
end; $$;

-- ---------------------------------------------------------------------------
-- 3. Remittance dedupe by SHIFT: the claim-review remittance has no invoice_id, so deduping by
-- invoice would let billing create a second payout for the same delivery.
-- ---------------------------------------------------------------------------
create or replace function public.bill_completed_shift(_shift_id uuid, _actor uuid default null)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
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
      (s.shift_date + s.end_time + case when s.end_time <= s.start_time then interval '24 hours' else interval '0' end)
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
  where cp.client_id = s.client_id and cp.status = 'active'
  order by cp.plan_start_date desc nulls last limit 1;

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

  v_prefix := case when s.segment = 'aged_care' then 'INV-HCP' else 'INV-CARE' end;
  v_invoice_number := public.next_invoice_number(s.tenant_id, v_prefix);
  v_desc := case when s.ndis_support_item_number is not null
                 then format('NDIS %s: %s (%sh)', s.ndis_support_item_number, s.client_name, v_hours)
                 else format('Care shift: %s (%sh)', s.client_name, v_hours) end;

  insert into public.invoices
    (tenant_id, invoice_number, subtotal, tax_amount, total, due_date, created_by,
     source_type, source_id, partner_id, reference, notes)
  values
    (s.tenant_id, v_invoice_number, v_total, 0, v_total,
     (current_date + 14), _actor, 'client_shift', _shift_id, v_partner, s.client_name,
     format('%s care shift%s: %s on %s. %sh x $%s/h = $%s. (server-billed)',
            case when s.segment = 'aged_care' then 'Aged-care' else 'NDIS' end,
            case when s.ndis_support_item_number is not null then ' [' || s.ndis_support_item_number || ']' else '' end,
            s.client_name, s.shift_date, v_hours, s.unit_price, v_total))
  on conflict (tenant_id, source_type, source_id) where (deleted_at is null and source_type is not null and source_id is not null)
  do nothing
  returning id into v_invoice_id;

  if v_invoice_id is null then
    select id into v_invoice_id from public.invoices
    where tenant_id = s.tenant_id and source_type = 'client_shift' and source_id = _shift_id
      and deleted_at is null;
    return jsonb_build_object('billed', true, 'invoice_id', v_invoice_id, 'existing', true);
  end if;

  begin
    perform public.ensure_pm_invoice_review(v_invoice_id);
  exception when others then null;
  end;

  insert into public.invoice_items (invoice_id, description, quantity, unit_price, total)
  values (v_invoice_id, v_desc || ' — ' || s.shift_date, v_hours, s.unit_price, v_total);

  insert into public.invoice_line_items
    (tenant_id, invoice_id, description, quantity, unit_price, tax_rate, service_date, sort_order)
  values (s.tenant_id, v_invoice_id, v_desc, v_hours, s.unit_price, 0, s.shift_date, 1);

  if s.ndis_support_item_number is not null and s.segment = 'ndis' then
    if exists (select 1 from public.ndis_claims where tenant_id = s.tenant_id and shift_id = _shift_id) then
      v_claim_created := true;
    else
      begin
        insert into public.ndis_claims
          (tenant_id, client_id, support_item_number, quantity, unit_price, total,
           claim_date, status, invoice_id, shift_id, notes)
        values
          (s.tenant_id, s.client_id, s.ndis_support_item_number, v_hours, s.unit_price, v_total,
           s.shift_date, 'draft', v_invoice_id, _shift_id,
           format('Auto-generated from completed shift on %s (server-billed)', s.shift_date));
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
                             'billed_by', 'server'));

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

  -- Dedupe by SHIFT: the claim-review path creates a remittance with no invoice_id, and one
  -- delivery must produce exactly one payout no matter which path recorded it.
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
    'ndis_claim_created', v_claim_created, 'claim_error', v_claim_error,
    'budget_debited', v_debited, 'remittance_created', v_remit);
end; $$;

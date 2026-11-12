=== enforce_claim_registration secdef=true
CREATE OR REPLACE FUNCTION public.enforce_claim_registration()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
BEGIN
  IF NOT public.tenant_can_claim_directly(NEW.tenant_id, TG_ARGV[0]) THEN
    RAISE EXCEPTION 'This organisation is not a verified % provider — % claims must be lodged through your umbrella provider, not directly.', TG_ARGV[0], TG_ARGV[0]
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END; $function$

=== tg_block_auditor_writes secdef=true
CREATE OR REPLACE FUNCTION public.tg_block_auditor_writes()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
begin
  if auth.uid() is null then return null; end if;   -- service role, cron, migrations
  if tg_table_name in ('profiles', 'user_roles')
     and coalesce(current_setting('protectorcare.auditor_self_service', true), '') = 'on' then
    return null;
  end if;
  if public.current_user_is_auditor() then
    raise exception 'auditor_read_only: Tier 1 auditor access is read-only — % cannot be changed', tg_table_name
      using errcode = '42501';
  end if;
  return null;
end $function$

=== tg_claims_retention_delete secdef=true
CREATE OR REPLACE FUNCTION public.tg_claims_retention_delete()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
begin
  if coalesce(current_setting('app.retention_destruction', true), '') = 'on' then
    return old;
  end if;
  -- 'draft' alone is not enough: submission evidence (reference, submitted_at,
  -- a payment outcome, a stamped funding period) pins retention even if the
  -- status was regressed to draft afterwards.
  if old.status = 'draft'
     and old.claim_reference is null
     and old.submitted_at is null
     and old.payment_status is null then
    return old;
  end if;
  raise exception 'submitted claims carry a 7-year statutory retention period — they cannot be deleted'
    using errcode = '42501';
end $function$

=== tg_enforce_claim_gates secdef=true
CREATE OR REPLACE FUNCTION public.tg_enforce_claim_gates()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare
  cfg public.claim_gate_config;
  v_cap numeric;
  v_date date;
  v_geo text := 'national';
  v_age int;
  v_from date;
  v_to date;
  v_window int;
  v_statutory int;
  v_period public.funding_periods;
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

  -- ---- funding periods (phase E1) --------------------------------------
  -- Where the participant's plan has tranches defined, a claim is attributed
  -- to the period containing its delivery date. Spanning a boundary is a hard
  -- refusal — money must land in the tranche that released it, so the writer
  -- splits at the boundary (splitRangeByFundingPeriods in TS does this
  -- automatically). A delivery date NO period covers is warn-only: it usually
  -- means a lapsed plan, which is a conversation, not a mechanical rejection.
  if tg_op = 'INSERT' and new.client_id is not null then
    v_from := coalesce(new.supports_delivered_from, new.claim_date);
    v_to   := coalesce(new.supports_delivered_to, v_from);
    if v_from is not null then
      select fp.* into v_period
        from public.funding_periods fp
        join public.care_plans cp on cp.id = fp.care_plan_id
       where cp.client_id = new.client_id
         and fp.tenant_id = new.tenant_id
         and v_from between fp.period_start and fp.period_end
       order by fp.period_start desc
       limit 1;
      if v_period.id is not null then
        new.funding_period_id := v_period.id;
        if v_to > v_period.period_end then
          raise exception
            'This claim spans a funding period boundary: delivery runs % to % but the period ends %. Split the claim at the boundary so each tranche is charged for its own days.',
            v_from, v_to, v_period.period_end
            using errcode = '22023';
        end if;
      elsif exists (
        select 1 from public.funding_periods fp
          join public.care_plans cp on cp.id = fp.care_plan_id
         where cp.client_id = new.client_id and fp.tenant_id = new.tenant_id
      ) then
        new.evidence_note := left(coalesce(new.evidence_note || ' ', '') ||
          format('[no funding period covers the delivery date %s — the plan may have lapsed]', v_from), 2000);
        begin
          insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
          values (new.tenant_id, null, 'claim_outside_funding_periods', 'ndis_claims', new.id,
                  jsonb_build_object('delivered_from', v_from, 'client_id', new.client_id));
        exception when others then null;
        end;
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
end $function$

=== tg_ndis_claims_encrypt_pii secdef=true
CREATE OR REPLACE FUNCTION public.tg_ndis_claims_encrypt_pii()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE k text;
BEGIN
  IF NEW.ndis_number IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.ndis_number IS DISTINCT FROM OLD.ndis_number)
  THEN
    k := public._pii_key();
    NEW.ndis_number_enc  := pgp_sym_encrypt(NEW.ndis_number, k);
    NEW.ndis_number_mask := public._pii_mask(NEW.ndis_number);
    NEW.ndis_number      := NULL;   -- no cleartext at rest
  END IF;
  RETURN NEW;
END;
$function$

=== tg_webhook_claim_rejected secdef=true
CREATE OR REPLACE FUNCTION public.tg_webhook_claim_rejected()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
begin
  if new.status = 'rejected' and old.status is distinct from 'rejected' then
    perform public.enqueue_webhook_event(new.tenant_id, 'claim.rejected',
      jsonb_build_object('claim_id', new.id, 'claim_reference', new.claim_reference,
                         'reject_code', new.reject_code, 'reject_reason', new.reject_reason,
                         'reject_cause', new.reject_cause, 'total', new.total));
  end if;
  return new;
end $function$


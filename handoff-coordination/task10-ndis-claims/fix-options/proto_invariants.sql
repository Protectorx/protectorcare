-- PROTOTYPE ONLY (scratch). Applied inside a caller-owned transaction that ends in ROLLBACK.
-- Table-level invariant layer for public.ndis_claims (option C, layer 1):
--   state CHECKs, a transition/ownership guard trigger that runs FIRST, gates re-checked when dates change,
--   row audit, and the authenticated/anon write revoke.

-- ---------------------------------------------------------------------------------------------
-- 1. State invariants (NOT VALID: new and updated rows are checked; legacy rows are audited first)
-- ---------------------------------------------------------------------------------------------
alter table public.ndis_claims add constraint ndis_claims_status_chk
  check (status is not null and status in ('draft', 'submitted', 'paid', 'rejected')) not valid;
alter table public.ndis_claims add constraint ndis_claims_payment_status_chk
  check (payment_status is null or payment_status in ('pending', 'paid', 'rejected', 'partial')) not valid;
alter table public.ndis_claims add constraint ndis_claims_outcome_consistent_chk
  check (    (status <> 'paid'      or coalesce(payment_status, '') = 'paid')
         and (status <> 'rejected'  or coalesce(payment_status, '') = 'rejected')
         and (status <> 'submitted' or submitted_at is not null)
         and (payment_status is null or claim_reference is not null)) not valid;
alter table public.ndis_claims add constraint ndis_claims_amounts_chk
  check (coalesce(quantity, 0) >= 0 and coalesce(unit_price, 0) >= 0 and coalesce(total, 0) >= 0
         and coalesce(payment_amount, 0) >= 0) not valid;

-- ---------------------------------------------------------------------------------------------
-- 2. Phase + guard (fires before every other row trigger: name sorts first)
-- ---------------------------------------------------------------------------------------------
create or replace function public._ndis_claim_phase(_status text, _ref text, _submitted timestamptz, _pay text)
returns text language sql immutable set search_path = pg_catalog as $$
  select case
    when _status = 'paid' then 'paid'
    when _status = 'rejected' then 'rejected'
    when _status = 'submitted' then 'submitted'
    when coalesce(_status, 'draft') = 'draft' and _ref is null and _submitted is null and _pay is null then 'draft'
    when coalesce(_status, 'draft') = 'draft' then 'exported'
    else 'invalid' end $$;

create or replace function public.tg_ndis_claims_guard()
returns trigger language plpgsql security definer set search_path = public, pg_catalog as $$
declare
  v_old text; v_new text;
  v_maint boolean := coalesce(current_setting('app.ndis_claims_maintenance', true), '') = 'on';
begin
  if tg_op = 'DELETE' then return old; end if;   -- trg_claims_retention_delete decides; evidence can no longer be stripped

  -- Links stay inside the claim's organisation (all writers, maintenance included).
  if tg_op = 'INSERT' or new.client_id is distinct from old.client_id then
    if not exists (select 1 from public.clients c where c.id = new.client_id and c.tenant_id = new.tenant_id) then
      raise exception 'ndis_claims: participant % is not in this organisation', new.client_id using errcode = '42501';
    end if;
  end if;
  if new.invoice_id is not null and (tg_op = 'INSERT' or new.invoice_id is distinct from old.invoice_id) then
    if not exists (select 1 from public.invoices i where i.id = new.invoice_id and i.tenant_id = new.tenant_id) then
      raise exception 'ndis_claims: invoice % is not in this organisation', new.invoice_id using errcode = '42501';
    end if;
  end if;
  if new.service_booking_id is not null and (tg_op = 'INSERT' or new.service_booking_id is distinct from old.service_booking_id) then
    if not exists (select 1 from public.ndis_service_bookings b
                    where b.id = new.service_booking_id and b.tenant_id = new.tenant_id) then
      raise exception 'ndis_claims: service booking % is not in this organisation', new.service_booking_id using errcode = '42501';
    end if;
  end if;
  if new.shift_id is not null and (tg_op = 'INSERT' or new.shift_id is distinct from old.shift_id) then
    if not exists (select 1 from public.client_shifts s where s.id = new.shift_id and s.tenant_id = new.tenant_id)
       and not exists (select 1 from public.subcontractor_shift_claims x
                        where x.shift_id = new.shift_id and x.tenant_id = new.tenant_id) then
      raise exception 'ndis_claims: shift % is neither this organisation''s nor a subcontracted shift it reviews', new.shift_id
        using errcode = '42501';
    end if;
  end if;

  if v_maint then return new; end if;

  if tg_op = 'INSERT' then
    if coalesce(new.status, 'draft') <> 'draft' or new.claim_reference is not null or new.submitted_at is not null
       or new.payment_status is not null or new.payment_amount is not null or new.reconciled_at is not null
       or new.reject_code is not null or new.reject_reason is not null or new.reject_cause is not null
       or new.reject_group_key is not null or new.proda_response is not null then
      raise exception 'ndis_claims: a claim is created as a draft, with no lodgement or outcome fields' using errcode = '22023';
    end if;
    if new.ndis_number_enc is not null or new.ndis_number_mask is not null then
      raise exception 'ndis_claims: write ndis_number; its encrypted copy and mask are derived' using errcode = '22023';
    end if;
    if new.funding_period_id is not null or new.price_cap_verified is not null or new.price_cap_at_claim is not null
       or new.evidence_note is not null then
      raise exception 'ndis_claims: price-cap, funding-period and evidence fields are set by the claim gates' using errcode = '22023';
    end if;
    return new;
  end if;

  -- UPDATE ---------------------------------------------------------------------------------
  v_old := public._ndis_claim_phase(old.status, old.claim_reference, old.submitted_at, old.payment_status);
  v_new := public._ndis_claim_phase(new.status, new.claim_reference, new.submitted_at, new.payment_status);

  if not ((v_old = 'draft'     and v_new in ('draft', 'exported', 'submitted'))
       or (v_old = 'exported'  and v_new in ('exported', 'submitted', 'paid', 'rejected'))
       or (v_old = 'submitted' and v_new in ('submitted', 'paid', 'rejected'))
       or  v_old = v_new) then
    raise exception 'ndis_claims: % -> % is not an allowed claim transition', v_old, v_new using errcode = '22023';
  end if;

  if new.id is distinct from old.id or new.tenant_id is distinct from old.tenant_id
     or new.client_id is distinct from old.client_id or new.shift_id is distinct from old.shift_id
     or new.created_at is distinct from old.created_at then
    raise exception 'ndis_claims: a claim''s organisation, participant and shift cannot change' using errcode = '22023';
  end if;

  -- Evidence only moves forward.
  if (old.claim_reference is not null and new.claim_reference is distinct from old.claim_reference)
     or (old.submitted_at is not null and new.submitted_at is distinct from old.submitted_at)
     or (new.submitted_at is distinct from old.submitted_at and new.status <> 'submitted')
     or (old.reconciled_at is not null and new.reconciled_at is null) then
    raise exception 'ndis_claims: lodgement evidence cannot be changed or cleared' using errcode = '22023';
  end if;
  if new.payment_status is distinct from old.payment_status and not (
        (old.payment_status is null      and new.payment_status in ('pending', 'paid', 'rejected', 'partial'))
     or (old.payment_status = 'pending'  and new.payment_status in ('paid', 'rejected', 'partial'))
     or (old.payment_status = 'partial'  and new.payment_status in ('paid', 'rejected'))) then
    raise exception 'ndis_claims: payment status % -> % is not allowed', coalesce(old.payment_status, 'none'), coalesce(new.payment_status, 'none')
      using errcode = '22023';
  end if;
  if (new.payment_status = 'pending' and old.payment_status is null and v_old <> 'draft') then
    raise exception 'ndis_claims: only a draft is marked exported' using errcode = '22023';
  end if;

  -- What was lodged cannot change once lodged.
  if v_old <> 'draft' and (
       new.support_item_number, new.quantity, new.unit_price, new.total, new.hours, new.claim_date,
       new.supports_delivered_from, new.supports_delivered_to, new.service_booking_id, new.claim_type,
       new.cancellation_reason, new.engagement_classification_id, new.authorised_by, new.participant_approved,
       new.in_kind_funding_program)
     is distinct from (
       old.support_item_number, old.quantity, old.unit_price, old.total, old.hours, old.claim_date,
       old.supports_delivered_from, old.supports_delivered_to, old.service_booking_id, old.claim_type,
       old.cancellation_reason, old.engagement_classification_id, old.authorised_by, old.participant_approved,
       old.in_kind_funding_program) then
    raise exception 'ndis_claims: a % claim''s item, quantity, price, total and dates cannot change', v_old using errcode = '22023';
  end if;
  if v_old not in ('draft', 'exported') and (
       (new.registration_number, new.abn, new.gst_code) is distinct from (old.registration_number, old.abn, old.gst_code)
       or new.ndis_number is not null) then
    raise exception 'ndis_claims: a % claim''s lodgement identity cannot change', v_old using errcode = '22023';
  end if;
  if new.ndis_number is null
     and (new.ndis_number_enc, new.ndis_number_mask) is distinct from (old.ndis_number_enc, old.ndis_number_mask) then
    raise exception 'ndis_claims: write ndis_number; its encrypted copy and mask are derived' using errcode = '22023';
  end if;

  -- Invoice link: set once (or moved off a deleted invoice) while unlodged; never cleared.
  if new.invoice_id is distinct from old.invoice_id then
    if v_old not in ('draft', 'exported') or new.invoice_id is null
       or (old.invoice_id is not null and exists (select 1 from public.invoices i
                                                   where i.id = old.invoice_id and i.deleted_at is null)) then
      raise exception 'ndis_claims: the claim''s invoice link cannot be moved or cleared' using errcode = '22023';
    end if;
  end if;

  -- Outcome fields change only with an outcome, and not after a final one.
  if (new.payment_amount, new.reject_code, new.reject_reason, new.reject_cause, new.reject_group_key, new.reconciled_at)
     is distinct from
     (old.payment_amount, old.reject_code, old.reject_reason, old.reject_cause, old.reject_group_key, old.reconciled_at) then
    if v_old not in ('exported', 'submitted') or new.payment_status is null or new.payment_status = 'pending' then
      raise exception 'ndis_claims: payment outcome fields change only when an outcome is recorded' using errcode = '22023';
    end if;
  end if;
  if new.proda_response is distinct from old.proda_response then
    raise exception 'ndis_claims: proda_response has no writer' using errcode = '22023';
  end if;
  if new.notes is distinct from old.notes and v_old in ('paid', 'rejected') then
    raise exception 'ndis_claims: a % claim is final', v_old using errcode = '22023';
  end if;

  -- Derived columns belong to the gates (which fire after this trigger).
  if (new.price_cap_at_claim, new.price_cap_verified, new.evidence_note)
     is distinct from (old.price_cap_at_claim, old.price_cap_verified, old.evidence_note) then
    raise exception 'ndis_claims: price-cap and evidence fields are set by the claim gates' using errcode = '22023';
  end if;
  if new.funding_period_id is distinct from old.funding_period_id
     and not (new.funding_period_id is null
              and not exists (select 1 from public.funding_periods fp where fp.id = old.funding_period_id)) then
    raise exception 'ndis_claims: the funding period is stamped by the claim gates' using errcode = '22023';
  end if;

  -- Lodging re-checks registration (it was only checked at insert).
  if v_old = 'draft' and v_new in ('exported', 'submitted')
     and not public.tenant_can_claim_directly(new.tenant_id, 'ndis') then
    raise exception 'This organisation is not a verified ndis provider — ndis claims must be lodged through your umbrella provider, not directly.'
      using errcode = '42501';
  end if;
  return new;
end $$;

create trigger ndis_claims_00_guard
  before insert or update or delete on public.ndis_claims
  for each row execute function public.tg_ndis_claims_guard();

-- ---------------------------------------------------------------------------------------------
-- 3. Gates: re-check the window / funding period when the delivery date changes; attendance when
--    the shift changes; CANC claims are exempt from the attendance rule.
-- ---------------------------------------------------------------------------------------------
create or replace function public.tg_enforce_claim_gates()
 returns trigger language plpgsql security definer set search_path to 'public', 'pg_catalog' as $function$
declare
  cfg public.claim_gate_config; v_cap numeric; v_date date; v_geo text := 'national'; v_age int;
  v_from date; v_to date; v_window int; v_statutory int; v_period public.funding_periods;
  v_dates_changed boolean;
begin
  cfg := public.claim_gates_for(new.tenant_id);
  v_dates_changed := tg_op = 'INSERT'
    or coalesce(new.supports_delivered_from, new.claim_date) is distinct from coalesce(old.supports_delivered_from, old.claim_date)
    or coalesce(new.supports_delivered_to, new.supports_delivered_from, new.claim_date)
       is distinct from coalesce(old.supports_delivered_to, old.supports_delivered_from, old.claim_date)
    or new.client_id is distinct from old.client_id;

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
        new.support_item_number, to_char(v_cap, 'FM$999,999,990.00'), to_char(v_date, 'DD Mon YYYY'),
        to_char(new.unit_price, 'FM$999,999,990.00') using errcode = '22023';
    elsif cfg.price_cap_mode = 'warn' then
      new.price_cap_verified := false;
      new.evidence_note := left(coalesce(new.evidence_note || ' ', '') ||
        format('[priced above the recommended maximum: %s vs %s on %s]',
               to_char(new.unit_price, 'FM$999,999,990.00'), to_char(v_cap, 'FM$999,999,990.00'),
               to_char(v_date, 'DD Mon YYYY')), 2000);
      begin
        insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
        values (new.tenant_id, auth.uid(), 'claim_priced_above_recommended_max', 'ndis_claims', new.id,
                jsonb_build_object('support_item_number', new.support_item_number,
                                   'unit_price', new.unit_price, 'price_cap', v_cap, 'on_date', v_date));
      exception when others then null;
      end;
    end if;
  end if;
  if cfg.price_cap_mode = 'strict' and v_cap is null then
    raise exception
      'No published price cap found for % on %, and this organisation requires every claim to be cap-verified.',
      coalesce(new.support_item_number, '(no item number)'), to_char(v_date, 'DD Mon YYYY') using errcode = '22023';
  end if;

  if v_dates_changed then
    v_from := coalesce(new.supports_delivered_from, new.claim_date);
    if v_from is not null then
      v_statutory := public.statutory_claim_window_days(v_from);
      v_window := v_statutory;
      if cfg.claim_window_days > 0 then v_window := least(cfg.claim_window_days, v_statutory); end if;
      v_age := current_date - v_from;
      if v_age > v_window then
        raise exception
          'Outside the claim window: the support was delivered % days ago and the window is % days (statutory % days under Act No. 66 of 2026%).',
          v_age, v_window, v_statutory,
          case when cfg.claim_window_days > 0 and cfg.claim_window_days < v_statutory
               then format('; narrowed to %s by organisation policy', cfg.claim_window_days) else '' end
          using errcode = '22023';
      end if;
    end if;
  end if;

  if v_dates_changed and new.client_id is not null then
    v_from := coalesce(new.supports_delivered_from, new.claim_date);
    v_to   := coalesce(new.supports_delivered_to, v_from);
    if v_from is not null then
      select fp.* into v_period
        from public.funding_periods fp join public.care_plans cp on cp.id = fp.care_plan_id
       where cp.client_id = new.client_id and fp.tenant_id = new.tenant_id
         and v_from between fp.period_start and fp.period_end
       order by fp.period_start desc limit 1;
      if tg_op = 'UPDATE' then new.funding_period_id := v_period.id; end if;
      if v_period.id is not null then
        new.funding_period_id := v_period.id;
        if v_to > v_period.period_end then
          raise exception
            'This claim spans a funding period boundary: delivery runs % to % but the period ends %. Split the claim at the boundary so each tranche is charged for its own days.',
            v_from, v_to, v_period.period_end using errcode = '22023';
        end if;
      elsif exists (select 1 from public.funding_periods fp join public.care_plans cp on cp.id = fp.care_plan_id
                     where cp.client_id = new.client_id and fp.tenant_id = new.tenant_id) then
        new.evidence_note := left(coalesce(new.evidence_note || ' ', '') ||
          format('[no funding period covers the delivery date %s — the plan may have lapsed]', v_from), 2000);
        begin
          insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
          values (new.tenant_id, auth.uid(), 'claim_outside_funding_periods', 'ndis_claims', new.id,
                  jsonb_build_object('delivered_from', v_from, 'client_id', new.client_id));
        exception when others then null;
        end;
      end if;
    end if;
  end if;

  if (tg_op = 'INSERT' or new.shift_id is distinct from old.shift_id)
     and cfg.require_attendance and new.shift_id is not null and coalesce(new.claim_type, '') <> 'CANC' then
    if not exists (select 1 from public.client_attendance a
                    where a.shift_id = new.shift_id and coalesce(a.worked_hours, 0) > 0) then
      raise exception 'No attendance recorded for this shift, so there is no evidence the support was delivered.'
        using errcode = '22023';
    end if;
  end if;
  return new;
end $function$;

drop trigger trg_ndis_claims_gates on public.ndis_claims;
create trigger trg_ndis_claims_gates
  before insert or update of unit_price, support_item_number, supports_delivered_from, supports_delivered_to,
                             claim_date, shift_id, client_id
  on public.ndis_claims for each row execute function public.tg_enforce_claim_gates();

-- ---------------------------------------------------------------------------------------------
-- 4. Row audit (house pattern) and 5. the revoke
-- ---------------------------------------------------------------------------------------------
create trigger audit_row_trigger after insert or update or delete on public.ndis_claims
  for each row execute function public.tg_audit_row();

revoke insert, update, delete, truncate on public.ndis_claims from authenticated, anon;

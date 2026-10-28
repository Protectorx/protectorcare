-- A subcontractor-delivered shift could be billed and paid without the PRTCAS leg.
--
-- bill_completed_shift bills a subcontractor shift (participant invoice line + provider remittance) once
-- client_shifts.authorization_status = 'authorized'. The only intended way there is authorize_shift: a coordinator leg
-- (manager+), a PRTCAS provider leg (platform_admin), two different people, each audited. Every route below was
-- reproduced on a database built from main:
--   1. client_shifts_update / _insert only check the tenant, authenticated holds table-wide UPDATE and INSERT, and
--      tg_client_shift_worker_pay_guard stops only non-staff workers. Any tenant staff member could PATCH
--      authorization_status = 'authorized', write the PRTCAS leg's columns, clear a recorded liability, or insert a
--      shift already authorised.
--   2. An authorisation was not tied to what it approved. After both legs, staff (or sub_change_shift, or a swap) could
--      move the shift to another subcontractor's worker, another client, other hours or another price, and it billed and
--      paid out on the new values.
--   3. Billing worked out "subcontractor-delivered" at billing time from columns staff can edit. Swap the worker to an
--      in-house one, clear delivered_by_entity_id, null employees.provider_id or business_entities.provider_id, bill,
--      put it back: the shift billed as in-house with no legs at all. A BR-1 space shift whose worker had no provider
--      link was never seen as subcontracted, because client_shifts.subcontractor_entity_id was not read.
--   4. provider_remittances and subcontractor_shift_claims took direct INSERT/UPDATE from tenant managers: a payable
--      remittance for any shift and amount, a forged claim that review_subcontractor_claim then paid (for another
--      tenant's participant too), or a reviewed claim set back to pending_review and paid twice.
--   5. authorize_shift compared tenants with <>, so a caller with no tenant (NULL) passed the check.
--
-- Fixes, in order: the authorisation columns change only in server code; a change to who delivers, for whom, when or
-- at what price sends an authorised shift back to the queue (once it is on an invoice its money follows the invoice
-- instead, and who delivered it can't change); the delivering subcontractor is recorded on the shift when it is
-- delivered (or its attendance names a subcontractor's worker) and billing uses it; provider links on workers and entities change only in server code; the
-- remittance and claim tables are written only by their SECURITY DEFINER functions; the tenant check refuses NULL.
-- "Server code" throughout means SECURITY DEFINER functions (they run as their owner) and service_role; a request
-- made as authenticated or anon is refused whatever its app role, platform_admin included.

-- ---------------------------------------------------------------------------------------------------------------
-- 1. The delivering subcontractor, and how it is worked out.
-- ---------------------------------------------------------------------------------------------------------------
alter table public.client_shifts add column if not exists delivered_provider_id uuid;

comment on column public.client_shifts.delivered_provider_id is
  'The subcontractor (ndis.providers.id) that delivered this shift, recorded when it starts or completes (or when its attendance names a subcontractor''s worker) and kept after: changing the worker, delivered_by_entity_id or subcontractor_entity_id afterwards does not make a subcontractor delivery in-house. Set by server code only (tg_client_shift_authorization_scope, tg_attendance_delivering_provider); billing uses it when the live links give no provider.';

create or replace function public._shift_live_provider(_employee_id uuid, _delivered_by_entity_id uuid, _subcontractor_entity_id uuid)
returns uuid
language sql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
  select coalesce(
    (select e.provider_id from public.employees e where e.id = _employee_id),
    (select be.provider_id from public.business_entities be where be.id = _delivered_by_entity_id),
    (select be.provider_id from public.business_entities be where be.id = _subcontractor_entity_id));
$$;

comment on function public._shift_live_provider(uuid, uuid, uuid) is
  'The subcontractor a shift is delivered by, from its current links: the worker''s provider, else the delivering entity''s, else the BR-1 space''s. Server-side only.';

revoke all on function public._shift_live_provider(uuid, uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------------
-- 2. Direct writes to the authorisation columns are refused (SECURITY INVOKER, so current_user is the caller).
-- ---------------------------------------------------------------------------------------------------------------
create or replace function public.tg_client_shift_authorization_guard()
returns trigger
language plpgsql
set search_path to 'public', 'pg_catalog'
as $$
begin
  if current_user not in ('authenticated', 'anon') then return new; end if;
  if tg_op = 'INSERT' then
    if coalesce(new.authorization_status, 'pending') <> 'pending'
       or new.coordinator_authorized_by is not null or new.coordinator_authorized_at is not null
       or new.provider_authorized_by is not null or new.provider_authorized_at is not null
       or coalesce(new.subcontractor_liability, false) or new.delivered_provider_id is not null then
      raise exception 'a new shift starts unauthorised — the support coordinator and PRTCAS authorise it from the shift authorisation queue'
        using errcode = '42501';
    end if;
    return new;
  end if;
  if new.authorization_status is distinct from old.authorization_status
     or new.coordinator_authorized_by is distinct from old.coordinator_authorized_by
     or new.coordinator_authorized_at is distinct from old.coordinator_authorized_at
     or new.provider_authorized_by is distinct from old.provider_authorized_by
     or new.provider_authorized_at is distinct from old.provider_authorized_at
     or new.subcontractor_liability is distinct from old.subcontractor_liability
     or new.delivered_provider_id is distinct from old.delivered_provider_id then
    raise exception 'a shift''s authorisation is recorded from the shift authorisation queue (support coordinator and PRTCAS legs) — it can''t be changed directly'
      using errcode = '42501';
  end if;
  return new;
end $$;

comment on function public.tg_client_shift_authorization_guard() is
  'Refuses direct (authenticated/anon) writes to client_shifts.authorization_status, the coordinator/provider leg columns, subcontractor_liability and delivered_provider_id, on insert and update. Only server code changes them: authorize_shift (the legs), bill_completed_shift (the liability), tg_client_shift_authorization_scope (resets and the delivering provider), and service_role.';

revoke all on function public.tg_client_shift_authorization_guard() from public, anon, authenticated;

create or replace trigger trg_client_shift_authorization_guard
  before insert or update on public.client_shifts
  for each row execute function public.tg_client_shift_authorization_guard();

-- ---------------------------------------------------------------------------------------------------------------
-- 3. An authorisation covers what was authorised, and the delivering subcontractor is recorded. SECURITY DEFINER, for
--    every caller (sub_change_shift and swaps included). Named to fire after the guard above: BEFORE triggers fire in
--    name order, so the guard sees only the caller's own changes, not this reset.
-- ---------------------------------------------------------------------------------------------------------------
create or replace function public.tg_client_shift_authorization_scope()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_live uuid;
  v_provider_changed boolean := false;
  v_held boolean;
  v_changed text[] := '{}';
begin
  v_live := public._shift_live_provider(new.employee_id, new.delivered_by_entity_id, new.subcontractor_entity_id);

  if tg_op = 'UPDATE' then
    v_held := old.authorization_status = 'authorized' or old.coordinator_authorized_at is not null or old.provider_authorized_at is not null;
    if new.employee_id is distinct from old.employee_id or new.delivered_by_entity_id is distinct from old.delivered_by_entity_id
       or new.subcontractor_entity_id is distinct from old.subcontractor_entity_id then
      v_provider_changed := v_live is distinct from public._shift_live_provider(old.employee_id, old.delivered_by_entity_id, old.subcontractor_entity_id);
    end if;
    -- A billed shift's money follows its invoice (dispute, correct, re-issue), not the authorisation queue, and who
    -- delivered it stays as billed: take it off the invoice first to change that.
    if (v_provider_changed or v_held) and public.shift_invoice_id(new.id) is not null then
      if v_provider_changed then
        raise exception 'this shift is on an invoice — take it off the invoice before changing which subcontractor delivered it'
          using errcode = 'check_violation';
      end if;
      v_held := false;
    end if;
    if v_held and new.authorization_status is not distinct from old.authorization_status then
      if new.client_id is distinct from old.client_id then v_changed := v_changed || 'client'::text; end if;
      if new.shift_date is distinct from old.shift_date or new.start_time is distinct from old.start_time
         or new.end_time is distinct from old.end_time then v_changed := v_changed || 'time'::text; end if;
      if new.unit_price is distinct from old.unit_price then v_changed := v_changed || 'price'::text; end if;
      if new.ndis_support_item_number is distinct from old.ndis_support_item_number then v_changed := v_changed || 'support item'::text; end if;
      if v_provider_changed then v_changed := v_changed || 'subcontractor'::text; end if;
      if cardinality(v_changed) > 0 then
        new.authorization_status := 'pending';
        new.coordinator_authorized_by := null; new.coordinator_authorized_at := null;
        new.provider_authorized_by := null; new.provider_authorized_at := null;
        insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
        values (new.tenant_id, auth.uid(), 'shift_authorization_reset', 'client_shift', new.id,
                jsonb_build_object('authorization_status', old.authorization_status,
                                   'coordinator_authorized_by', old.coordinator_authorized_by,
                                   'provider_authorized_by', old.provider_authorized_by),
                jsonb_build_object('changed', to_jsonb(v_changed)));
      end if;
    end if;
  end if;

  -- Recorded when the visit starts or completes ('approved' is still before delivery) and kept, so a later change of
  -- worker or entity doesn't make a subcontractor's delivery in-house. A value server code sets (the attendance trigger
  -- below) is kept too; a caller can't set one (the guard above refuses it).
  if new.status in ('in_progress', 'completed') then
    new.delivered_provider_id := coalesce(v_live, case when tg_op = 'UPDATE' then old.delivered_provider_id end, new.delivered_provider_id);
  elsif tg_op = 'UPDATE' then
    new.delivered_provider_id := coalesce(old.delivered_provider_id, new.delivered_provider_id);
  end if;
  return new;
end $$;

comment on function public.tg_client_shift_authorization_scope() is
  'An authorised (or part-authorised) shift whose client, date/times, price, support item or delivering subcontractor changes goes back to pending with both legs cleared (audited as shift_authorization_reset) — unless it is on an invoice, where the delivering subcontractor can''t change and other changes leave the authorisation alone. Records delivered_provider_id once the shift is in progress or completed and keeps it.';

revoke all on function public.tg_client_shift_authorization_scope() from public, anon, authenticated;

create or replace trigger trg_client_shift_authorization_scope
  before insert or update on public.client_shifts
  for each row execute function public.tg_client_shift_authorization_scope();

-- A delivery recorded only through attendance (a manual timesheet approved on a shift still 'scheduled') records its
-- subcontractor too, so moving the shift to an in-house worker afterwards doesn't bill it as in-house.
create or replace function public.tg_attendance_delivering_provider()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_provider uuid;
begin
  if new.shift_id is null or new.employee_id is null then return null; end if;
  select e.provider_id into v_provider from public.employees e where e.id = new.employee_id;
  if v_provider is null then return null; end if;
  update public.client_shifts cs set delivered_provider_id = v_provider
   where cs.id = new.shift_id and cs.delivered_provider_id is null and public.shift_invoice_id(cs.id) is null;
  return null;
end $$;

comment on function public.tg_attendance_delivering_provider() is
  'Attendance by a subcontractor''s worker records that subcontractor as the shift''s delivered_provider_id (when none is recorded and the shift is not on an invoice).';

revoke all on function public.tg_attendance_delivering_provider() from public, anon, authenticated;

create or replace trigger trg_attendance_delivering_provider
  after insert or update of employee_id, shift_id on public.client_attendance
  for each row execute function public.tg_attendance_delivering_provider();

-- Shifts already started or delivered by a subcontractor, or with a subcontractor's attendance, get it recorded.
update public.client_shifts cs
   set delivered_provider_id = x.provider_id
  from (select s.id,
               coalesce(case when s.status in ('in_progress', 'completed')
                             then public._shift_live_provider(s.employee_id, s.delivered_by_entity_id, s.subcontractor_entity_id) end,
                        (select e.provider_id from public.client_attendance a join public.employees e on e.id = a.employee_id
                          where a.shift_id = s.id and e.provider_id is not null
                          order by a.created_at limit 1)) as provider_id
          from public.client_shifts s
         where s.delivered_provider_id is null) x
 where x.id = cs.id and x.provider_id is not null;

-- ---------------------------------------------------------------------------------------------------------------
-- 4. Billing reads the recorded subcontractor too, and the BR-1 space link (only the provider lookup changes).
-- ---------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.bill_completed_shift(_shift_id uuid, _actor uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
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
  v_bucket uuid;
  v_code text;
  v_debited boolean := false;
  v_remit boolean := false;
  v_fee_tier text; v_fee_frac numeric; v_fee numeric; v_remit_amt numeric;
  v_on_hold boolean := false;
  v_desc text;
  v_eng jsonb; v_cfg jsonb; v_plan uuid; v_class_id uuid; v_route text;
  v_unit text; v_qty numeric; v_gst public.ndis_gst_treatment;
  v_week date; v_payer text; v_line uuid; v_sort int; v_existing uuid; v_new_invoice boolean := false;
begin
  -- Row lock: two billers of the same shift (clock-out + sweeper + generator) serialise here.
  select cs.*, c.name as client_name
    into s
  from public.client_shifts cs
  join public.clients c on c.id = cs.client_id
  where cs.id = _shift_id
  for update of cs;
  if not found then return jsonb_build_object('billed', false, 'reason', 'shift_not_found'); end if;

  -- Already on a live invoice (weekly line or legacy per-shift invoice): never bill twice.
  v_existing := public.shift_invoice_id(_shift_id);
  if v_existing is not null then
    return jsonb_build_object('billed', true, 'invoice_id', v_existing, 'existing', true,
      'invoice_number', (select invoice_number from public.invoices where id = v_existing));
  end if;

  if s.status <> 'completed' then
    return jsonb_build_object('billed', false, 'reason', 'not_completed');
  end if;
  -- Staff removed this shift from an invoice (a dispute correction): automatic billing leaves it alone.
  -- A staff member can still bill it deliberately (an actor is passed).
  if _actor is null
     and coalesce((select max(l.created_at) from public.invoice_shift_links l
                     where l.shift_id = _shift_id and l.released_reason = 'removed_by_staff'), '-infinity')
       > coalesce((select max(l.created_at) from public.invoice_shift_links l
                     where l.shift_id = _shift_id and l.released_reason is distinct from 'removed_by_staff'), '-infinity') then
    return jsonb_build_object('billed', false, 'reason', 'removed_by_staff');
  end if;
  if coalesce(s.segment, 'ndis') not in ('ndis', 'aged_care') then
    return jsonb_build_object('billed', false, 'reason', 'segment_not_billable');
  end if;

  -- ---- ENGAGEMENT + CLASSIFICATION GATE ----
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

  -- The worker's provider, else the delivering entity's, else the BR-1 space's; a shift a subcontractor
  -- delivered stays theirs even if the worker or entity on it is changed afterwards (delivered_provider_id).
  v_provider := coalesce(public._shift_live_provider(s.employee_id, s.delivered_by_entity_id, s.subcontractor_entity_id),
                         s.delivered_provider_id);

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

  -- ---- UNIT OF MEASURE (phase A2): 'H' bills worked hours, anything else one occurrence ----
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
    select g.gst_treatment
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

  -- ---- PAYER: plan manager / support coordinator named on the plan ----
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

  -- ---- THE PARTICIPANT-WEEK-PAYER DRAFT ----
  v_week  := public.billing_week_start(s.shift_date);
  v_payer := concat_ws(':', coalesce(v_cfg->>'config_key', v_route), v_plan::text, coalesce(v_partner::text, 'none'));
  perform pg_advisory_xact_lock(hashtextextended(
    'weekly_invoice:' || s.tenant_id::text || ':' || s.client_id::text || ':' || v_week::text || ':' || v_payer, 0));

  select i.id, i.invoice_number into v_invoice_id, v_invoice_number
    from public.invoices i
   where i.tenant_id = s.tenant_id and i.source_type = 'participant_week'
     and i.billing_client_id = s.client_id and i.billing_week_start = v_week
     and i.billing_payer_key = v_payer and i.status = 'draft' and i.deleted_at is null
     and i.reopened_at is null
   for update;

  if v_invoice_id is null then
    v_invoice_id := gen_random_uuid();
    -- The real number (next_invoice_number) is assigned when the week is issued.
    v_invoice_number := 'DRAFT-' || v_invoice_id::text;
    insert into public.invoices
      (id, tenant_id, invoice_number, status, subtotal, tax_amount, total, due_date, created_by,
       source_type, source_id, partner_id, reference, notes, engagement_classification_id,
       billing_client_id, billing_week_start, billing_payer_key, billing_config_key, billing_care_plan_id)
    values
      (v_invoice_id, s.tenant_id, v_invoice_number, 'draft', 0, 0, 0, null, _actor,
       'participant_week', v_invoice_id, v_partner, s.client_name,
       format('%s weekly invoice: %s, services %s to %s. (server-billed, route %s)',
              case when v_cfg->>'program' = 'aged_care' then 'Aged-care' else 'NDIS' end,
              s.client_name, to_char(v_week, 'FMDD Mon YYYY'), to_char(v_week + 6, 'FMDD Mon YYYY'), v_route),
       v_class_id, s.client_id, v_week, v_payer, v_cfg->>'config_key', v_plan);
    v_new_invoice := true;
  end if;

  v_desc := case when s.ndis_support_item_number is not null
                 then format('NDIS %s: %s (%sh)', s.ndis_support_item_number, s.client_name, v_hours)
                 else format('Care shift: %s (%sh)', s.client_name, v_hours) end;
  select coalesce(max(li.sort_order), 0) + 1 into v_sort
    from public.invoice_line_items li where li.invoice_id = v_invoice_id;

  insert into public.invoice_line_items
    (tenant_id, invoice_id, description, quantity, unit_price, tax_rate, service_date, sort_order,
     support_item_number, unit, gst_treatment, shift_id)
  values
    (s.tenant_id, v_invoice_id,
     format('%s — %s %s–%s', v_desc, to_char(s.shift_date, 'Dy DD Mon'),
            left(s.start_time::text, 5), left(s.end_time::text, 5)),
     v_qty, s.unit_price, 0, s.shift_date, v_sort,
     s.ndis_support_item_number, coalesce(v_unit, 'H'), v_gst, _shift_id)
  returning id into v_line;

  -- The unique index on live links makes a second bill of this shift impossible (it raises).
  insert into public.invoice_shift_links (tenant_id, shift_id, invoice_id, line_item_id, created_by)
  values (s.tenant_id, _shift_id, v_invoice_id, v_line, _actor);

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (s.tenant_id, _actor, case when v_new_invoice then 'created' else 'shift_added' end, 'invoice', v_invoice_id,
          jsonb_build_object('source', 'participant_week', 'week_start', v_week, 'payer_key', v_payer,
                             'shift_id', _shift_id, 'line_item_id', v_line, 'line_total', v_total,
                             'ndis_support_item', s.ndis_support_item_number,
                             'rate_source', 'ndis_price_guide', 'claim_route', v_route,
                             'config_key', v_cfg->>'config_key', 'classification_id', v_class_id,
                             'classification_version', v_cfg->>'classification_version',
                             'care_plan_id', v_plan, 'billed_by', 'server'));

  -- ---- BUDGET DEBIT: per shift (was per invoice; a weekly invoice debits once per line) ----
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
         source_type, source_id, shift_id, invoice_id, idempotency_key, description, created_by)
      values
        (s.tenant_id, s.client_id, v_bucket, 'debit', v_total,
         'shift', _shift_id, _shift_id, v_invoice_id, 'debit:shift:' || _shift_id::text,
         format('Invoice debit (week of %s)', v_week), _actor)
      on conflict (idempotency_key) where idempotency_key is not null do nothing;
      v_debited := true;
    exception when others then
      perform public._raise_shift_alert(s.tenant_id, _shift_id, s.client_id, s.employee_id,
        'budget_debit_failed', 'medium',
        'Shift billed but the budget was not debited',
        format('%s — %s: %s', s.client_name, s.shift_date, sqlerrm));
    end;
  end if;

  -- ---- SUBCONTRACTOR REMITTANCE: per shift ----
  if v_provider is not null
     and not exists (select 1 from public.provider_remittances pr where pr.shift_id = _shift_id and pr.entry_kind = 'original') then
    begin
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
              jsonb_build_object('provider_id', v_provider, 'shift_id', _shift_id, 'gross', v_total,
                                 'fee_pct', round(v_fee_frac * 100, 2), 'fee', v_fee,
                                 'remittance', v_remit_amt, 'fee_tier', v_fee_tier,
                                 'fee_model', 'flat'));
    exception when others then
      perform public._raise_shift_alert(s.tenant_id, _shift_id, s.client_id, s.employee_id,
        'remittance_failed', 'high',
        'Shift billed but the subcontractor remittance was not recorded',
        format('%s — %s: %s', s.client_name, s.shift_date, sqlerrm));
    end;
  end if;

  perform public._reconcile_shift_charges(_shift_id, 'shift billed', _actor);

  update public.client_shifts set is_locked = true, locked_at = now() where id = _shift_id;

  return jsonb_build_object(
    'billed', true, 'invoice_id', v_invoice_id, 'invoice_number', v_invoice_number,
    'invoice_status', 'draft', 'new_invoice', v_new_invoice,
    'week_start', v_week, 'week_closed', public.billing_week_closed(s.tenant_id, v_week),
    'line_item_id', v_line,
    'total', v_total, 'hours', v_hours, 'quantity', v_qty, 'unit', coalesce(v_unit, 'H'),
    'claim_route', v_route, 'config_key', v_cfg->>'config_key',
    'classification_version', v_cfg->>'classification_version',
    'ndis_claim_created', false, 'claim_on_issue', (v_route = 'ndia_proda' and s.ndis_support_item_number is not null),
    'budget_debited', v_debited, 'remittance_created', v_remit,
    'fee_pct', round(v_fee_frac * 100, 2));
end; $function$;

-- The queue lists exactly the shifts billing treats as subcontractor-delivered, or a shift billing refuses could
-- never be authorised.
create or replace function public.get_shifts_awaiting_authorization()
returns table(shift_id uuid, shift_date date, start_time time without time zone, end_time time without time zone, status text,
              client_name text, employee_name text, provider_name text, authorization_status text,
              subcontractor_liability boolean, coordinator_done boolean, provider_done boolean, unit_price numeric)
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
  left join public.business_entities dbe on dbe.id = cs.delivered_by_entity_id
  left join public.business_entities sbe on sbe.id = cs.subcontractor_entity_id
  -- the same order as public._shift_live_provider, then the recorded one (joins, not a per-row call: every in-house
  -- shift is 'pending' too)
  left join ndis.providers p on p.id = coalesce(e.provider_id, dbe.provider_id, sbe.provider_id, cs.delivered_provider_id)
  where cs.tenant_id = public.get_user_tenant_id(auth.uid())
    and (public.has_role(auth.uid(), 'manager'::app_role)
         or public.has_role(auth.uid(), 'company_admin'::app_role)
         or public.has_role(auth.uid(), 'platform_admin'::app_role))
    and coalesce(cs.authorization_status, 'pending') in ('pending', 'rejected')
    and coalesce(e.provider_id, dbe.provider_id, sbe.provider_id, cs.delivered_provider_id) is not null
  order by cs.shift_date desc, cs.start_time;
$$;

-- ---------------------------------------------------------------------------------------------------------------
-- 5. authorize_shift: a caller with no tenant is refused (only the tenant comparison changes).
-- ---------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.authorize_shift(_shift_id uuid, _role text, _approve boolean, _note text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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

  -- is distinct from: a caller with no tenant (NULL) is refused too, not let through by a NULL comparison.
  if public.get_user_tenant_id(v_uid) is distinct from s.tenant_id then
    raise exception 'not_authorised' using errcode = '42501';
  end if;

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
    -- Clear BOTH legs so a later re-authorization starts clean (a rejection after one leg was
    -- recorded must not leave that leg to silently combine with a future opposite leg).
    update public.client_shifts
    set authorization_status = 'rejected',
        coordinator_authorized_by = null, coordinator_authorized_at = null,
        provider_authorized_by = null, provider_authorized_at = null,
        updated_at = now()
    where id = _shift_id;
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    values (s.tenant_id, v_uid, 'shift_authorization_rejected', 'client_shift', _shift_id,
            jsonb_build_object('role', _role, 'note', _note));
    return jsonb_build_object('status', 'rejected');
  end if;

  -- Two-person control: the same user may not satisfy both legs (a platform_admin qualifies as
  -- coordinator too, so without this one person could self-authorize end to end).
  if _role = 'coordinator' and s.provider_authorized_by is not null and s.provider_authorized_by = v_uid then
    raise exception 'the same person cannot provide both authorization legs' using errcode = '42501';
  end if;
  if _role = 'provider' and s.coordinator_authorized_by is not null and s.coordinator_authorized_by = v_uid then
    raise exception 'the same person cannot provide both authorization legs' using errcode = '42501';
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

    update public.shift_alerts
    set status = 'resolved', resolved_at = now(), resolved_by = v_uid,
        resolution_notes = 'Shift authorized (coordinator + provider)'
    where shift_id = _shift_id and alert_type = 'unauthorized_subcontractor' and status = 'open';

    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    values (s.tenant_id, v_uid, 'shift_authorized', 'client_shift', _shift_id,
            jsonb_build_object('note', _note));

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
end; $function$;


-- ---------------------------------------------------------------------------------------------------------------
-- 6. Provider links on workers and entities change only in server code (PRTCAS onboarding: record_onboarding_review,
--    ensure_provider_link, _provision_entity_worker; the invite-entity-worker and ndis-admin edge functions). No app
--    screen writes them; a tenant or PRTCAS admin unlinking one made that subcontractor's shifts bill as in-house.
-- ---------------------------------------------------------------------------------------------------------------
create or replace function public.tg_provider_link_guard()
returns trigger
language plpgsql
set search_path to 'public', 'pg_catalog'
as $$
begin
  if current_user not in ('authenticated', 'anon') then return new; end if;
  if (tg_op = 'INSERT' and new.provider_id is not null)
     or (tg_op = 'UPDATE' and new.provider_id is distinct from old.provider_id) then
    raise exception 'a subcontractor link is set by PRTCAS onboarding — it can''t be changed here'
      using errcode = '42501';
  end if;
  return new;
end $$;

comment on function public.tg_provider_link_guard() is
  'Refuses direct (authenticated/anon) writes to provider_id on employees and business_entities. Billing decides whether a shift was subcontracted from these links, so they change only through PRTCAS onboarding (SECURITY DEFINER functions and service_role).';

revoke all on function public.tg_provider_link_guard() from public, anon, authenticated;

create or replace trigger trg_employees_provider_link_guard
  before insert or update on public.employees
  for each row execute function public.tg_provider_link_guard();

create or replace trigger trg_business_entities_provider_link_guard
  before insert or update on public.business_entities
  for each row execute function public.tg_provider_link_guard();

-- ---------------------------------------------------------------------------------------------------------------
-- 7. Remittances and subcontractor claims are written only by their SECURITY DEFINER functions (bill_completed_shift,
--    _reconcile_shift_charges, review_subcontractor_claim, submit_subcontractor_invoice, record_funder_payment,
--    request/cancel_remittance_payment(_request), mark_remittance_paid, release_contractor_faults,
--    tg_stage_subcontractor_claim). The app only reads both tables. Staff keep SELECT.
-- ---------------------------------------------------------------------------------------------------------------
revoke insert, update, delete on public.provider_remittances from anon, authenticated;
revoke insert, update, delete on public.subcontractor_shift_claims from anon, authenticated;

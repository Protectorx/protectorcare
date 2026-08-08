-- Post-review hardening of the wiring-audit fixes. Each block cites the adversarial-review
-- finding it closes. Verified against the live schema before writing.

-- ── Finding 3: cross-tenant actuation via SECURITY DEFINER billing helpers ──────────────────
-- bill_completed_shift and the sweeper are granted to `authenticated` but check no tenant, so any
-- logged-in user could bill any tenant's shift by uuid. Nothing in the app calls them directly
-- (grep-confirmed) — they are invoked only by other SECURITY DEFINER functions
-- (worker_mobile_clock_out, authorize_shift) and the pg_cron sweeper, all of which run as the
-- owner and are unaffected by revoking the public/authenticated grant.
revoke execute on function public.bill_completed_shift(uuid, uuid) from authenticated;
revoke execute on function public.bill_unbilled_completed_shifts(integer) from authenticated;

-- ── Finding 3 + 12: next_invoice_number tenant guard + poison-proof seed ────────────────────
-- next_invoice_number IS called from the browser (the TS finance paths), so it stays granted —
-- but must refuse a foreign tenant's counter, and its first-call seed must not ingest the
-- timestamp fallback the TS client emits on RPC failure ("INV-CARE-T<ms>"), which the loose
-- `(\d+)$` match would read as a ~1.75e12 sequence number and permanently jump the counter.
create or replace function public.next_invoice_number(_tenant uuid, _prefix text)
returns text
language plpgsql
security definer
set search_path to 'public'
as $$
declare v bigint;
begin
  -- A real user may only draw their own tenant's sequence. auth.uid() is NULL for the internal
  -- callers (pg_cron sweeper; worker_mobile_clock_out runs on a PIN session, not a Supabase JWT),
  -- so this never blocks server-side billing.
  if auth.uid() is not null and _tenant is distinct from public.get_user_tenant_id(auth.uid()) then
    raise exception 'cross_tenant_denied' using errcode = '42501';
  end if;

  insert into public.invoice_counters (tenant_id, prefix, last_value)
  values (_tenant, _prefix, 1)
  on conflict (tenant_id, prefix)
  do update set last_value = invoice_counters.last_value + 1
  returning last_value into v;

  if v = 1 then
    -- STRICT suffix match: only "<prefix>-<digits>" seeds the sequence. The "<prefix>-T<ms>"
    -- fallback is deliberately excluded.
    select greatest(1, coalesce(max((regexp_match(invoice_number, '-(\d+)$'))[1]::bigint), 0) + 1)
      into v
    from public.invoices
    where tenant_id = _tenant and invoice_number ~ ('^' || _prefix || '-\d+$');
    update public.invoice_counters set last_value = v
    where tenant_id = _tenant and prefix = _prefix;
  end if;

  return _prefix || '-' || lpad(v::text, 4, '0');
end; $$;

-- ── Finding 2: review_subcontractor_claim billed the WRONG tenant's shift ───────────────────
-- subcontractor_shift_claims.shift_id is the SUBCONTRACTOR's own-tenant mirror shift
-- (stage_subcontractor_claim sets shift_id = NEW.id where NEW.tenant_id is the sub's tenant),
-- delivered against a MIRROR client — NOT the umbrella participant's shift. My Fix-2 addition
-- called bill_completed_shift on it, which would have created an invoice + NDIS claim + budget
-- debit inside the SUBCONTRACTOR's workspace against the mirror client. Reverted to the original
-- behaviour: authorise the claim and create the provider remittance (the payout), nothing more.
--
-- KNOWN GAP (unchanged by this revert, honestly restated): for the MIRROR-delivery model the
-- umbrella still has no participant-side invoice/claim — that needs a proper umbrella-side
-- invoice against the real participant (r.participant_id in r.tenant_id), which is a build, not a
-- one-line fix, and must not be faked by billing the sub's mirror shift. The NATIVE
-- worker-delivery model (employees.provider_id set, shift in the umbrella tenant) IS fully closed
-- by authorize_shift below.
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
  elsif _decision = 'reject' then
    update public.subcontractor_shift_claims
      set status='rejected', review_note=_note, reviewed_by=v_uid, reviewed_at=now(), updated_at=now()
      where id=_claim_id;
  else
    raise exception 'invalid decision';
  end if;

  return jsonb_build_object('status', _decision, 'remittance_id', v_remit_id, 'fee_pct', v_fee_pct, 'fee_tier', v_tier);
end; $$;

-- ── Finding 4: cancel-release double-counted an already-billed shift ────────────────────────
-- The recompute derives committed = GREATEST(0, Σcommit − Σdebit) bucket-wide. A billed shift's
-- debit already nets its commit out arithmetically, so writing a release (negative commit) on top
-- when a billed shift is cancelled subtracts the amount a SECOND time — dragging the bucket's
-- committed figure below what other live shifts still reserve. Only release when the shift was
-- never billed (no debit exists for it).
create or replace function public.tg_shift_funding_commit()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_bucket uuid; v_code text; v_hours numeric; v_est numeric;
begin
  if new.status in ('scheduled', 'in_progress')
     and new.employee_id is not null
     and coalesce(new.unit_price, 0) > 0
     and coalesce(new.is_demo_data, false) = false
     and (tg_op = 'INSERT'
          or old.employee_id is distinct from new.employee_id
          or old.status is distinct from new.status
          or old.unit_price is distinct from new.unit_price)
  then
    v_hours := round((extract(epoch from (
      (new.shift_date + new.end_time
        + case when new.end_time <= new.start_time then interval '24 hours' else interval '0' end)
      - (new.shift_date + new.start_time))) / 3600.0)::numeric, 2);
    v_est := round(coalesce(v_hours, 0) * new.unit_price, 2);
    if v_est > 0 then
      v_code := public.ndis_item_bucket_code(new.ndis_support_item_number);
      select b.id into v_bucket from public.funding_buckets b
      where b.client_id = new.client_id and b.segment = coalesce(new.segment, 'ndis')
        and coalesce(b.is_active, true)
        and (v_code is null or b.category_code = v_code)
      order by b.created_at limit 1;
      if v_bucket is not null then
        insert into public.budget_ledger
          (tenant_id, client_id, funding_bucket_id, entry_type, amount,
           source_type, source_id, shift_id, idempotency_key, description, created_by)
        values
          (new.tenant_id, new.client_id, v_bucket, 'commit', v_est,
           'shift', new.id, new.id, 'commit:shift:' || new.id::text, 'Roster commit (shift)',
           nullif(new.created_by, '')::uuid)
        on conflict (idempotency_key) where idempotency_key is not null do nothing;
      end if;
    end if;
  end if;

  if tg_op = 'UPDATE' and new.status = 'cancelled' and old.status is distinct from new.status then
    -- Only release a commit that was never converted to a debit. A billed shift's debit already
    -- nets its commit out arithmetically (recompute is bucket-wide), so releasing on top would
    -- double-subtract. The debit is tagged with the INVOICE, not the shift, so detect billing by
    -- invoice-existence rather than a shift_id debit lookup.
    if not exists (
      select 1 from public.invoices
      where tenant_id = new.tenant_id and source_type = 'client_shift'
        and source_id = new.id and deleted_at is null
    ) then
      insert into public.budget_ledger
        (tenant_id, client_id, funding_bucket_id, entry_type, amount,
         source_type, source_id, shift_id, idempotency_key, description)
      select bl.tenant_id, bl.client_id, bl.funding_bucket_id, 'commit', -bl.amount,
             'shift', new.id, new.id, 'release:shift:' || new.id::text,
             'Released — shift cancelled'
      from public.budget_ledger bl
      where bl.idempotency_key = 'commit:shift:' || new.id::text
      on conflict (idempotency_key) where idempotency_key is not null do nothing;
    end if;
  end if;

  return new;
exception when others then
  raise warning '[tg_shift_funding_commit] shift %: %', new.id, sqlerrm;
  return new;
end; $$;

-- ── Finding 7: two-person authorization could be one person; rejection left stale legs ──────
create or replace function public.authorize_shift(
  _shift_id uuid,
  _role text,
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
end; $$;

-- ── Finding 9: a REJECTED care plan left rosterable ghost draft shifts + daily nagging ──────
create or replace function public.reject_pending_care_plan(_care_plan_id uuid, _notes text)
returns void
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $function$
declare
  _tenant_id     uuid;
  _caller_tenant uuid := public.get_user_tenant_id(auth.uid());
  _has_role      bool;
  _extracted     jsonb;
begin
  if auth.uid() is null then
    raise exception 'auth required' using errcode = '42501';
  end if;
  if _notes is null or length(trim(_notes)) < 3 then
    raise exception 'rejection_notes_required' using errcode = '22000';
  end if;

  select tenant_id, ai_extracted_data into _tenant_id, _extracted
  from public.care_plans where id = _care_plan_id;
  if _tenant_id is null then
    raise exception 'care_plan_not_found' using errcode = '02000';
  end if;
  if _tenant_id is distinct from _caller_tenant then
    raise exception 'cross_tenant_denied' using errcode = '42501';
  end if;
  select exists (
    select 1 from public.user_roles
    where user_id = auth.uid() and role in ('company_admin','platform_admin')
  ) into _has_role;
  if not _has_role then
    raise exception 'admin_role_required' using errcode = '42501';
  end if;

  update public.care_plans          set review_status = 'dismissed' where id = _care_plan_id and review_status = 'pending_review';
  update public.care_plan_goals     set review_status = 'dismissed' where care_plan_id = _care_plan_id and review_status = 'pending_review';
  update public.care_plan_supports  set review_status = 'dismissed' where care_plan_id = _care_plan_id and review_status = 'pending_review';
  update public.funding_buckets     set review_status = 'dismissed' where care_plan_id = _care_plan_id and review_status = 'pending_review';

  -- Cancel the draft shifts the upload generated for this un-reviewed plan, so the roster-gap
  -- suggester stops nagging about them and nobody can roster a real worker onto a dismissed
  -- extraction's ghost shift. Drafts were never committed, so no funding release is needed.
  update public.client_shifts
  set status = 'cancelled', updated_at = now()
  where care_plan_id = _care_plan_id and status = 'draft';

  insert into public.agent_memory (
    tenant_id, agent_id, memory_type, content, category, confidence
  )
  select
    _tenant_id, a.id, 'outcome',
    jsonb_build_object(
      'flow', 'care_plan_extraction', 'admin_action', 'rejected', 'admin_notes', _notes,
      'extracted_keys', (select jsonb_agg(k) from jsonb_object_keys(coalesce(_extracted, '{}'::jsonb)) k)
    ),
    'extraction_quality', 0.1
  from public.agents a
  where a.tenant_id = _tenant_id and a.type = 'buyer' and a.status = 'active'
  limit 1;

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (
    _tenant_id, auth.uid(),
    'care_plan_rejected', 'care_plan', _care_plan_id,
    jsonb_build_object('review_status', 'dismissed', 'notes', _notes)
  );
end;
$function$;

-- ── Finding 6: same-day / already-started cover produced dead-on-arrival offers ─────────────
create or replace function public.broadcast_shift_offer(p_shift_id uuid, p_employee_ids uuid[], p_note text default null, p_expires_at timestamptz default null)
returns jsonb language plpgsql security definer set search_path to 'public','pg_catalog' as $$
declare v_uid uuid := auth.uid(); v_tenant uuid; s public.client_shifts; e uuid; v_user uuid; v_n int := 0; v_when text;
        v_expires timestamptz;
begin
  select * into s from public.client_shifts where id = p_shift_id for update;
  if not found then raise exception 'shift not found'; end if;
  v_tenant := s.tenant_id;
  if not (public.is_tenant_staff(v_uid) and v_tenant = public.get_user_tenant_id(v_uid)) then
    raise exception 'only tenant staff may broadcast shift offers';
  end if;
  if s.employee_id is not null or s.status in ('cancelled','completed') or coalesce(s.is_locked,false) then
    raise exception 'this shift is not open for offers';
  end if;

  -- Default 72h, clamped so an offer never outlives the shift start — but never lands in the
  -- past: same-day/urgent cover (a shift starting within 2h, or already started) keeps a short
  -- live window so it can still be filled. A late-but-filled care shift beats an unfilled one.
  v_expires := least(coalesce(p_expires_at, now() + interval '72 hours'),
                     greatest((s.shift_date + s.start_time)::timestamptz, now() + interval '2 hours'));

  v_when := to_char(s.shift_date, 'FMDay DD Mon') || ' ' || to_char(s.start_time, 'HH24:MI') || '–' || to_char(s.end_time, 'HH24:MI');
  foreach e in array p_employee_ids loop
    continue when not exists (select 1 from public.employees emp where emp.id = e and emp.tenant_id = v_tenant);
    continue when exists (select 1 from public.shift_offers o where o.shift_id = p_shift_id and o.offered_to_employee_id = e and o.status = 'pending');
    insert into public.shift_offers (tenant_id, shift_id, offered_to_employee_id, status, offered_at, offered_by, note, expires_at)
      values (v_tenant, p_shift_id, e, 'pending', now(), v_uid, p_note, v_expires);
    select user_id into v_user from public.employees where id = e;
    perform public._so_notify(v_tenant, v_user, 'New shift offer',
      format('You''ve been offered a shift: %s. Open the Shift offers tab to accept.', v_when), 'info', '/worker');
    v_n := v_n + 1;
  end loop;

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    values (v_tenant, v_uid, 'shift_offer_broadcast', 'client_shift', p_shift_id,
            jsonb_build_object('offered', v_n, 'expires_at', v_expires));
  return jsonb_build_object('offered', v_n, 'expires_at', v_expires);
end; $$;

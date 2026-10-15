-- G2: the Tier 2 rule from the Desktop design, enforced on the server.
--
--   Access & roles, Tier 2 card: "Payment release, restricted-status changes and audit exports require a
--   second factor + a second Tier 2 approver."  Profile Change Approvals: "Bank account … MFA + 2nd
--   approver required."
--
-- While the platform dual-factor override is on (public._dual_factor_on(), default on):
--
--  1. Subcontractor remittances. mark_remittance_paid() used to be role-only: one manager, one click.
--     Now paying is two steps: request_remittance_payment() by a Tier 2 user at MFA level (aal2), then
--     mark_remittance_paid() by a DIFFERENT Tier 2 user at aal2 — the same shape as
--     request_payment_release / approve_payment_release (20260928130000). For a shift whose remittance
--     was adjusted (it settles as one net across its open rows), every open row must carry the request:
--     a re-post that lands after the request clears it, so the approver never pays a net nobody asked for.
--     cancel_remittance_payment_request() withdraws a request.
--  2. Bank and super profile changes. review_profile_change() approve needs aal2 and two distinct Tier 2
--     approvers. The first approval is recorded on the row (status stays 'pending', so the sidebar badge
--     and the worker's "pending" view are unchanged); the 24 h cooling-off starts only at the second.
--     Rejecting stays a single action (declining a change can't move money). Emergency contact changes
--     are unchanged.
--  3. Guards so the two-step can't be skipped by writing the table directly:
--       * provider_remittances: an INSERT can never carry a payment request (staff may insert rows).
--       * profile_change_requests: an INSERT must be 'pending' with no review fields (workers insert their
--         own rows — previously a crafted insert could arrive already 'approved' and the cron would apply
--         it), and a direct client UPDATE can't touch the review fields (the "Admins manage requests"
--         FOR ALL policy previously allowed setting status = 'approved'). The definer RPCs, which run as
--         the function owner, are the only writers of those fields.
--
-- With the override off, behaviour is as before (one Tier 2 user, no MFA check on these two actions).
-- get_tier2_policy() lets tenant staff read whether the override is on (prtcas_access_overview is
-- PRTCAS-only), so the UI shows the right flow.

-- ── 0. policy read for tenant staff ─────────────────────────────────────────────────────────────
create or replace function public.get_tier2_policy()
returns jsonb language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
begin
  if auth.uid() is null then raise exception 'not_authorised' using errcode = '42501'; end if;
  return jsonb_build_object('dual_factor', public._dual_factor_on(), 'aal2', public._is_aal2());
end; $$;
revoke all on function public.get_tier2_policy() from public, anon;
grant execute on function public.get_tier2_policy() to authenticated;

-- ── 1. remittances ──────────────────────────────────────────────────────────────────────────────
alter table public.provider_remittances
  add column if not exists payment_requested_by uuid,
  add column if not exists payment_requested_by_name text,
  add column if not exists payment_requested_at timestamptz,
  add column if not exists paid_by uuid;

create or replace function public.tg_provider_remittances_request_guard()
returns trigger language plpgsql set search_path to 'public', 'pg_catalog' as $$
begin
  -- A payment request is only ever set by request_remittance_payment().
  new.payment_requested_by := null;
  new.payment_requested_by_name := null;
  new.payment_requested_at := null;
  if new.status is distinct from 'paid' then new.paid_by := null; end if;
  return new;
end; $$;
drop trigger if exists trg_provider_remittances_request_guard on public.provider_remittances;
create trigger trg_provider_remittances_request_guard before insert on public.provider_remittances
  for each row execute function public.tg_provider_remittances_request_guard();

-- The rows one payment covers: the clicked row, or every open row of an adjusted shift.
create or replace function public._remittance_settlement_rows(r public.provider_remittances)
returns uuid[] language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select case
    when r.shift_id is not null and exists (select 1 from public.provider_remittances x
                                             where x.shift_id = r.shift_id and x.entry_kind <> 'original')
    then (select coalesce(array_agg(x.id order by x.created_at), '{}'::uuid[]) from public.provider_remittances x
           where x.shift_id = r.shift_id and x.status in ('pending', 'approved'))
    else array[r.id] end;
$$;
revoke all on function public._remittance_settlement_rows(public.provider_remittances) from public, anon, authenticated;

create or replace function public._require_remittance_tier2(_remittance_id uuid)
returns public.provider_remittances
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); r public.provider_remittances;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if not (public.has_role(v_uid, 'manager'::app_role) or public.has_role(v_uid, 'company_admin'::app_role)
          or public.has_role(v_uid, 'platform_admin'::app_role)) then
    raise exception 'forbidden';
  end if;
  select * into r from public.provider_remittances where id = _remittance_id;
  if r.id is null then raise exception 'not found'; end if;
  if not public.has_role(v_uid, 'platform_admin'::app_role) and r.tenant_id <> public.get_user_tenant_id(v_uid) then
    raise exception 'forbidden';
  end if;
  return r;
end; $$;
revoke all on function public._require_remittance_tier2(uuid) from public, anon, authenticated;

create or replace function public.request_remittance_payment(_remittance_id uuid)
returns text language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid; r public.provider_remittances; v_ids uuid[]; v_held int; v_open int; v_name text;
begin
  v_uid := auth.uid();
  r := public._require_remittance_tier2(_remittance_id);
  if not public._dual_factor_on() then raise exception 'dual_factor_off'; end if;
  if not public._is_aal2() then raise exception 'mfa_required' using errcode = '42501'; end if;

  perform 1 from public.provider_remittances x
   where x.id = r.id or (r.shift_id is not null and x.shift_id = r.shift_id) for update;
  select * into r from public.provider_remittances where id = r.id;
  if r.status = 'held' then
    raise exception 'This remittance is on hold: %. Resolve the compliance faults first.', coalesce(r.held_reason, 'unresolved compliance faults');
  end if;
  if r.status = 'paid' then return 'paid'; end if;
  if r.status = 'superseded' then
    raise exception 'This remittance was superseded by a later adjustment of the same shift. Pay the latest re-posted amount instead.';
  end if;
  if r.status not in ('pending', 'approved') then raise exception 'cannot pay a remittance with status %', r.status; end if;

  v_ids := public._remittance_settlement_rows(r);
  if r.shift_id is not null and exists (select 1 from public.provider_remittances x
                                         where x.shift_id = r.shift_id and x.entry_kind <> 'original') then
    select count(*) into v_held from public.provider_remittances x where x.shift_id = r.shift_id and x.status = 'held';
    if v_held > 0 then raise exception 'Part of this shift''s remittance is on hold. Resolve the compliance faults first.'; end if;
  end if;
  select count(*) into v_open from public.provider_remittances x where x.id = any (v_ids) and x.payment_requested_by is null;
  if v_open = 0 then return 'payment_requested'; end if;   -- already requested (by anyone): idempotent

  select coalesce(nullif(btrim(p.full_name), ''), 'a Tier 2 user') into v_name from public.profiles p where p.id = v_uid;
  update public.provider_remittances x
     set payment_requested_by = v_uid, payment_requested_by_name = coalesce(v_name, 'a Tier 2 user'),
         payment_requested_at = now(), updated_at = now()
   where x.id = any (v_ids);
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (r.tenant_id, v_uid, 'remittance_payment_requested', 'provider_remittances', r.id,
          jsonb_build_object('rows', v_ids, 'shift_id', r.shift_id,
                             'amount', (select sum(x.remittance_amount) from public.provider_remittances x where x.id = any (v_ids))));
  return 'payment_requested';
end; $$;
revoke all on function public.request_remittance_payment(uuid) from public, anon;
grant execute on function public.request_remittance_payment(uuid) to authenticated;

create or replace function public.cancel_remittance_payment_request(_remittance_id uuid)
returns text language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid; r public.provider_remittances; v_ids uuid[];
begin
  v_uid := auth.uid();
  r := public._require_remittance_tier2(_remittance_id);
  if r.status not in ('pending', 'approved') then raise exception 'cannot change a remittance with status %', r.status; end if;
  v_ids := public._remittance_settlement_rows(r);
  update public.provider_remittances x
     set payment_requested_by = null, payment_requested_by_name = null, payment_requested_at = null, updated_at = now()
   where x.id = any (v_ids) and x.payment_requested_by is not null;
  if not found then return 'not_requested'; end if;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (r.tenant_id, v_uid, 'remittance_payment_request_cancelled', 'provider_remittances', r.id, jsonb_build_object('rows', v_ids));
  return 'cancelled';
end; $$;
revoke all on function public.cancel_remittance_payment_request(uuid) from public, anon;
grant execute on function public.cancel_remittance_payment_request(uuid) to authenticated;

-- mark_remittance_paid: the body of 20260929090600 plus the dual-factor step and paid_by.
create or replace function public.mark_remittance_paid(_remittance_id uuid)
returns text
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $function$
DECLARE
  v_uid uuid := auth.uid();
  r public.provider_remittances;
  cfg public.claim_gate_config;
  v_net numeric; v_n int; v_held int; v_funded timestamptz; v_after date; v_ids uuid[];
  v_dual boolean := public._dual_factor_on();
  v_settle uuid[]; v_unrequested int; v_self boolean; v_requester uuid;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  IF NOT (public.has_role(v_uid,'manager'::app_role)
       OR public.has_role(v_uid,'company_admin'::app_role)
       OR public.has_role(v_uid,'platform_admin'::app_role)) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  SELECT * INTO r FROM public.provider_remittances WHERE id = _remittance_id;
  IF r.id IS NULL THEN RAISE EXCEPTION 'not found'; END IF;
  IF NOT public.has_role(v_uid,'platform_admin'::app_role)
     AND r.tenant_id <> public.get_user_tenant_id(v_uid) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  -- A held remittance is held BECAUSE of unresolved compliance faults. Paying it out was one click
  -- away, which made the two-strike hold advisory in practice.
  IF r.status = 'held' THEN
    RAISE EXCEPTION 'This remittance is on hold: %. Resolve the compliance faults first.',
      coalesce(r.held_reason, 'unresolved compliance faults');
  END IF;
  IF r.status = 'paid' THEN
    RETURN 'paid';   -- idempotent
  END IF;
  IF r.status = 'superseded' THEN
    RAISE EXCEPTION 'This remittance was superseded by a later adjustment of the same shift. Pay the latest re-posted amount instead.';
  END IF;
  IF r.status NOT IN ('pending','approved') THEN
    RAISE EXCEPTION 'cannot pay a remittance with status %', r.status;
  END IF;

  -- Tier 2 rule (20261002050000): with the dual-factor override on, paying needs MFA and a request
  -- from a DIFFERENT Tier 2 user on every row this payment settles.
  IF v_dual THEN
    IF NOT public._is_aal2() THEN RAISE EXCEPTION 'mfa_required' USING ERRCODE = '42501'; END IF;
    PERFORM 1 FROM public.provider_remittances x
     WHERE x.id = r.id OR (r.shift_id IS NOT NULL AND x.shift_id = r.shift_id) FOR UPDATE;
    v_settle := public._remittance_settlement_rows(r);
    SELECT count(*) FILTER (WHERE x.payment_requested_by IS NULL),
           coalesce(bool_or(x.payment_requested_by = v_uid), false),
           min(x.payment_requested_by::text)::uuid
      INTO v_unrequested, v_self, v_requester
      FROM public.provider_remittances x WHERE x.id = ANY (v_settle);
    IF v_unrequested > 0 OR coalesce(array_length(v_settle, 1), 0) = 0 THEN
      RAISE EXCEPTION 'payment_request_required' USING ERRCODE = '42501';
    END IF;
    IF v_self THEN RAISE EXCEPTION 'second_approver_required' USING ERRCODE = '42501'; END IF;
  END IF;

  cfg := public.claim_gates_for(r.tenant_id);

  -- A shift whose remittance was adjusted (reversal / re-post rows) settles as ONE net amount: every
  -- unpaid row of the shift together. Paying rows one by one could send a superseded amount.
  IF r.shift_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.provider_remittances x
                                         WHERE x.shift_id = r.shift_id AND x.entry_kind <> 'original') THEN
    PERFORM 1 FROM public.provider_remittances x WHERE x.shift_id = r.shift_id FOR UPDATE;
    SELECT coalesce(sum(x.remittance_amount), 0), count(*), count(*) FILTER (WHERE x.status = 'held'),
           array_agg(x.id) FILTER (WHERE x.status IN ('pending', 'approved'))
      INTO v_net, v_n, v_held, v_ids
      FROM public.provider_remittances x
     WHERE x.shift_id = r.shift_id AND x.status IN ('pending', 'approved', 'held');
    IF v_held > 0 THEN
      RAISE EXCEPTION 'Part of this shift''s remittance is on hold. Resolve the compliance faults first.';
    END IF;
    IF v_net > 0 THEN
      -- Money goes out: the funder must have paid for this shift (recorded on any of its rows).
      SELECT min(x.funder_paid_at), min(x.payable_after) INTO v_funded, v_after
        FROM public.provider_remittances x WHERE x.shift_id = r.shift_id AND x.funder_paid_at IS NOT NULL;
      IF cfg.require_funder_payment_before_remittance AND v_funded IS NULL THEN
        RAISE EXCEPTION
          'The funder has not paid this yet. Record the funder payment first — a remittance paid before we are funded is money out the door against nothing.';
      END IF;
      IF v_after IS NOT NULL AND v_after > current_date THEN
        RAISE EXCEPTION 'Not payable until % (% days after the funder paid).',
          to_char(v_after, 'DD Mon YYYY'), cfg.remittance_days_after_funder_payment;
      END IF;
    END IF;
    UPDATE public.provider_remittances
       SET status = 'paid', paid_at = now(), paid_by = v_uid, updated_at = now()
     WHERE id = ANY (v_ids);
    INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    VALUES (r.tenant_id, v_uid,
            CASE WHEN v_net > 0 THEN 'remittance_shift_paid' WHEN v_net < 0 THEN 'remittance_shift_recovered' ELSE 'remittance_shift_netted' END,
            'provider_remittances', r.id,
            jsonb_build_object('shift_id', r.shift_id, 'net_amount', v_net, 'rows', v_ids,
                               'dual_factor', v_dual, 'requested_by', v_requester));
    RETURN 'paid';
  END IF;

  IF cfg.require_funder_payment_before_remittance AND r.funder_paid_at IS NULL THEN
    RAISE EXCEPTION
      'The funder has not paid this yet. Record the funder payment first — a remittance paid before we are funded is money out the door against nothing.';
  END IF;
  IF r.payable_after IS NOT NULL AND r.payable_after > current_date THEN
    RAISE EXCEPTION 'Not payable until % (% days after the funder paid).',
      to_char(r.payable_after, 'DD Mon YYYY'), cfg.remittance_days_after_funder_payment;
  END IF;

  UPDATE public.provider_remittances
     SET status = 'paid', paid_at = now(), paid_by = v_uid, updated_at = now()
   WHERE id = _remittance_id;
  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  VALUES (r.tenant_id, v_uid, 'remittance_paid', 'provider_remittances', r.id,
          jsonb_build_object('amount', r.remittance_amount, 'dual_factor', v_dual, 'requested_by', v_requester));
  RETURN 'paid';
END $function$;
revoke all on function public.mark_remittance_paid(uuid) from public, anon;
grant execute on function public.mark_remittance_paid(uuid) to authenticated, service_role;
comment on function public.mark_remittance_paid(uuid) is
  'Pay (or record recovery of) a subcontractor remittance. With the dual-factor override on: MFA (aal2) and a request from a different Tier 2 user (request_remittance_payment) on every row it settles. An adjusted shift settles its net across all unpaid rows at once; superseded and held rows are refused; the funder-payment gate applies to money going out.';

-- ── 2. bank / super profile changes ─────────────────────────────────────────────────────────────
alter table public.profile_change_requests
  add column if not exists first_approved_by uuid,
  add column if not exists first_approved_by_name text,
  add column if not exists first_approved_at timestamptz;

create or replace function public.tg_profile_change_requests_review_guard()
returns trigger language plpgsql set search_path to 'public', 'pg_catalog' as $$
begin
  if tg_op = 'INSERT' then
    if new.status is distinct from 'pending' then
      raise exception 'A change request starts as pending; it is reviewed through review_profile_change.' using errcode = '42501';
    end if;
    new.reviewed_by := null; new.reviewed_at := null; new.review_notes := null;
    new.effective_at := null; new.applied_at := null; new.cancelled_at := null; new.cancelled_by := null;
    new.first_approved_by := null; new.first_approved_by_name := null; new.first_approved_at := null;
    return new;
  end if;
  -- Direct client writes (PostgREST runs as anon/authenticated). The review RPCs run as the function
  -- owner and are the only writers of the review fields.
  if current_user in ('anon', 'authenticated') and (
       new.status is distinct from old.status or new.reviewed_by is distinct from old.reviewed_by
    or new.reviewed_at is distinct from old.reviewed_at or new.effective_at is distinct from old.effective_at
    or new.applied_at is distinct from old.applied_at or new.cancelled_at is distinct from old.cancelled_at
    or new.cancelled_by is distinct from old.cancelled_by or new.first_approved_by is distinct from old.first_approved_by
    or new.first_approved_by_name is distinct from old.first_approved_by_name
    or new.first_approved_at is distinct from old.first_approved_at
    or new.requested_changes is distinct from old.requested_changes or new.field_section is distinct from old.field_section
    or new.employee_id is distinct from old.employee_id or new.tenant_id is distinct from old.tenant_id
    or new.requested_by is distinct from old.requested_by) then
    raise exception 'Change requests are reviewed through review_profile_change, not edited directly.' using errcode = '42501';
  end if;
  return new;
end; $$;
drop trigger if exists trg_profile_change_requests_review_guard on public.profile_change_requests;
create trigger trg_profile_change_requests_review_guard before insert or update on public.profile_change_requests
  for each row execute function public.tg_profile_change_requests_review_guard();

create or replace function public.review_profile_change(p_id uuid, p_approve boolean, p_note text default null)
returns jsonb language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); r public.profile_change_requests; v_eff timestamptz; v_name text;
begin
  select * into r from public.profile_change_requests where id = p_id for update;
  if not found then raise exception 'change request not found'; end if;

  -- H3: reviewer must be tenant staff in the request's tenant, and not the requester.
  if not (public.is_tenant_staff(v_uid) and r.tenant_id = public.get_user_tenant_id(v_uid)) then
    raise exception 'only tenant staff may review change requests';
  end if;
  if v_uid = r.requested_by then raise exception 'you cannot review your own change request'; end if;
  if r.status <> 'pending' then raise exception 'this request has already been reviewed (%).', r.status; end if;
  if r.field_section not in ('bank', 'super', 'emergency_contact') then
    raise exception 'unsupported change section: %', r.field_section;
  end if;

  if not p_approve then
    update public.profile_change_requests
       set status = 'rejected', reviewed_by = v_uid, reviewed_at = now(), review_notes = p_note
     where id = p_id;
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    values (r.tenant_id, v_uid, 'profile_change_rejected', 'profile_change_requests', r.id,
            jsonb_build_object('section', r.field_section, 'first_approved_by', r.first_approved_by));
    perform public._pcr_notify(r.tenant_id, r.requested_by, 'Change request declined',
      format('Your %s change was declined.%s', replace(r.field_section, '_', ' '),
             case when p_note is not null then ' Note: ' || p_note else '' end), 'warning');
    return jsonb_build_object('status', 'rejected');
  end if;

  -- Approve. Contact details apply now; bank/super queue for a 24h cooling-off.
  if r.field_section = 'emergency_contact' then
    perform public._pcr_apply(r);
    update public.profile_change_requests
       set status = 'applied', reviewed_by = v_uid, reviewed_at = now(), review_notes = p_note,
           effective_at = now(), applied_at = now()
     where id = p_id;
    perform public._pcr_notify(r.tenant_id, r.requested_by, 'Change request applied',
      'Your emergency contact change has been applied.', 'success');
    return jsonb_build_object('status', 'applied');
  end if;

  -- Tier 2 rule (20261002050000): bank and super need MFA and two distinct approvers while the
  -- dual-factor override is on. The first approval is recorded; the cooling-off starts at the second.
  if public._dual_factor_on() then
    if not public._is_aal2() then raise exception 'mfa_required' using errcode = '42501'; end if;
    if r.first_approved_by is null then
      select coalesce(nullif(btrim(p.full_name), ''), 'a Tier 2 approver') into v_name from public.profiles p where p.id = v_uid;
      update public.profile_change_requests
         set first_approved_by = v_uid, first_approved_by_name = coalesce(v_name, 'a Tier 2 approver'), first_approved_at = now(),
             review_notes = p_note
       where id = p_id;
      insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
      values (r.tenant_id, v_uid, 'profile_change_first_approval', 'profile_change_requests', r.id,
              jsonb_build_object('section', r.field_section));
      return jsonb_build_object('status', 'pending_second_approval', 'first_approved_by', v_uid);
    end if;
    if r.first_approved_by = v_uid then raise exception 'second_approver_required' using errcode = '42501'; end if;
  end if;

  v_eff := now() + interval '24 hours';
  update public.profile_change_requests
     set status = 'approved', reviewed_by = v_uid, reviewed_at = now(),
         review_notes = coalesce(nullif(btrim(coalesce(p_note, '')), ''), review_notes), effective_at = v_eff
   where id = p_id;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (r.tenant_id, v_uid, 'profile_change_approved', 'profile_change_requests', r.id,
          jsonb_build_object('section', r.field_section, 'first_approved_by', r.first_approved_by, 'effective_at', v_eff,
                             'dual_factor', public._dual_factor_on()));
  perform public._pcr_notify(r.tenant_id, r.requested_by, 'Change request approved',
    format('Your %s change was approved and will take effect after a 24-hour safety window (about %s). You can cancel it before then.',
           replace(r.field_section, '_', ' '), to_char(v_eff, 'FMDay DD Mon HH24:MI')), 'info');
  return jsonb_build_object('status', 'approved', 'effective_at', v_eff);
end; $$;
revoke all on function public.review_profile_change(uuid, boolean, text) from public, anon;
grant execute on function public.review_profile_change(uuid, boolean, text) to authenticated;

-- Tier 2, round 4: own-tenant remittance payment; MFA always for remittance payment and audit exports.
--
-- Owner decisions on PR #45 ("1 yes 2 yes"):
--
--   1. Requesting, approving (paying) and withdrawing a subcontractor remittance payment is limited to
--      Tier 2 users (manager / company_admin / platform_admin) of the remittance's OWN tenant, like the
--      other Tier 2 actions (review_profile_change, H3). 20261002050000 let a platform_admin of any
--      tenant through _require_remittance_tier2() and mark_remittance_paid(); such a user keeps
--      read-only access per the RBAC matrix and is now refused. The tenant comparison is IS DISTINCT
--      FROM, so a caller with no tenant can't pass on a NULL comparison either.
--   2. Paying a remittance and every audit export (request and run) need an MFA-verified session
--      (aal2) in BOTH modes, the same rule 20261002050200 set for bank and super approvals. The
--      dual-factor override (public._dual_factor_on()) now only decides whether a second, distinct
--      approver is required:
--        * remittances: override on  -> request (aal2) + a different Tier 2 user pays (aal2);
--                       override off -> one Tier 2 user pays at aal2 (request_remittance_payment
--                                       still answers 'dual_factor_off').
--        * audit exports: override on  -> request (aal2), a different PRTCAS operator approves (aal2),
--                                         the requester exports (aal2);
--                         override off -> request at aal2 is approved on creation, export at aal2.
--
-- Bodies are the earlier ones with only those checks changed. Same signatures and grants.

-- ── 1. remittances ──────────────────────────────────────────────────────────────────────────────
create or replace function public._require_remittance_tier2(_remittance_id uuid)
returns public.provider_remittances
language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); r public.provider_remittances;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if not (public.has_role(v_uid, 'manager'::app_role) or public.has_role(v_uid, 'company_admin'::app_role)
          or public.has_role(v_uid, 'platform_admin'::app_role)) then
    raise exception 'forbidden';
  end if;
  select * into r from public.provider_remittances where id = _remittance_id;
  if r.id is null then raise exception 'not found'; end if;
  -- Own tenant only, platform_admin included (20261002050300).
  if r.tenant_id is distinct from public.get_user_tenant_id(v_uid) then raise exception 'forbidden'; end if;
  return r;
end; $$;
revoke all on function public._require_remittance_tier2(uuid) from public, anon, authenticated;

-- mark_remittance_paid: 20261002050000's body with the own-tenant rule and MFA in both modes.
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
  -- Own tenant only, platform_admin included: a PRTCAS operator from another tenant keeps read-only
  -- access (RBAC matrix) and can't request or pay (20261002050300). IS DISTINCT FROM so a caller with
  -- no tenant is refused rather than slipping through a NULL comparison.
  IF r.tenant_id IS DISTINCT FROM public.get_user_tenant_id(v_uid) THEN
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

  -- Tier 2 rule: paying ALWAYS needs MFA (aal2), whatever the dual-factor override says (owner
  -- decision on PR #45, 20261002050300). With the override on it also needs a request from a
  -- DIFFERENT Tier 2 user on every row this payment settles (20261002050000).
  IF NOT public._is_aal2() THEN RAISE EXCEPTION 'mfa_required' USING ERRCODE = '42501'; END IF;
  IF v_dual THEN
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
  'Pay (or record recovery of) a subcontractor remittance. Tier 2 of the remittance''s own tenant only (a platform_admin of another tenant is refused). Always needs MFA (aal2); with the dual-factor override on, also a request from a different Tier 2 user (request_remittance_payment) on every row it settles. An adjusted shift settles its net across all unpaid rows at once; superseded and held rows are refused; the funder-payment gate applies to money going out.';

-- ── 2. audit exports ────────────────────────────────────────────────────────────────────────────
create or replace function public.prtcas_request_audit_export(_tenant uuid, _kind text, _from date, _to date, _reason text)
returns uuid
language plpgsql volatile security definer set search_path = public, pg_catalog
as $$
declare v_uid uuid := public._require_prtcas(); v_id uuid; v_dual boolean := public._dual_factor_on(); v_tname text; v_op uuid;
begin
  if _kind is null or _kind not in ('evidence_pack', 'shift_sample', 'screening_audit', 'audit_log') then
    raise exception 'invalid_export_kind';
  end if;
  select t.name into v_tname from public.tenants t where t.id = _tenant;
  if v_tname is null then raise exception 'not_found'; end if;
  if _kind = 'screening_audit' then
    _from := null; _to := null;                    -- a point-in-time register, not a period
  elsif _from is null or _to is null or _to < _from then
    raise exception 'invalid_period';
  end if;
  if coalesce(length(btrim(_reason)), 0) < 3 then raise exception 'reason_required'; end if;
  -- MFA (aal2) in BOTH modes (owner decision on PR #45, 20261002050300); the override only decides
  -- whether a second operator must approve.
  if not public._is_aal2() then raise exception 'mfa_required' using errcode = '42501'; end if;

  insert into public.audit_export_requests (tenant_id, kind, period_from, period_to, reason, requested_by,
                                            status, auto_approved, decided_at, decision_note, expires_at)
  values (_tenant, _kind, _from, _to, btrim(_reason), v_uid,
          case when v_dual then 'pending' else 'approved' end, not v_dual,
          case when v_dual then null else now() end,
          case when v_dual then null else 'Dual-factor override is off — no second approver required (MFA verified)' end,
          case when v_dual then null else now() + interval '24 hours' end)
  returning id into v_id;

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (_tenant, v_uid, 'audit_export_requested', 'audit_export_requests', v_id,
          jsonb_build_object('kind', _kind, 'from', _from, 'to', _to, 'auto_approved', not v_dual));

  if v_dual then
    for v_op in select * from public._prtcas_operator_ids(v_uid) loop
      insert into public.notifications (tenant_id, user_id, title, message, type, link)
      select public.get_user_tenant_id(v_op), v_op, 'Audit export awaiting second approval',
             replace(_kind, '_', ' ') || ' for ' || v_tname || ' — requested by '
               || coalesce((select p.full_name from public.profiles p where p.id = v_uid), 'a PRTCAS operator'),
             'approval', '/admin/audit-reports'
       where public.get_user_tenant_id(v_op) is not null;
    end loop;
  end if;
  return v_id;
end $$;
revoke all on function public.prtcas_request_audit_export(uuid, text, date, date, text) from public, anon;
grant execute on function public.prtcas_request_audit_export(uuid, text, date, date, text) to authenticated;
comment on function public.prtcas_request_audit_export(uuid, text, date, date, text) is
  'Request an audit export (PRTCAS operators). Always needs MFA (aal2). With the dual-factor override on a different operator must approve it (prtcas_decide_audit_export); with it off the request is approved on creation.';

create or replace function public._consume_audit_export(_kind text, _tenant uuid, _from date, _to date, _rows integer)
returns uuid
language plpgsql volatile security definer set search_path = public, pg_catalog
as $$
declare v_uid uuid := auth.uid(); r public.audit_export_requests;
begin
  if not public._is_aal2() then raise exception 'mfa_required' using errcode = '42501'; end if;   -- both modes (20261002050300)
  select * into r from public.audit_export_requests x
   where x.requested_by = v_uid and x.tenant_id = _tenant and x.kind = _kind and x.status = 'approved'
     and x.expires_at > now()
     and x.period_from is not distinct from _from and x.period_to is not distinct from _to
   order by x.decided_at desc limit 1
   for update;
  if r.id is null then raise exception 'export_needs_approval' using errcode = '42501'; end if;
  update public.audit_export_requests set export_count = export_count + 1, last_export_at = now() where id = r.id;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (_tenant, v_uid, 'audit_export', 'audit_export_requests', r.id,
          jsonb_build_object('kind', _kind, 'from', _from, 'to', _to, 'rows', greatest(coalesce(_rows, 0), 0),
                             'approved_by', r.decided_by, 'auto_approved', r.auto_approved));
  return r.id;
end $$;
revoke all on function public._consume_audit_export(text, uuid, date, date, integer) from public, anon, authenticated;

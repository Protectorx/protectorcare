-- Release review fixes (2026-09-28): problems found by the adversarial review of release/2026-09-27,
-- before anything reaches prod. Each part names the decision it hardens. Regression:
-- supabase/tests/release_review_regression.sql.
--
--  1. (B) Subcontractor remittances: a reversal next to UNPAID rows could be paid out twice. When a line
--     was corrected before anyone paid the original, Billing Ops listed the original (+200), the
--     reversal (-200) and the re-post (+100) as three separate payable rows: "Mark paid" on the original
--     and the re-post sent 300 for a shift worth 100. Now:
--       * when reconciliation reverses a shift that has had NOTHING paid or recovered yet, every earlier
--         unpaid row of that shift (and the new reversal) becomes 'superseded': not payable, nothing to
--         recover. Only the fresh re-post is payable. The ledger is still append-only (amounts untouched)
--         and the net per shift is still the sum of all its rows;
--       * once something HAS been paid, mark_remittance_paid settles the shift's NET of all its unpaid
--         rows in one step (a positive net is a payout and keeps the funder-payment gate; a negative net
--         is a recovery and does not), so a single click can never pay a superseded amount;
--       * a superseded row can't be marked paid; a held row still blocks.
--  2. (A) Weekly invoice shift lines could be edited or deleted straight through the API on a draft,
--     bypassing correct_weekly_invoice_line / remove_weekly_invoice_line. That left no revision history
--     on a disputed invoice, and a deleted line released its shift WITHOUT 'removed_by_staff', so the
--     hourly sweeper silently billed the removed shift again. App writes to a weekly invoice's shift
--     lines now have to use those functions (the web app already does; it never edits lines directly).
--  3. (A) A shift staff removed from an invoice stayed excluded from automatic billing for ever, even
--     after staff deliberately billed it again and that invoice was later deleted. Now a removal only
--     counts while no later link exists for the shift (a later deliberate bill ends it).
--  4. (A) Re-issue numbering: if <base>-NN is already taken by another live invoice of the tenant, the
--     re-issue now stops with a clear message instead of a raw unique-index error.
--  5. (G) Grace notices: the in-app notification was inserted BEFORE the idempotency row, so an
--     overlapping run could notify an admin twice. The notice row is now written first and the
--     notification only when it is new; runs are serialised; an SMS the edge function claimed three
--     times without recording an outcome is marked 'failed' instead of staying 'pending' for ever.
--  6. (C) A web-signed-in worker creating their own shift could still set its service type, care plan,
--     day type or allowances (price and funding inputs). Refused like the other office-owned fields.
--     And the INSERT rule refused every worker-created shift, because unit_price defaults to 0: a 0
--     price now counts as "no price".
--  7. CI gate helper _tables_missing_auditor_block() only recognised the auditor_no_* policies, while
--     _attach_auditor_write_block() (20260928160000) protects tables with the trg_auditor_read_only
--     trigger. The helper now accepts either, so the gate reports only tables with neither.

-- ─────────────────────────────── 0. patch helper (this session only) ───────────────────────────────
create or replace function pg_temp._rr_patch(_sig text, _old text, _new text)
returns void language plpgsql as $$
declare d text; pat text; n int;
begin
  d := pg_get_functiondef(_sig::regprocedure);
  if position(btrim(_new) in d) > 0 then
    raise notice 'release review fixes: % already patched', _sig;
    return;
  end if;
  pat := regexp_replace(btrim(_old), '([.^$*+?()\[\]{}|\\])', '\\\1', 'g');
  pat := regexp_replace(pat, '\s+', '\\s+', 'g');
  select count(*) into n from regexp_matches(d, pat, 'g');
  if n <> 1 then
    raise exception 'release review fixes: patch of % expected exactly 1 match, found %', _sig, n;
  end if;
  execute regexp_replace(d, pat, replace(btrim(_new), '\', '\\'));
end $$;

-- ─────────────────────────────── 1. remittances: supersede, then settle the net ───────────────────────────────
select pg_temp._rr_patch('public._reconcile_shift_charges(uuid, text, uuid)',
$o$    if v_target > 0 then
      v_fee := round(v_target * coalesce(v_rem_last.platform_fee_pct, 0) / 100.0, 2);$o$,
$n$    -- Nothing paid or recovered on this shift yet: the earlier rows (and this reversal) are superseded,
    -- so only the re-post below is payable. Once money has moved, rows stay payable and
    -- mark_remittance_paid settles the shift's net.
    if not exists (select 1 from public.provider_remittances pr
                    where pr.shift_id = _shift_id and pr.status = 'paid') then
      update public.provider_remittances pr
         set status = 'superseded', updated_at = now()
       where pr.shift_id = _shift_id and pr.status in ('pending', 'approved', 'held');
    end if;
    if v_target > 0 then
      v_fee := round(v_target * coalesce(v_rem_last.platform_fee_pct, 0) / 100.0, 2);$n$);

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
       SET status = 'paid', paid_at = now(), updated_at = now()
     WHERE id = ANY (v_ids);
    INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    VALUES (r.tenant_id, v_uid,
            CASE WHEN v_net > 0 THEN 'remittance_shift_paid' WHEN v_net < 0 THEN 'remittance_shift_recovered' ELSE 'remittance_shift_netted' END,
            'provider_remittances', r.id,
            jsonb_build_object('shift_id', r.shift_id, 'net_amount', v_net, 'rows', v_ids));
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
     SET status = 'paid', paid_at = now(), updated_at = now()
   WHERE id = _remittance_id;
  RETURN 'paid';
END $function$;
revoke all on function public.mark_remittance_paid(uuid) from public, anon;
grant execute on function public.mark_remittance_paid(uuid) to authenticated, service_role;
comment on function public.mark_remittance_paid(uuid) is
  'Pay (or record recovery of) a subcontractor remittance. An adjusted shift settles its net across all unpaid rows at once; superseded and held rows are refused; the funder-payment gate applies to money going out.';

-- ─────────────────────────────── 2. weekly shift lines change through the correction functions only ─────────
create or replace function public.tg_invoice_lines_shift_guard()
returns trigger
language plpgsql
set search_path = public, pg_catalog
as $$
declare v_status text; v_source text;
begin
  if current_user not in ('authenticated', 'anon') then
    return coalesce(new, old);
  end if;
  if tg_op = 'INSERT' then
    if new.shift_id is not null then
      raise exception 'Shift lines are added by billing, not by hand' using errcode = '42501';
    end if;
    return new;
  end if;
  if old.shift_id is null and (tg_op = 'DELETE' or new.shift_id is null) then
    return coalesce(new, old);
  end if;
  select i.status::text, i.source_type into v_status, v_source from public.invoices i where i.id = old.invoice_id;
  if tg_op = 'UPDATE' then
    if new.shift_id is distinct from old.shift_id or new.invoice_id is distinct from old.invoice_id then
      raise exception 'A line''s shift can''t be changed' using errcode = '42501';
    end if;
    if new.quantity is distinct from old.quantity or new.unit_price is distinct from old.unit_price
       or new.service_date is distinct from old.service_date
       or new.support_item_number is distinct from old.support_item_number
       or new.unit is distinct from old.unit then
      if v_status is distinct from 'draft' then
        raise exception 'This invoice has been issued; its billed lines can''t be changed' using errcode = 'P0001';
      end if;
      if v_source = 'participant_week' then
        raise exception 'Correct a weekly invoice''s shift line with Correct line (it records who, when and why)' using errcode = '42501';
      end if;
    end if;
    return new;
  end if;
  -- DELETE of a shift line
  if v_status is distinct from 'draft' then
    raise exception 'This invoice has been issued; its billed lines can''t be removed' using errcode = 'P0001';
  end if;
  if v_source = 'participant_week' then
    raise exception 'Remove a weekly invoice''s shift line with Remove line (it records why, and billing won''t add the shift back)' using errcode = '42501';
  end if;
  return old;
end $$;

-- ─────────────────────────────── 3. only the latest link decides "removed by staff" ───────────────────────────────
select pg_temp._rr_patch('public.bill_completed_shift(uuid, uuid)',
$o$if _actor is null and exists (select 1 from public.invoice_shift_links l
                                 where l.shift_id = _shift_id and l.released_reason = 'removed_by_staff') then$o$,
$n$if _actor is null
     and coalesce((select max(l.created_at) from public.invoice_shift_links l
                     where l.shift_id = _shift_id and l.released_reason = 'removed_by_staff'), '-infinity')
       > coalesce((select max(l.created_at) from public.invoice_shift_links l
                     where l.shift_id = _shift_id and l.released_reason is distinct from 'removed_by_staff'), '-infinity') then$n$);

select pg_temp._rr_patch('public.bill_unbilled_completed_shifts(integer)',
$o$and not exists (select 1 from public.invoice_shift_links l
                       where l.shift_id = cs.id and (l.released_at is null or l.released_reason = 'removed_by_staff'))$o$,
$n$and not exists (select 1 from public.invoice_shift_links l
                       where l.shift_id = cs.id and l.released_at is null)
      and coalesce((select max(l.created_at) from public.invoice_shift_links l
                      where l.shift_id = cs.id and l.released_reason = 'removed_by_staff'), '-infinity')
          <= coalesce((select max(l.created_at) from public.invoice_shift_links l
                      where l.shift_id = cs.id and l.released_reason is distinct from 'removed_by_staff'), '-infinity')$n$);

-- ─────────────────────────────── 4. re-issue number already taken ───────────────────────────────
select pg_temp._rr_patch('public.reissue_weekly_invoice(uuid, text)',
$o$v_number := coalesce(inv.base_invoice_number, inv.invoice_number) || '-' || lpad(v_rev::text, 2, '0');$o$,
$n$v_number := coalesce(inv.base_invoice_number, inv.invoice_number) || '-' || lpad(v_rev::text, 2, '0');
  if exists (select 1 from public.invoices o
              where o.tenant_id = inv.tenant_id and o.invoice_number = v_number
                and o.deleted_at is null and o.id <> inv.id) then
    raise exception 'Can''t re-issue as %: another invoice already has that number. Rename or delete that invoice first.', v_number
      using errcode = '23505';
  end if;$n$);

-- ─────────────────────────────── 5. grace notices: idempotent in-app, serialised, no stuck SMS ───────────────
create or replace function public.run_billing_grace_notices()
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare
  c_domain constant text := 'notify.prtcas.com.au';
  r record; a record;
  v_elapsed interval; v_stage text; v_lock_at timestamptz; v_title text; v_msg text; v_sms text; v_first boolean;
  v_email text; v_phone text; v_msg_id text; v_date text; v_admins int;
  v_subs int := 0; v_in_app int := 0; v_email_q int := 0; v_sms_pending int := 0; v_no_contact int := 0;
  v_pending_total int; v_nid uuid;
begin
  -- One run at a time: two overlapping runs (cron + a manual call) must not both announce the same stage.
  perform pg_advisory_xact_lock(hashtextextended('run_billing_grace_notices', 0));

  -- SMS rows the edge function claimed three times without recording an outcome (it crashed or timed
  -- out) are never claimed again; say so instead of leaving them 'pending' for ever.
  update public.billing_grace_notices
     set status = 'failed', detail = coalesce(detail, 'not sent after 3 attempts (no outcome recorded by billing-grace-sms)'), updated_at = now()
   where channel = 'sms' and status = 'pending' and attempts >= 3 and updated_at < now() - interval '1 hour';

  for r in
    select s.id as sub_id, s.tenant_id, s.past_due_since, s.first_paid_at, t.name as tenant_name, public.tenant_tz(s.tenant_id) as tz
      from public.subscriptions s
      join public.tenants t on t.id = s.tenant_id
     where s.is_platform_billing and s.stripe_subscription_id is not null
       and s.status in ('past_due', 'unpaid') and s.past_due_since is not null
       and coalesce(t.is_platform, false) = false
       and s.past_due_since > now() - (public.billing_grace_period() + interval '2 days')
  loop
    v_elapsed := now() - r.past_due_since;
    v_stage := case
      when v_elapsed >= public.billing_grace_period() then 'locked'
      when v_elapsed >= public.billing_grace_period() - interval '1 day' then 'final'
      when v_elapsed >= interval '7 days' then 'reminder'
      else 'start' end;
    if exists (select 1 from public.billing_grace_notices n
                where n.subscription_id = r.sub_id and n.past_due_since = r.past_due_since and n.stage = v_stage) then
      continue;
    end if;
    -- A payment that has come in since (another subscription row counts as paid) needs no notice.
    if v_stage = 'locked' and exists (select 1 from public.subscriptions s2 where s2.tenant_id = r.tenant_id and public.billing_row_is_paid(s2)) then
      continue;
    end if;
    v_subs := v_subs + 1;
    v_first := r.first_paid_at is null;
    v_lock_at := r.past_due_since + public.billing_grace_period();
    v_date := to_char(v_lock_at at time zone r.tz, 'FMDD Mon YYYY');
    v_title := case v_stage
      when 'start'    then case when v_first then 'Your first subscription payment didn''t go through' else 'Your subscription payment didn''t go through' end
      when 'reminder' then 'Payment still outstanding: 3 days left'
      when 'final'    then 'Last day: your account locks tomorrow'
      else 'Your account is locked until payment is made' end;
    v_msg := case v_stage
      when 'start' then format('%s. Everything keeps working until %s while we retry the card. Update your payment details in Settings > Subscription to avoid interruption.',
                               case when v_first then 'The first charge after your free trial failed' else 'The latest charge for your subscription failed' end, v_date)
      when 'reminder' then format('We still haven''t been able to take payment. Your account locks on %s unless the payment goes through. Update your payment details in Settings > Subscription.', v_date)
      when 'final' then format('Your account locks on %s because the subscription payment hasn''t gone through. Pay now in Settings > Subscription to keep access.', v_date)
      else 'The 10-day grace period has ended without a successful payment, so the account is locked. Nothing has been deleted: pay the open invoice in Settings > Subscription to unlock it immediately.' end;
    v_sms := format('%s: %s', coalesce(r.tenant_name, 'ProtectorCare'),
      case v_stage
        when 'start' then format('your subscription payment failed. Access continues until %s. Update payment details in Settings > Subscription.', v_date)
        when 'reminder' then format('payment still outstanding. Your account locks on %s. Update payment details in Settings > Subscription.', v_date)
        when 'final' then format('your account locks on %s. Pay now in Settings > Subscription to keep access.', v_date)
        else 'your account is locked until the subscription is paid (Settings > Subscription). Nothing has been deleted.' end);

    v_admins := 0;
    for a in
      select distinct ur.user_id, u.email as auth_email, u.phone as auth_phone
        from public.user_roles ur
        join public.profiles p on p.id = ur.user_id
        left join auth.users u on u.id = ur.user_id
       where p.tenant_id = r.tenant_id and ur.role = 'company_admin'::app_role
    loop
      v_admins := v_admins + 1;
      -- in-app: the notice row is the idempotency record, so it is written FIRST and the notification only
      -- when that row is new (a re-run, or an overlapping run, never notifies twice).
      v_nid := null;
      insert into public.billing_grace_notices (tenant_id, subscription_id, past_due_since, stage, channel, recipient_user_id, message, status)
      values (r.tenant_id, r.sub_id, r.past_due_since, v_stage, 'in_app', a.user_id, v_msg, 'sent')
      on conflict do nothing
      returning id into v_nid;
      if v_nid is null then
        continue;   -- this admin already has this stage (every channel is written in the same pass)
      end if;
      insert into public.notifications (tenant_id, user_id, title, message, type, link)
      values (r.tenant_id, a.user_id, v_title, v_msg, case when v_stage in ('final', 'locked') then 'error' else 'warning' end,
              '/settings/subscription');
      v_in_app := v_in_app + 1;

      -- email (queued; delivered by process-email-queue once SES is configured)
      v_email := coalesce(nullif(btrim(a.auth_email), ''),
                          (select nullif(btrim(e.email), '') from public.employees e
                            where e.user_id = a.user_id and e.tenant_id = r.tenant_id and nullif(btrim(e.email), '') is not null limit 1));
      if v_email is not null and v_email ~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' then
        v_msg_id := format('billing-grace-%s-%s-%s-%s', r.sub_id, extract(epoch from r.past_due_since)::bigint, v_stage, a.user_id);
        begin
          perform public.enqueue_email('transactional_emails', jsonb_build_object(
            'message_id', v_msg_id,
            'to', v_email,
            'from', 'ProtectorCare <noreply@' || c_domain || '>',
            'sender_domain', c_domain,
            'subject', v_title,
            'html', '<p>' || public._html_escape(v_msg) || '</p>',
            'text', v_msg,
            'purpose', 'transactional',
            'label', 'billing_grace_' || v_stage,
            'tenant_id', r.tenant_id,
            'queued_at', now()));
          insert into public.billing_grace_notices (tenant_id, subscription_id, past_due_since, stage, channel, recipient_user_id, recipient, message, status, message_id)
          values (r.tenant_id, r.sub_id, r.past_due_since, v_stage, 'email', a.user_id, v_email, v_msg, 'queued', v_msg_id)
          on conflict do nothing;
          v_email_q := v_email_q + 1;
        exception when others then
          insert into public.billing_grace_notices (tenant_id, subscription_id, past_due_since, stage, channel, recipient_user_id, recipient, message, status, detail)
          values (r.tenant_id, r.sub_id, r.past_due_since, v_stage, 'email', a.user_id, v_email, v_msg, 'failed', left(sqlerrm, 500))
          on conflict do nothing;
        end;
      else
        insert into public.billing_grace_notices (tenant_id, subscription_id, past_due_since, stage, channel, recipient_user_id, message, status, detail)
        values (r.tenant_id, r.sub_id, r.past_due_since, v_stage, 'email', a.user_id, v_msg, 'no_contact', 'no email address for this admin')
        on conflict do nothing;
        v_no_contact := v_no_contact + 1;
      end if;

      -- sms (sent by the billing-grace-sms edge function through send-sms)
      v_phone := coalesce(nullif(btrim(a.auth_phone), ''),
                          (select nullif(btrim(e.phone), '') from public.employees e
                            where e.user_id = a.user_id and e.tenant_id = r.tenant_id and nullif(btrim(e.phone), '') is not null limit 1));
      if v_phone is not null then
        insert into public.billing_grace_notices (tenant_id, subscription_id, past_due_since, stage, channel, recipient_user_id, recipient, message, status)
        values (r.tenant_id, r.sub_id, r.past_due_since, v_stage, 'sms', a.user_id, v_phone, v_sms, 'pending')
        on conflict do nothing;
        v_sms_pending := v_sms_pending + 1;
      else
        insert into public.billing_grace_notices (tenant_id, subscription_id, past_due_since, stage, channel, recipient_user_id, message, status, detail)
        values (r.tenant_id, r.sub_id, r.past_due_since, v_stage, 'sms', a.user_id, v_sms, 'no_contact', 'no mobile number for this admin (login phone or employee record)')
        on conflict do nothing;
        v_no_contact := v_no_contact + 1;
      end if;
    end loop;

    if v_admins = 0 then
      -- Nobody to tell: record it (so it is visible and not retried every hour) and tell the platform.
      insert into public.billing_grace_notices (tenant_id, subscription_id, past_due_since, stage, channel, message, status, detail)
      values (r.tenant_id, r.sub_id, r.past_due_since, v_stage, 'in_app', v_msg, 'no_contact', 'tenant has no company admin')
      on conflict do nothing;
      v_no_contact := v_no_contact + 1;
      raise warning '[run_billing_grace_notices] tenant % has no company admin to notify (stage %)', r.tenant_id, v_stage;
    end if;
  end loop;

  -- Hand pending SMS to the edge function (Twilio lives there). If pg_net or the vault secrets are
  -- missing the rows simply stay 'pending' and are visible as such.
  select count(*) into v_pending_total from public.billing_grace_notices where channel = 'sms' and status = 'pending' and attempts < 3;
  if v_pending_total > 0 and exists (select 1 from pg_namespace where nspname = 'net') then
    begin
      perform net.http_post(
        url := coalesce((select decrypted_secret from vault.decrypted_secrets where name = 'supabase_url' limit 1),
                        'https://vdvjthiuabourrnhmgjr.supabase.co') || '/functions/v1/billing-grace-sms',
        headers := jsonb_build_object('Content-Type', 'application/json',
          'Authorization', 'Bearer ' || coalesce((select decrypted_secret from vault.decrypted_secrets where name = 'service_role_key' limit 1), '')),
        body := jsonb_build_object('source', 'cron', 'pending', v_pending_total),
        timeout_milliseconds := 60000);
    exception when others then
      raise warning '[run_billing_grace_notices] could not call billing-grace-sms: %', sqlerrm;
    end;
  end if;

  return jsonb_build_object('subscriptions', v_subs, 'in_app', v_in_app, 'emails_queued', v_email_q,
                            'sms_pending', v_sms_pending, 'no_contact', v_no_contact, 'sms_pending_total', v_pending_total,
                            'run_at', now());
end $$;
revoke all on function public.run_billing_grace_notices() from public, anon, authenticated;
grant execute on function public.run_billing_grace_notices() to service_role;

-- ─────────────────────────────── 6. worker-created shifts carry no price or funding inputs ───────────────────
select pg_temp._rr_patch('public.tg_client_shift_worker_pay_guard()',
$o$or new.authorization_status is distinct from 'pending' and new.authorization_status is not null then$o$,
$n$or new.authorization_status is distinct from 'pending' and new.authorization_status is not null
       or new.service_type is not null or new.care_plan_id is not null
       or coalesce(new.day_type, 'weekday') <> 'weekday'
       or coalesce(new.allowances_json, '{}'::jsonb) not in ('{}'::jsonb, '[]'::jsonb) then$n$);

-- unit_price defaults to 0, so "unit_price is not null" refused EVERY shift a worker created. A price of
-- 0 is "no price"; any other value is still refused.
select pg_temp._rr_patch('public.tg_client_shift_worker_pay_guard()',
$o$if new.unit_price is not null or new.ndis_support_item_number is not null$o$,
$n$if coalesce(new.unit_price, 0) <> 0 or new.ndis_support_item_number is not null$n$);

-- ─────────────────────────────── 7. CI gate helper recognises the auditor write-block trigger ───────────────
create or replace function public._tables_missing_auditor_block()
returns table(tablename text)
language sql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $function$
  -- An RLS table is auditor-protected by EITHER the three RESTRICTIVE auditor_no_* policies OR the
  -- enabled statement-level trigger trg_auditor_read_only (tg_block_auditor_writes) that
  -- _attach_auditor_write_block() installs for INSERT, UPDATE and DELETE. Tables with neither are listed.
  select c.relname::text
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public'
    and c.relkind = 'r'
    and c.relrowsecurity = true
    and (
      select count(*)
      from pg_policies p
      where p.schemaname = 'public'
        and p.tablename = c.relname
        and p.permissive = 'RESTRICTIVE'
        and p.policyname in ('auditor_no_insert', 'auditor_no_update', 'auditor_no_delete')
    ) < 3
    and not exists (
      select 1
      from pg_trigger t
      where t.tgrelid = c.oid
        and t.tgname = 'trg_auditor_read_only'
        and t.tgenabled <> 'D'
        and t.tgfoid = 'public.tg_block_auditor_writes()'::regprocedure
        and (t.tgtype & 2) = 2      -- BEFORE
        and (t.tgtype & 4) = 4      -- INSERT
        and (t.tgtype & 8) = 8      -- DELETE
        and (t.tgtype & 16) = 16    -- UPDATE
    )
  order by 1;
$function$;
revoke all on function public._tables_missing_auditor_block() from public, anon, authenticated;
grant execute on function public._tables_missing_auditor_block() to service_role;

-- ─────────────────────────────── 8. indexes for the per-shift lookups ───────────────────────────────
-- Reconciliation, settlement and the "removed by staff" rule look up every row of a shift; the existing
-- shift_id indexes are partial (original rows / live links only) and can't serve those queries.
create index if not exists idx_provider_remittances_shift_all on public.provider_remittances (shift_id) where shift_id is not null;
create index if not exists idx_invoice_shift_links_shift_created on public.invoice_shift_links (shift_id, created_at);

drop function pg_temp._rr_patch(text, text, text);

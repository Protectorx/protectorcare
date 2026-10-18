-- billing-grace-sms is now the grace-sms route of the grouped `billing` edge function: production is at
-- Supabase's 100-edge-function cap, so stripe-portal, stripe-change-plan, billing-sync-seats,
-- billing-resync, billing-invoices and billing-grace-sms are served as /functions/v1/billing/<route>
-- (supabase/functions/billing, _shared/router.ts). public.run_billing_grace_notices() hands pending SMS
-- to that function through pg_net, so its URL moves from /functions/v1/billing-grace-sms to
-- /functions/v1/billing/grace-sms. The function below is the definition from
-- 20260929090600_release_review_fixes.sql (part 5) unchanged except for that URL and the matching
-- warning text. The `billing` function keeps verify_jwt = true (config.toml): the route still relies
-- on the gateway-verified service_role claims of the vault JWT (isServiceRoleAuth).
--
-- Deploy order: this is step C.3 of the cutover in docs/go-live/RUNBOOK.md ("Cutover — `billing` and
-- `accounting` edge-function groups"), which also covers freeing slots at the cap and the frontend
-- merge. In short: delete billing-resync to free a slot, deploy the `billing` edge function, apply
-- this migration, and only then delete billing-grace-sms; merge to main (Vercel auto-deploys the
-- frontend) only after `accounting` is deployed too. If the order slips, the pg_net call 404s
-- silently (http_post is asynchronous, so no warning is raised) and the SMS rows stay 'pending' for the
-- next hourly run; a 404 costs them no attempt, because attempts only count when the edge function
-- claims rows (billing_grace_pending_sms). Nothing is lost, but the texts go out late.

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
                        'https://vdvjthiuabourrnhmgjr.supabase.co') || '/functions/v1/billing/grace-sms',
        headers := jsonb_build_object('Content-Type', 'application/json',
          'Authorization', 'Bearer ' || coalesce((select decrypted_secret from vault.decrypted_secrets where name = 'service_role_key' limit 1), '')),
        body := jsonb_build_object('source', 'cron', 'pending', v_pending_total),
        timeout_milliseconds := 60000);
    exception when others then
      raise warning '[run_billing_grace_notices] could not call billing/grace-sms: %', sqlerrm;
    end;
  end if;

  return jsonb_build_object('subscriptions', v_subs, 'in_app', v_in_app, 'emails_queued', v_email_q,
                            'sms_pending', v_sms_pending, 'no_contact', v_no_contact, 'sms_pending_total', v_pending_total,
                            'run_at', now());
end $$;
revoke all on function public.run_billing_grace_notices() from public, anon, authenticated;
grant execute on function public.run_billing_grace_notices() to service_role;

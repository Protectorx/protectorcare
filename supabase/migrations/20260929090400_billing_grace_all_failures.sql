-- Subscription billing: a 10-day grace period for EVERY failed payment, including the first charge
-- after the 30-day trial, with in-app / SMS / email notices, then a lock until payment succeeds
-- (owner decision G, 2026-09-27).
--
-- Before (20260929070000): only a subscription that had collected money before (first_paid_at) got the
-- past_due grace. A failed FIRST charge locked the tenant at once.
--
-- After:
--   * billing_row_is_paid(): past_due (or unpaid) keeps the paid plan for billing_grace_period()
--     (10 days) from the first failure (subscriptions.past_due_since), first charge or renewal alike.
--   * expire_past_due() drops the plan once the grace has run out, for every failure.
--   * tenant_trial_status():
--       - 'paid' while the grace runs, with in_grace / grace_ends_at / grace_days_left and
--         first_payment_failed, so the app shows "payment didn't go through, everything keeps working
--         until <date>";
--       - 'expired' with payment_locked = true and lock_reason = 'payment_failed' once the grace is over
--         (or Stripe cancelled the subscription after a failed payment). This applies even to tenants with
--         no trial clock, which used to read as 'exempt' and were never walled;
--       - lock_reason = 'trial_ended' when a card-less trial ends without activation (unchanged rule:
--         expire_trials() at trial end);
--       - a payment (active) or activation lifts either lock at once.
--   * Notices to the tenant's company admins, idempotent per subscription, failure episode
--     (past_due_since), stage, channel and recipient (public.billing_grace_notices):
--       start    — when the grace starts (first failure)
--       reminder — from day 7
--       final    — from day 9 (the day before the lock)
--       locked   — when the grace has ended (sent only within 2 days of the lock, so old episodes are
--                  never announced late)
--     Only the latest due stage is sent: a missed run never fires a burst of stale notices.
--     Channels:
--       in_app — public.notifications row (link /settings/subscription): 'sent'
--       email  — public.enqueue_email('transactional_emails', ...) to the admin's login email: 'queued'.
--                Delivery depends on the email queue and SES. Until SES is configured it is NOT delivered;
--                the row says 'queued', never 'sent'.
--       sms    — 'pending' until the billing-grace-sms edge function sends it through send-sms (Twilio),
--                then 'sent' (Twilio accepted), 'suppressed' (opted out), or 'failed' with the reason.
--                An admin with no phone (auth phone or their employee record) gets 'no_contact'.
--     pg_cron 'billing-grace-notices' runs hourly at :35. It calls the edge function through pg_net only
--     when SMS rows are pending.
--   * Stripe must not cancel (or mark unpaid and stop) before the 10 days are up. Owner setup: Revenue
--     recovery retries spanning at least 10 days. A subscription Stripe CANCELS after a failed payment is
--     locked at once (there is nothing left to pay); the tenant re-activates through Checkout.

-- ─────────────────────────────── 1. the grace rule ───────────────────────────────
create or replace function public.billing_row_is_paid(s public.subscriptions) returns boolean
language sql stable set search_path = public as $$
  select s.is_platform_billing and s.stripe_subscription_id is not null
     and (s.status in ('active', 'trialing')
          or (s.status in ('past_due', 'unpaid')
              and coalesce(s.past_due_since, now()) > now() - public.billing_grace_period()));
$$;
comment on function public.billing_row_is_paid(public.subscriptions) is
  'Platform subscription keeps the paid plan: active/trialing, or past_due/unpaid within billing_grace_period() of the first failure (first charge or renewal).';

create or replace function public.expire_past_due()
returns integer
language plpgsql
volatile
set search_path to 'public'
as $function$
declare n integer;
begin
  with lapsed as (
    update public.tenants t
       set plan = 'free', updated_at = now()
     where t.plan <> 'free'
       and coalesce(t.is_platform, false) = false
       and exists (select 1 from public.subscriptions s
                    where s.tenant_id = t.id and s.is_platform_billing and s.status in ('past_due', 'unpaid')
                      and coalesce(s.past_due_since, now() - public.billing_grace_period()) <= now() - public.billing_grace_period())
       and not exists (select 1 from public.subscriptions s
                        where s.tenant_id = t.id and public.billing_row_is_paid(s))
     returning t.id)
  select count(*) into n from lapsed;
  return n;
end; $function$;

create or replace function public.tenant_trial_status(_tenant_id uuid)
returns jsonb language sql stable set search_path = public as $$
  with x as (
    select t.*, b.status as b_status, b.trial_ends_at as b_trial_ends_at, b.first_paid_at as b_first_paid_at,
           b.past_due_since as b_past_due_since, b.last_payment_failed_at as b_failed_at,
           exists (select 1 from public.subscriptions s where s.tenant_id = t.id and public.billing_row_is_paid(s)) as is_paid
      from public.tenants t
      -- the platform billing row that decides the tenant's billing state (latest Stripe subscription)
      left join lateral (
        select s.status, s.trial_ends_at, s.first_paid_at, s.past_due_since, s.last_payment_failed_at
          from public.subscriptions s
         where s.tenant_id = t.id and s.is_platform_billing and s.stripe_subscription_id is not null
         order by s.updated_at desc nulls last, s.created_at desc
         limit 1) b on true
     where t.id = _tenant_id
  ), y as (
    select x.*,
      (not x.is_paid and (x.b_status in ('past_due', 'unpaid')
                          or (x.b_status in ('canceled', 'incomplete_expired') and x.b_failed_at is not null))) as payment_locked,
      (x.is_paid and x.b_status in ('past_due', 'unpaid')) as in_grace
    from x
  )
  select jsonb_build_object(
    'state',
      case
        when y.is_paid then 'paid'
        when coalesce(y.is_platform, false) then 'exempt'
        when y.payment_locked then 'expired'
        when y.plan = 'enterprise' or y.trial_ends_at is null then 'exempt'
        when y.trial_ends_at < now() then 'expired'
        else 'trial'
      end,
    'lock_reason',
      case
        when y.is_paid or coalesce(y.is_platform, false) then null
        when y.payment_locked then 'payment_failed'
        when y.plan = 'enterprise' or y.trial_ends_at is null then null
        when y.trial_ends_at < now() then 'trial_ended'
      end,
    'payment_locked', coalesce(y.payment_locked, false) and not coalesce(y.is_platform, false),
    'in_grace', coalesce(y.in_grace, false),
    'trial_ends_at', coalesce(case when y.b_status = 'trialing' then y.b_trial_ends_at end, y.trial_ends_at),
    'trial_expired_at', y.trial_expired_at,
    'days_left', greatest(0, ceil(extract(epoch from (
                   coalesce(case when y.b_status = 'trialing' then y.b_trial_ends_at end, y.trial_ends_at) - now())) / 86400.0))::int,
    'plan', y.plan::text,
    'past_due_since', case when y.b_status in ('past_due', 'unpaid') then y.b_past_due_since end,
    'grace_ends_at', case when y.b_status in ('past_due', 'unpaid') then y.b_past_due_since + public.billing_grace_period() end,
    'grace_days_left', case when y.in_grace then
                         greatest(0, ceil(extract(epoch from (y.b_past_due_since + public.billing_grace_period() - now())) / 86400.0))::int end,
    'stripe_trialing', coalesce(y.b_status = 'trialing', false),
    'first_charge_at', case when y.b_status = 'trialing' then y.b_trial_ends_at end,
    'stripe_status', y.b_status,
    'first_paid_at', y.b_first_paid_at,
    -- The failing charge is the first one after the trial (nothing was ever collected).
    'first_payment_failed', coalesce(y.b_first_paid_at is null
                                     and (y.b_status in ('past_due', 'unpaid')
                                          or (y.b_status in ('canceled', 'incomplete_expired') and y.b_failed_at is not null)), false),
    -- How an admin activates: pay the open invoice of the existing subscription, or start checkout.
    'activation', case when y.b_status in ('past_due', 'unpaid', 'incomplete') then 'pay_invoice' else 'checkout' end)
  from y;
$$;
revoke all on function public.tenant_trial_status(uuid) from public, anon;
grant execute on function public.tenant_trial_status(uuid) to authenticated, service_role;

-- ─────────────────────────────── 2. notices ───────────────────────────────
create table if not exists public.billing_grace_notices (
  id                 uuid primary key default gen_random_uuid(),
  tenant_id          uuid not null references public.tenants(id) on delete cascade,
  subscription_id    uuid not null references public.subscriptions(id) on delete cascade,
  past_due_since     timestamptz not null,
  stage              text not null check (stage in ('start', 'reminder', 'final', 'locked')),
  channel            text not null check (channel in ('in_app', 'email', 'sms')),
  recipient_user_id  uuid,
  recipient          text,
  message            text,
  status             text not null check (status in ('sent', 'queued', 'pending', 'failed', 'suppressed', 'no_contact')),
  detail             text,
  message_id         text,
  attempts           integer not null default 0,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);
comment on table public.billing_grace_notices is
  'Failed-payment grace notices (start / day 7 / day before lock / locked) per company admin and channel. One row per subscription, failure episode, stage, channel and recipient. Written by run_billing_grace_notices and the billing-grace-sms edge function only.';
create unique index if not exists billing_grace_notices_uq
  on public.billing_grace_notices (subscription_id, past_due_since, stage, channel, coalesce(recipient_user_id, '00000000-0000-0000-0000-000000000000'::uuid));
create index if not exists idx_billing_grace_notices_pending on public.billing_grace_notices (created_at) where status = 'pending';
create index if not exists idx_billing_grace_notices_tenant on public.billing_grace_notices (tenant_id, created_at desc);

alter table public.billing_grace_notices enable row level security;
drop policy if exists billing_grace_notices_admin_read on public.billing_grace_notices;
create policy billing_grace_notices_admin_read on public.billing_grace_notices
  for select to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid())
         and (public.has_role(auth.uid(), 'company_admin'::app_role) or public.has_role(auth.uid(), 'platform_admin'::app_role)));
drop policy if exists staff_write_insert on public.billing_grace_notices;
drop policy if exists staff_write_update on public.billing_grace_notices;
drop policy if exists staff_write_delete on public.billing_grace_notices;
create policy staff_write_insert on public.billing_grace_notices as restrictive for insert to authenticated with check (public.is_tenant_staff(auth.uid()));
create policy staff_write_update on public.billing_grace_notices as restrictive for update to authenticated using (public.is_tenant_staff(auth.uid())) with check (public.is_tenant_staff(auth.uid()));
create policy staff_write_delete on public.billing_grace_notices as restrictive for delete to authenticated using (public.is_tenant_staff(auth.uid()));
revoke all on public.billing_grace_notices from anon;
revoke insert, update, delete, truncate on public.billing_grace_notices from authenticated;
grant select on public.billing_grace_notices to authenticated;
grant all on public.billing_grace_notices to service_role;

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
  v_pending_total int;
begin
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
      -- in-app
      insert into public.notifications (tenant_id, user_id, title, message, type, link)
      values (r.tenant_id, a.user_id, v_title, v_msg, case when v_stage in ('final', 'locked') then 'error' else 'warning' end,
              '/settings/subscription');
      insert into public.billing_grace_notices (tenant_id, subscription_id, past_due_since, stage, channel, recipient_user_id, message, status)
      values (r.tenant_id, r.sub_id, r.past_due_since, v_stage, 'in_app', a.user_id, v_msg, 'sent')
      on conflict do nothing;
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

-- The edge function's side: claim pending SMS, then record each outcome.
create or replace function public.billing_grace_pending_sms(_limit integer default 50)
returns table (id uuid, tenant_id uuid, recipient text, message text, attempts integer)
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
begin
  return query
  update public.billing_grace_notices n
     set attempts = n.attempts + 1, updated_at = now()
   where n.id in (select n2.id from public.billing_grace_notices n2
                   where n2.channel = 'sms' and n2.status = 'pending' and n2.attempts < 3
                   order by n2.created_at limit greatest(1, least(coalesce(_limit, 50), 200))
                   for update skip locked)
  returning n.id, n.tenant_id, n.recipient, n.message, n.attempts;
end $$;
revoke all on function public.billing_grace_pending_sms(integer) from public, anon, authenticated;
grant execute on function public.billing_grace_pending_sms(integer) to service_role;

create or replace function public.record_billing_grace_sms(_id uuid, _status text, _detail text default null)
returns void
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
begin
  if _status not in ('sent', 'failed', 'suppressed', 'pending') then
    raise exception 'record_billing_grace_sms: invalid status %', _status using errcode = '22023';
  end if;
  update public.billing_grace_notices
     set status = case when _status = 'pending' and attempts >= 3 then 'failed' else _status end,
         detail = left(_detail, 500), updated_at = now()
   where id = _id and channel = 'sms';
  if not found then raise exception 'record_billing_grace_sms: notice % not found', _id using errcode = 'P0002'; end if;
end $$;
revoke all on function public.record_billing_grace_sms(uuid, text, text) from public, anon, authenticated;
grant execute on function public.record_billing_grace_sms(uuid, text, text) to service_role;

do $$
begin
  if exists (select 1 from pg_namespace where nspname = 'cron') then
    if exists (select 1 from cron.job where jobname = 'billing-grace-notices') then
      perform cron.unschedule('billing-grace-notices');
    end if;
    perform cron.schedule('billing-grace-notices', '35 * * * *', 'select public.run_billing_grace_notices();');
  end if;
end $$;

select public._attach_auditor_write_block();

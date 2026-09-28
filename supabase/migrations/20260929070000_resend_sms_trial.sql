-- Manual email re-sends, per-tenant SMS opt-out, demo-form captcha and the 30-day trial lock.
--
--   1. Email delivery status for manual re-sends (payslips, family-portal access).
--      deliver-payslips / send-family-access now write a 'pending' email_send_log row per request
--      whose metadata names what it is for ({ref_type, ref_id, tenant_id, resend}). The queue writes
--      its own rows (sent / failed / dlq / suppressed / duplicate) under the same message_id, so the
--      latest row for that message is the truthful status. email_delivery_status() reads it back for
--      tenant staff. 'duplicate' is new: process-email-queue records when it drops a message whose
--      idempotency key was already sent (it used to drop it silently, leaving 'pending' forever).
--
--   2. SMS opt-out is per tenant. The Twilio number is shared, so an inbound STOP is attributed to
--      the tenant that most recently messaged that phone (from that number, when known) — NOT to
--      every tenant that ever messaged it (the #37 rule). When other tenants also messaged the phone
--      in the last 30 days the attribution is flagged ambiguous; it still applies only to the most
--      recent sender. START / UNSTOP / YES re-subscribes only the tenant whose keyword opt-out is the
--      most recent for that phone. Every keyword is logged in sms_opt_events (idempotent per Twilio
--      MessageSid). sms_logs.from_number records the sending number so attribution can be per number.
--      Only messages Twilio accepted count, and clients can no longer write sms_logs (a forged row
--      could otherwise capture another tenant's STOP).
--
--   3. demo_requests is written only by the submit-demo-request edge function (Cloudflare Turnstile
--      verified server-side). The anonymous INSERT policy/grant that let anyone bypass the captcha
--      by writing through PostgREST is removed.
--
--   4. Trial → paid. subscriptions.first_paid_at (set on the first invoice.paid with money in it) and
--      last_payment_failed_at. A subscription whose FIRST real charge failed (trial ended, card
--      declined) gets no past_due grace: it was never paid, so the tenant is locked into "Activate
--      your subscription" until a payment succeeds. tenant_trial_status() now also reports the Stripe
--      trial (days left / first charge date) and which activation path applies (checkout vs paying
--      the open invoice).

-- ───────────────────────────── 1. email delivery status ─────────────────────────────
alter table public.email_send_log drop constraint if exists email_send_log_status_check;
alter table public.email_send_log add constraint email_send_log_status_check
  check (status in ('pending', 'sent', 'suppressed', 'failed', 'bounced', 'complained', 'dlq', 'rate_limited', 'duplicate'));

create index if not exists idx_email_send_log_ref
  on public.email_send_log ((metadata->>'ref_type'), (metadata->>'ref_id'), created_at desc)
  where status = 'pending' and metadata ? 'ref_id';

-- Latest request + its latest status, per referenced row, for the caller's own tenant. Staff only.
create or replace function public.email_delivery_status(p_ref_type text, p_ref_ids uuid[])
returns table (
  ref_id uuid, message_id text, status text, error_message text, resend boolean,
  recipient_email text, requested_at timestamptz, status_at timestamptz
)
language plpgsql stable security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  v_tenant uuid;
begin
  if p_ref_type is null or p_ref_type not in ('payroll_entry', 'family_portal_user') then
    raise exception 'email_delivery_status: unknown ref_type' using errcode = '22023';
  end if;
  if v_uid is null or not (public.has_role(v_uid, 'company_admin') or public.has_role(v_uid, 'manager')
                           or public.has_role(v_uid, 'platform_admin')) then
    raise exception 'not_authorised' using errcode = '42501';
  end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  if v_tenant is null then
    raise exception 'not_authorised' using errcode = '42501';
  end if;
  if p_ref_ids is null or cardinality(p_ref_ids) = 0 then
    return;
  end if;

  return query
  with req as (
    select distinct on (l.metadata->>'ref_id')
           (l.metadata->>'ref_id')::uuid as r_ref_id, l.message_id as r_message_id, l.created_at as r_at,
           coalesce((l.metadata->>'resend')::boolean, false) as r_resend, l.recipient_email as r_email
      from public.email_send_log l
     where l.status = 'pending'
       and l.metadata ? 'ref_id'
       and l.metadata->>'ref_type' = p_ref_type
       and l.metadata->>'tenant_id' = v_tenant::text
       and l.metadata->>'ref_id' = any (select x::text from unnest(p_ref_ids) x)
     order by l.metadata->>'ref_id', l.created_at desc
  )
  select r.r_ref_id, r.r_message_id, s.st, s.err, r.r_resend, r.r_email, r.r_at, s.at
    from req r
    cross join lateral (
      select l2.status as st, l2.error_message as err, l2.created_at as at
        from public.email_send_log l2
       where l2.message_id = r.r_message_id
       order by l2.created_at desc, (l2.status <> 'pending') desc
       limit 1
    ) s;
end $$;
revoke all on function public.email_delivery_status(text, uuid[]) from public, anon;
grant execute on function public.email_delivery_status(text, uuid[]) to authenticated, service_role;

-- ───────────────────────────── 2. per-tenant SMS opt-out ─────────────────────────────
alter table public.sms_logs add column if not exists from_number text;
-- sms_logs decides who a STOP belongs to, so only send-sms / the Twilio webhook (service role) may
-- write it. Tenant users could insert or back/forward-date an 'outbound' row for any phone and so
-- capture another tenant's STOP (the recipient would keep getting that tenant's messages). The
-- browser only ever reads sms_logs; RLS keeps reads to the caller's tenant.
revoke insert, update, delete on public.sms_logs from anon, authenticated;
comment on column public.sms_logs.from_number is
  'E.164 sending number (TWILIO_FROM at send time). Inbound STOP/START are attributed per sending number.';

create index if not exists idx_sms_logs_outbound_phone
  on public.sms_logs (public.normalize_au_phone(phone_number), created_at desc)
  where direction = 'outbound';

create table if not exists public.sms_opt_events (
  id                   uuid primary key default gen_random_uuid(),
  provider_sid         text unique,
  phone_number         text not null,
  to_number            text,
  keyword              text not null,
  kind                 text not null check (kind in ('opt_out', 'opt_in')),
  attributed_tenant_id uuid references public.tenants(id) on delete set null,
  candidate_tenant_ids uuid[] not null default '{}',
  rule                 text not null check (rule in (
                         'most_recent_sender', 'most_recent_sender_ambiguous', 'no_prior_sender',
                         'latest_keyword_opt_out', 'latest_keyword_opt_out_ambiguous', 'no_keyword_opt_out')),
  ambiguous            boolean not null default false,
  applied              boolean not null default false,
  received_at          timestamptz not null default now()
);
create index if not exists idx_sms_opt_events_phone on public.sms_opt_events (phone_number, received_at desc);
create index if not exists idx_sms_opt_events_tenant on public.sms_opt_events (attributed_tenant_id, received_at desc);
comment on table public.sms_opt_events is
  'Every inbound STOP/START keyword on the shared Twilio number and which tenant it was attributed to '
  '(sms_record_opt_keyword_v2). Written by the service role only.';
alter table public.sms_opt_events enable row level security;
drop policy if exists sms_opt_events_read on public.sms_opt_events;
create policy sms_opt_events_read on public.sms_opt_events
  for select to authenticated
  using (
    public.has_role(auth.uid(), 'platform_admin'::app_role)
    or (attributed_tenant_id = public.get_user_tenant_id(auth.uid())
        and (public.has_role(auth.uid(), 'company_admin'::app_role) or public.has_role(auth.uid(), 'manager'::app_role)))
  );
revoke insert, update, delete on public.sms_opt_events from anon, authenticated;

alter table public.sms_suppression
  add column if not exists source text not null default 'manual',
  add column if not exists keyword text,
  add column if not exists opt_event_id uuid references public.sms_opt_events(id) on delete set null;
update public.sms_suppression set source = 'keyword' where reason like 'recipient replied %' and source <> 'keyword';
alter table public.sms_suppression drop constraint if exists sms_suppression_source_check;
alter table public.sms_suppression add constraint sms_suppression_source_check
  check (source in ('keyword', 'manual', 'carrier'));
create index if not exists idx_sms_suppression_phone on public.sms_suppression (phone_number, created_at desc);

-- Inbound keyword → attributed tenant. See the header (2) for the rule. Returns the event as jsonb.
create or replace function public.sms_record_opt_keyword_v2(
  p_from text, p_keyword text, p_to text default null, p_message_sid text default null
) returns jsonb
language plpgsql volatile security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_phone text := public.normalize_au_phone(p_from);
  v_to text := public.normalize_au_phone(p_to);
  v_kw text := upper(regexp_replace(coalesce(p_keyword, ''), '[^A-Za-z]', '', 'g'));
  v_kind text;
  v_tenant uuid;
  v_candidates uuid[] := '{}';
  v_ambiguous boolean := false;
  v_rule text;
  v_applied boolean := false;
  v_event public.sms_opt_events%rowtype;
begin
  if v_phone is null or v_phone = '' then
    return jsonb_build_object('applied', false, 'reason', 'no_phone');
  end if;
  v_kind := case
    when v_kw in ('STOP', 'STOPALL', 'UNSUBSCRIBE', 'CANCEL', 'END', 'QUIT', 'OPTOUT') then 'opt_out'
    when v_kw in ('START', 'UNSTOP', 'YES') then 'opt_in'
    else null end;
  if v_kind is null then
    return jsonb_build_object('applied', false, 'reason', 'not_a_keyword');
  end if;

  -- One keyword at a time per phone (a STOP and a START racing must apply in order).
  perform pg_advisory_xact_lock(hashtextextended('sms-opt|' || v_phone, 0));

  -- Twilio retries a webhook it did not get a 2xx for: the same MessageSid is applied once.
  if p_message_sid is not null and p_message_sid <> '' then
    select * into v_event from public.sms_opt_events where provider_sid = p_message_sid;
    if found then
      return jsonb_build_object('applied', v_event.applied, 'replayed', true, 'kind', v_event.kind,
        'tenant_id', v_event.attributed_tenant_id, 'rule', v_event.rule, 'ambiguous', v_event.ambiguous,
        'candidates', to_jsonb(v_event.candidate_tenant_ids), 'event_id', v_event.id);
    end if;
  end if;

  if v_kind = 'opt_out' then
    -- The most recent outbound message to this phone decides the tenant. Only messages Twilio
    -- actually accepted count (a provider SID, not failed / undelivered): a send that never reached
    -- the phone (e.g. Twilio's own 21610 block) must not capture the STOP. A log row with no numeric
    -- from_number (sent before it was recorded, or from an alphanumeric sender ID) counts for any
    -- sending number.
    select l.tenant_id into v_tenant
      from public.sms_logs l
     where l.direction = 'outbound'
       and l.provider_sid is not null and coalesce(l.status, '') not in ('failed', 'undelivered')
       and l.created_at <= now()
       and public.normalize_au_phone(l.phone_number) = v_phone
       and (v_to is null or public.normalize_au_phone(l.from_number) is null or public.normalize_au_phone(l.from_number) = v_to)
     order by l.created_at desc
     limit 1;
    -- Everyone else who messaged the phone recently makes the attribution ambiguous (logged).
    select coalesce(array_agg(x.tenant_id order by x.last_at desc), '{}') into v_candidates
      from (select l.tenant_id, max(l.created_at) as last_at
              from public.sms_logs l
             where l.direction = 'outbound'
               and l.provider_sid is not null and coalesce(l.status, '') not in ('failed', 'undelivered')
               and l.created_at <= now()
               and public.normalize_au_phone(l.phone_number) = v_phone
               and (v_to is null or public.normalize_au_phone(l.from_number) is null or public.normalize_au_phone(l.from_number) = v_to)
               and l.created_at > now() - interval '30 days'
             group by l.tenant_id) x;
    if v_tenant is not null and not (v_tenant = any (v_candidates)) then
      v_candidates := array_prepend(v_tenant, v_candidates);
    end if;
    v_ambiguous := v_tenant is not null and cardinality(array_remove(v_candidates, v_tenant)) > 0;
    v_rule := case when v_tenant is null then 'no_prior_sender'
                   when v_ambiguous then 'most_recent_sender_ambiguous'
                   else 'most_recent_sender' end;
    v_applied := v_tenant is not null;
  else
    -- Re-subscribe only the tenant whose keyword opt-out for this phone (and number) is the latest.
    -- A suppression a tenant recorded manually is theirs to lift, never a keyword's.
    select s.tenant_id into v_tenant
      from public.sms_suppression s
      left join public.sms_opt_events e on e.id = s.opt_event_id
     where s.phone_number = v_phone and s.source = 'keyword'
       and (v_to is null or e.to_number is null or e.to_number = v_to)
     order by s.created_at desc
     limit 1;
    select coalesce(array_agg(s.tenant_id order by s.created_at desc), '{}') into v_candidates
      from public.sms_suppression s
     where s.phone_number = v_phone and s.source = 'keyword';
    v_ambiguous := v_tenant is not null and cardinality(array_remove(v_candidates, v_tenant)) > 0;
    v_rule := case when v_tenant is null then 'no_keyword_opt_out'
                   when v_ambiguous then 'latest_keyword_opt_out_ambiguous'
                   else 'latest_keyword_opt_out' end;
    v_applied := v_tenant is not null;
  end if;

  insert into public.sms_opt_events (provider_sid, phone_number, to_number, keyword, kind,
                                     attributed_tenant_id, candidate_tenant_ids, rule, ambiguous, applied)
  values (nullif(p_message_sid, ''), v_phone, v_to, v_kw, v_kind, v_tenant, v_candidates, v_rule, v_ambiguous, v_applied)
  returning * into v_event;

  if v_applied and v_kind = 'opt_out' then
    insert into public.sms_suppression (tenant_id, phone_number, reason, source, keyword, opt_event_id)
    values (v_tenant, v_phone, 'recipient replied ' || v_kw, 'keyword', v_kw, v_event.id)
    on conflict (tenant_id, phone_number) do nothing;   -- an existing (e.g. manual) opt-out stays as recorded
  elsif v_applied and v_kind = 'opt_in' then
    delete from public.sms_suppression
     where tenant_id = v_tenant and phone_number = v_phone and source = 'keyword';
  end if;

  return jsonb_build_object('applied', v_applied, 'replayed', false, 'kind', v_kind, 'tenant_id', v_tenant,
    'rule', v_rule, 'ambiguous', v_ambiguous, 'candidates', to_jsonb(v_candidates), 'event_id', v_event.id);
end $$;
revoke all on function public.sms_record_opt_keyword_v2(text, text, text, text) from public, anon, authenticated;
grant execute on function public.sms_record_opt_keyword_v2(text, text, text, text) to service_role;

-- The #37 signature stays (the deployed twilio-sms-webhook calls it until the new function ships),
-- but now follows the per-tenant rule. Returns 1 when a tenant was affected, else 0.
create or replace function public.sms_record_opt_keyword(p_from text, p_keyword text)
returns integer
language plpgsql volatile security definer
set search_path to 'public', 'pg_catalog'
as $$
begin
  return case when (public.sms_record_opt_keyword_v2(p_from, p_keyword, null, null)->>'applied')::boolean
              then 1 else 0 end;
end $$;
revoke all on function public.sms_record_opt_keyword(text, text) from public, anon, authenticated;
grant execute on function public.sms_record_opt_keyword(text, text) to service_role;

-- ───────────────────────────── 3. demo requests only through the captcha ─────────────────────────────
drop policy if exists "Anyone can submit demo request" on public.demo_requests;
revoke insert on public.demo_requests from anon, authenticated;

-- ───────────────────────────── 4. trial → paid ─────────────────────────────
alter table public.subscriptions
  add column if not exists first_paid_at timestamptz,
  add column if not exists last_payment_failed_at timestamptz;
comment on column public.subscriptions.first_paid_at is
  'First Stripe invoice.paid with amount_paid > 0 (payments-webhook). NULL = the subscription has never '
  'collected money: a past_due subscription in that state gets no grace (trial ended, first charge failed).';

-- Subscriptions that were live before this column existed have already been charged (prod had none).
update public.subscriptions
   set first_paid_at = coalesce(updated_at, created_at)
 where is_platform_billing and stripe_subscription_id is not null and first_paid_at is null
   and status in ('active', 'past_due');

create or replace function public.billing_row_is_paid(s public.subscriptions) returns boolean
language sql stable set search_path = public as $$
  select s.is_platform_billing and s.stripe_subscription_id is not null
     and (s.status in ('active', 'trialing')
          or (s.status = 'past_due' and s.first_paid_at is not null
              and coalesce(s.past_due_since, now()) > now() - public.billing_grace_period()));
$$;

-- Backstop for a missed webhook: a never-paid past_due subscription loses the plan at once, a
-- previously-paid one after the grace period.
create or replace function public.expire_past_due()
returns integer
language plpgsql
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
                    where s.tenant_id = t.id and s.is_platform_billing and s.status = 'past_due'
                      and (s.first_paid_at is null or s.past_due_since <= now() - public.billing_grace_period()))
       and not exists (select 1 from public.subscriptions s
                        where s.tenant_id = t.id and public.billing_row_is_paid(s))
     returning t.id)
  select count(*) into n from lapsed;
  return n;
end; $function$;

create or replace function public.tenant_trial_status(_tenant_id uuid)
returns jsonb language sql stable set search_path = public as $$
  select jsonb_build_object(
    'state',
      case
        when exists (select 1 from public.subscriptions s where s.tenant_id = t.id and public.billing_row_is_paid(s)) then 'paid'
        when coalesce(t.is_platform, false) or t.plan = 'enterprise' or t.trial_ends_at is null then 'exempt'
        when t.trial_ends_at < now() then 'expired'
        else 'trial'
      end,
    'trial_ends_at', coalesce(case when b.status = 'trialing' then b.trial_ends_at end, t.trial_ends_at),
    'trial_expired_at', t.trial_expired_at,
    'days_left', greatest(0, ceil(extract(epoch from (
                   coalesce(case when b.status = 'trialing' then b.trial_ends_at end, t.trial_ends_at) - now())) / 86400.0))::int,
    'plan', t.plan::text,
    'past_due_since', pd.past_due_since,
    'grace_ends_at', pd.past_due_since + public.billing_grace_period(),
    -- Stripe trial with a payment method on file: first charge on first_charge_at.
    'stripe_trialing', coalesce(b.status = 'trialing', false),
    'first_charge_at', case when b.status = 'trialing' then b.trial_ends_at end,
    'stripe_status', b.status,
    'first_paid_at', b.first_paid_at,
    -- The first real charge failed: locked until it is paid (no grace).
    'first_payment_failed', coalesce(b.status in ('past_due', 'unpaid') and b.first_paid_at is null, false),
    -- How an admin activates: pay the open invoice of the existing subscription, or start checkout.
    'activation', case
        when b.status in ('past_due', 'unpaid', 'incomplete') then 'pay_invoice'
        else 'checkout' end)
  from public.tenants t
  left join lateral (
    select s.past_due_since from public.subscriptions s
     where s.tenant_id = t.id and s.is_platform_billing and s.status = 'past_due'
     order by s.past_due_since limit 1) pd on true
  left join lateral (
    select s.status, s.trial_ends_at, s.first_paid_at from public.subscriptions s
     where s.tenant_id = t.id and s.is_platform_billing and s.stripe_subscription_id is not null
     order by s.updated_at desc nulls last limit 1) b on true
  where t.id = _tenant_id;
$$;
revoke all on function public.tenant_trial_status(uuid) from public, anon;
grant execute on function public.tenant_trial_status(uuid) to authenticated, service_role;

select public._attach_auditor_write_block();

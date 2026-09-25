-- A FAILED PAYMENT GETS A GRACE PERIOD, NOT AN INSTANT DOWNGRADE.
--
-- Stripe retries a failed renewal (configured in Stripe → Billing → Revenue recovery: retry on
-- day 3 and day 7, then cancel or mark unpaid). payments-webhook used to map past_due straight to
-- tenants.plan = 'free', so one declined card switched a paying provider's modules off while
-- Stripe was still retrying. Now:
--   * past_due keeps the paid plan for up to 10 days from the first failure (day-7 retry + 3 days
--     slack for card updates and webhook delay);
--   * subscriptions.past_due_since records the first failure (set/cleared by the webhook);
--   * expire_past_due() (hourly) drops a tenant still past_due after the grace to 'free' — the
--     backstop if Stripe's retry settings leave the subscription past_due indefinitely;
--   * tenant_trial_status() reports past_due_since / grace_ends_at so the app can warn, and stops
--     counting a lapsed-grace subscription as paid.
-- Also fixes expire_trials(), which stamped 'trial_expired' on EVERY subscriptions row of the
-- tenant — including its customers' recurring contracts — instead of only the billing row.

alter table public.subscriptions add column if not exists past_due_since timestamptz;

create or replace function public.billing_grace_period() returns interval
language sql immutable as $$ select interval '10 days' $$;

update public.subscriptions
   set past_due_since = coalesce(past_due_since, updated_at, now())
 where is_platform_billing and status = 'past_due' and past_due_since is null;

-- "Paid" = a live Stripe subscription, where past_due only counts inside the grace period.
create or replace function public.billing_row_is_paid(s public.subscriptions) returns boolean
language sql stable set search_path = public as $$
  select s.is_platform_billing and s.stripe_subscription_id is not null
     and (s.status in ('active', 'trialing')
          or (s.status = 'past_due' and coalesce(s.past_due_since, now()) > now() - public.billing_grace_period()));
$$;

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
    'trial_ends_at', t.trial_ends_at,
    'trial_expired_at', t.trial_expired_at,
    'days_left', greatest(0, ceil(extract(epoch from (t.trial_ends_at - now())) / 86400.0))::int,
    'plan', t.plan::text,
    'past_due_since', pd.past_due_since,
    'grace_ends_at', pd.past_due_since + public.billing_grace_period())
  from public.tenants t
  left join lateral (
    select s.past_due_since from public.subscriptions s
     where s.tenant_id = t.id and s.is_platform_billing and s.status = 'past_due'
     order by s.past_due_since limit 1) pd on true
  where t.id = _tenant_id;
$$;
revoke all on function public.tenant_trial_status(uuid) from public, anon;
grant execute on function public.tenant_trial_status(uuid) to authenticated, service_role;

create or replace function public.expire_past_due() returns integer
language plpgsql set search_path = public as $$
declare n integer;
begin
  with lapsed as (
    update public.tenants t
       set plan = 'free', updated_at = now()
     where t.plan <> 'free'
       and coalesce(t.is_platform, false) = false
       and exists (select 1 from public.subscriptions s
                    where s.tenant_id = t.id and s.is_platform_billing and s.status = 'past_due'
                      and s.past_due_since <= now() - public.billing_grace_period())
       and not exists (select 1 from public.subscriptions s
                        where s.tenant_id = t.id and public.billing_row_is_paid(s))
     returning t.id)
  select count(*) into n from lapsed;
  return n;
end; $$;
revoke all on function public.expire_past_due() from public, anon, authenticated;
grant execute on function public.expire_past_due() to service_role;

select cron.schedule('expire-past-due', '25 * * * *', $CRON$ select public.expire_past_due(); $CRON$)
 where not exists (select 1 from cron.job where jobname = 'expire-past-due');

-- expire_trials(): unchanged except it only ever touches the billing row, and a past_due
-- subscription protects the tenant only inside the grace period.
create or replace function public.expire_trials()
returns integer language plpgsql set search_path = public as $$
declare n integer := 0;
begin
  with lapsed as (
    update public.tenants t
       set plan = 'free', trial_expired_at = now(), updated_at = now()
     where t.trial_ends_at is not null
       and t.trial_ends_at < now()
       and t.trial_expired_at is null
       and coalesce(t.is_platform, false) = false
       and t.plan <> 'enterprise'
       and not exists (select 1 from public.subscriptions s where s.tenant_id = t.id and public.billing_row_is_paid(s))
     returning t.id)
  select count(*) into n from lapsed;

  update public.subscriptions s
     set status = 'trial_expired', updated_at = now()
   where s.is_platform_billing
     and s.stripe_subscription_id is null
     and coalesce(s.status, '') <> 'trial_expired'
     and exists (select 1 from public.tenants t where t.id = s.tenant_id and t.trial_expired_at is not null);
  return n;
end; $$;
revoke all on function public.expire_trials() from public, anon, authenticated;
grant execute on function public.expire_trials() to service_role;

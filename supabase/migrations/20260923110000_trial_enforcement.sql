-- 30-day trial ENFORCEMENT (operator decision 2026-09-23, closing runbook item 0.4).
--
-- Rule: every self-serve tenant gets 30 days from creation. During the trial the admin may switch
-- between Starter / Growth / Business freely with no card (trial-set-plan). When the trial ends and
-- no live Stripe subscription exists, entitlements drop to the free set (expire_trials, hourly) and
-- the app shows a hard paywall until payment details are added. Stripe checkout honours the
-- remaining trial days (subscription_data.trial_end), so adding a card early never charges early.
--
-- Exempt: the platform tenant (is_platform) and Enterprise (contract-billed, contact-sales).
--
-- Backfill: every existing tenant without a live paid subscription gets a FRESH 30 days from today,
-- so nobody is walled before Stripe is live (that is deliberate; there are zero paying customers).

alter table public.tenants
  add column if not exists trial_ends_at    timestamptz,
  add column if not exists trial_expired_at timestamptz;

comment on column public.tenants.trial_ends_at is
  'End of the 30-day self-serve trial. NULL = not on trial (exempt). Guarded: only billing/platform may change it.';
comment on column public.tenants.trial_expired_at is
  'Set by expire_trials() when the trial lapsed with no live Stripe subscription; cleared by the payments webhook.';

-- New tenants: 30 days from creation.
alter table public.tenants alter column trial_ends_at set default (now() + interval '30 days');

-- Backfill (see header).
update public.tenants t
   set trial_ends_at = now() + interval '30 days'
 where t.trial_ends_at is null
   and coalesce(t.is_platform, false) = false
   and t.plan <> 'enterprise'
   and not exists (
     select 1 from public.subscriptions s
      where s.tenant_id = t.id and s.stripe_subscription_id is not null
        and s.status in ('active', 'trialing', 'past_due'));

-- ---------------------------------------------------------------------------
-- Guard: the trial clock is a billing column. Extend the existing guard (plan / max_modules) so a
-- company admin's UPDATE grant on tenants cannot move their own trial end. Same allow-list as before.
-- ---------------------------------------------------------------------------
create or replace function public.tg_tenants_guard_billing_columns()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $function$
declare
  v_role text := current_setting('role', true);
begin
  if NEW.plan is not distinct from OLD.plan
     and NEW.max_modules is not distinct from OLD.max_modules
     and NEW.trial_ends_at is not distinct from OLD.trial_ends_at
     and NEW.trial_expired_at is not distinct from OLD.trial_expired_at then
    return NEW;
  end if;

  if v_role is null or v_role in ('none', 'postgres', 'supabase_admin', 'service_role') then
    return NEW;
  end if;

  if public.has_role(auth.uid(), 'platform_admin') then
    return NEW;
  end if;

  raise exception
    'plan_change_forbidden: subscription plan, module cap and trial clock are set by the billing system, not by the client'
    using errcode = '42501';
end;
$function$;

-- ---------------------------------------------------------------------------
-- The one definition of "where does this tenant stand": paid / exempt / trial / expired.
-- SECURITY INVOKER: a tenant user sees only their own tenant + subscriptions through RLS.
-- ---------------------------------------------------------------------------
create or replace function public.tenant_trial_status(_tenant_id uuid)
returns jsonb
language sql
stable
set search_path = public
as $$
  select jsonb_build_object(
    'state',
      case
        when exists (select 1 from public.subscriptions s
                      where s.tenant_id = t.id and s.stripe_subscription_id is not null
                        and s.status in ('active', 'trialing', 'past_due')) then 'paid'
        when coalesce(t.is_platform, false) or t.plan = 'enterprise' or t.trial_ends_at is null then 'exempt'
        when t.trial_ends_at < now() then 'expired'
        else 'trial'
      end,
    'trial_ends_at', t.trial_ends_at,
    'trial_expired_at', t.trial_expired_at,
    'days_left', greatest(0, ceil(extract(epoch from (t.trial_ends_at - now())) / 86400.0))::int,
    'plan', t.plan::text)
  from public.tenants t
  where t.id = _tenant_id;
$$;

revoke all on function public.tenant_trial_status(uuid) from public, anon;
grant execute on function public.tenant_trial_status(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Expiry: hourly. Lapsed + unpaid → entitlements to free (the plan trigger reallocates modules),
-- stamp trial_expired_at, mark the trialing subscription row. Runs as the cron role, which the
-- billing guard allows. Idempotent.
-- ---------------------------------------------------------------------------
create or replace function public.expire_trials()
returns integer
language plpgsql
set search_path = public
as $$
declare
  n integer := 0;
begin
  with lapsed as (
    update public.tenants t
       set plan = 'free',
           trial_expired_at = now(),
           updated_at = now()
     where t.trial_ends_at is not null
       and t.trial_ends_at < now()
       and t.trial_expired_at is null
       and coalesce(t.is_platform, false) = false
       and t.plan <> 'enterprise'
       and not exists (
         select 1 from public.subscriptions s
          where s.tenant_id = t.id and s.stripe_subscription_id is not null
            and s.status in ('active', 'trialing', 'past_due'))
     returning t.id)
  select count(*) into n from lapsed;

  update public.subscriptions s
     set status = 'trial_expired', updated_at = now()
   where s.stripe_subscription_id is null
     and coalesce(s.status, '') <> 'trial_expired'
     and exists (select 1 from public.tenants t where t.id = s.tenant_id and t.trial_expired_at is not null);

  return n;
end;
$$;

revoke all on function public.expire_trials() from public, anon, authenticated;
grant execute on function public.expire_trials() to service_role;

select cron.schedule('expire-trials', '15 * * * *', $CRON$ select public.expire_trials(); $CRON$)
 where not exists (select 1 from cron.job where jobname = 'expire-trials');

-- ---------------------------------------------------------------------------
-- The migration proves its own claims
-- ---------------------------------------------------------------------------
do $do$
begin
  if not exists (select 1 from information_schema.columns
                  where table_name = 'tenants' and column_name = 'trial_ends_at') then
    raise exception 'trial_ends_at missing';
  end if;
  if exists (select 1 from public.tenants
              where trial_ends_at is null and coalesce(is_platform,false) = false and plan <> 'enterprise'
                and not exists (select 1 from public.subscriptions s where s.tenant_id = tenants.id
                                  and s.stripe_subscription_id is not null)) then
    raise exception 'a self-serve tenant has no trial clock after backfill';
  end if;
  if not exists (select 1 from cron.job where jobname = 'expire-trials') then
    raise exception 'expire-trials cron not scheduled';
  end if;
end
$do$;

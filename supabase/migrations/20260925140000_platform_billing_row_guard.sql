-- public.subscriptions holds two unrelated things in one table:
--   * the tenant's OWN PRTCAS plan (plan_code, stripe_*, trial_ends_at, seats) — written by
--     payments-webhook / trial-set-plan / atomic-onboard, read by tenant_trial_status();
--   * the tenant's CUSTOMER recurring contracts (Finance → Subscriptions: name, partner_id,
--     recurring_amount), which generateSubscriptionInvoices() invoices while status = 'active'.
-- Nothing told them apart, which caused four defects fixed here:
--   1. The "Tenant isolation" policy is FOR ALL to every tenant member, so a support worker could
--      insert {stripe_subscription_id:'x', status:'active'} and tenant_trial_status() said 'paid'
--      — the trial paywall and expire_trials() were bypassable from the browser.
--   2. payments-webhook / trial-set-plan update the tenant's OLDEST row — possibly a customer
--      contract, which then got the plan written over it.
--   3. check_billing_limit() reset status = 'active' on EVERY row of the tenant each month, so
--      cancelled customer contracts came back to life and were invoiced again — and a cancelled
--      Stripe billing row became 'active' again, i.e. 'paid' forever.
--   4. increment_usage() wrote the AI-usage state ('warning' / 'blocked') into that same status
--      column on every row: a paying tenant at 80% of its AI allowance stopped being 'paid' and
--      hit the trial paywall, and customer contracts left 'active' and stopped invoicing.

-- ── 1. mark the billing row ──────────────────────────────────────────────────────────────────
alter table public.subscriptions
  add column if not exists is_platform_billing boolean not null default false;

update public.subscriptions
   set is_platform_billing = true
 where not is_platform_billing
   and (plan_code is not null or stripe_subscription_id is not null or stripe_customer_id is not null
        or trial_ends_at is not null or seats is not null or status = 'trialing');

create index if not exists idx_subscriptions_platform_billing
  on public.subscriptions (tenant_id) where is_platform_billing;

-- ── 2. AI usage metering gets its own table ──────────────────────────────────────────────────
create table if not exists public.tenant_ai_usage (
  tenant_id           uuid primary key references public.tenants(id) on delete cascade,
  monthly_limit       numeric not null default 50.00,
  current_usage       numeric not null default 0,
  billing_cycle_start timestamptz not null default date_trunc('month', now()),
  usage_status        text not null default 'active' check (usage_status in ('active', 'warning', 'blocked')),
  updated_at          timestamptz not null default now()
);
alter table public.tenant_ai_usage enable row level security;
drop policy if exists tenant_ai_usage_read on public.tenant_ai_usage;
create policy tenant_ai_usage_read on public.tenant_ai_usage
  for select to authenticated using (tenant_id = public.get_user_tenant_id(auth.uid()));
revoke all on public.tenant_ai_usage from anon;
revoke insert, update, delete on public.tenant_ai_usage from authenticated;

-- Carry over the current cycle's meter (the row that was being metered: highest usage).
insert into public.tenant_ai_usage (tenant_id, monthly_limit, current_usage, billing_cycle_start, usage_status)
select distinct on (s.tenant_id)
       s.tenant_id, s.monthly_limit, s.current_usage, s.billing_cycle_start,
       case when s.status in ('warning', 'blocked') then s.status else 'active' end
  from public.subscriptions s
 order by s.tenant_id, s.billing_cycle_start desc, s.current_usage desc
on conflict (tenant_id) do nothing;

create or replace function public.check_billing_limit(_tenant_id uuid)
returns jsonb language plpgsql volatile security definer set search_path to 'public' as $$
declare
  u public.tenant_ai_usage;
  usage_pct float;
begin
  insert into public.tenant_ai_usage (tenant_id) values (_tenant_id) on conflict (tenant_id) do nothing;
  select * into u from public.tenant_ai_usage where tenant_id = _tenant_id;
  if u.billing_cycle_start < date_trunc('month', now()) then
    update public.tenant_ai_usage
       set current_usage = 0, billing_cycle_start = date_trunc('month', now()), usage_status = 'active', updated_at = now()
     where tenant_id = _tenant_id
    returning * into u;
  end if;
  usage_pct := case when u.monthly_limit > 0 then (u.current_usage / u.monthly_limit) * 100 else 0 end;
  return jsonb_build_object(
    'allowed', u.usage_status <> 'blocked' and u.current_usage < u.monthly_limit,
    'status', u.usage_status,
    'current_usage', u.current_usage,
    'monthly_limit', u.monthly_limit,
    'usage_percent', round(usage_pct::numeric, 1)
  );
end; $$;
revoke all on function public.check_billing_limit(uuid) from public, anon, authenticated;

create or replace function public.increment_usage(_tenant_id uuid, _cost numeric)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  u public.tenant_ai_usage;
  new_status text;
begin
  insert into public.tenant_ai_usage (tenant_id) values (_tenant_id) on conflict (tenant_id) do nothing;
  update public.tenant_ai_usage
     set current_usage = current_usage + _cost, updated_at = now()
   where tenant_id = _tenant_id
  returning * into u;
  new_status := case
    when u.current_usage >= u.monthly_limit then 'blocked'
    when u.current_usage >= u.monthly_limit * 0.8 then 'warning'
    else u.usage_status end;
  if new_status is distinct from u.usage_status then
    update public.tenant_ai_usage set usage_status = new_status where tenant_id = _tenant_id;
  end if;
  return jsonb_build_object('new_usage', u.current_usage, 'status', new_status, 'blocked', new_status = 'blocked');
end; $$;
revoke all on function public.increment_usage(uuid, numeric) from public, anon, authenticated;

-- ── 3. billing state is written by the billing system only ───────────────────────────────────
-- Customer contracts stay fully editable by the tenant (unchanged). The billing row, and the
-- billing columns on any row, are service_role (edge functions) / platform-admin only.
create or replace function public.tg_subscriptions_guard_billing()
returns trigger language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare
  -- Only API callers are restricted. Edge functions run as service_role; cron, migrations and the
  -- owner connection have no role set ('none'). Platform staff may correct billing by hand.
  v_role text := coalesce(nullif(current_setting('role', true), ''), 'none');
  v_priv boolean := v_role not in ('authenticated', 'anon') or public.has_role(auth.uid(), 'platform_admin');
begin
  if tg_op = 'DELETE' then
    if old.is_platform_billing and not v_priv then
      raise exception 'billing_row_forbidden' using errcode = '42501';
    end if;
    return old;
  end if;

  -- A row carrying billing state IS the billing row, whoever writes it.
  if new.plan_code is not null or new.stripe_subscription_id is not null or new.stripe_customer_id is not null
     or new.trial_ends_at is not null or new.seats is not null or new.pending_plan_code is not null then
    new.is_platform_billing := true;
  end if;

  if v_priv then return new; end if;

  if tg_op = 'INSERT' then
    if new.is_platform_billing then
      raise exception 'billing_row_forbidden' using errcode = '42501';
    end if;
  elsif old.is_platform_billing or new.is_platform_billing then
    raise exception 'billing_row_forbidden' using errcode = '42501';
  end if;
  return new;
end; $$;
revoke all on function public.tg_subscriptions_guard_billing() from public, anon, authenticated;

drop trigger if exists subscriptions_guard_billing on public.subscriptions;
create trigger subscriptions_guard_billing
  before insert or update or delete on public.subscriptions
  for each row execute function public.tg_subscriptions_guard_billing();

-- Stale AI-meter columns stay on subscriptions (dropping them is a separate, later change) but
-- nothing writes them any more.
comment on column public.subscriptions.current_usage is 'DEPRECATED 2026-09-25 — AI usage is metered in tenant_ai_usage.';
comment on column public.subscriptions.monthly_limit is 'DEPRECATED 2026-09-25 — see tenant_ai_usage.';

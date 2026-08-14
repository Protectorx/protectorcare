-- Give the paid Starter tier a real module set, and a platform-staff path to set plans.
--
-- THE BUG THIS FIXES
-- subscription_plans advertises Starter (A$199/mo) as including "Core operations",
-- "Compliance docs", "In-platform claiming" and "Family Portal". The billing→entitlement bridge
-- mapped starter → 'free' in BOTH places it exists:
--   * supabase/functions/atomic-onboard/index.ts   (self-serve signup)
--   * supabase/functions/payments-webhook/index.ts (`default: return "free"; // starter`)
-- and plan_default_modules('free') grants only client-management, worker-portal, discuss and
-- documents. So a paying Starter customer could not access compliance docs, the family portal,
-- claiming, rostering or timesheets — three of the eight features they were sold.
--
-- HOW THE SET WAS SCOPED
-- The published ladder is capacity-based, not module-based: Growth is "Everything in Starter"
-- + 120 clients + AI + advanced reporting, Multi-Segment is "Everything in Growth" + capabilities.
-- So Starter gets everything needed to deliver care, comply, and get paid; Growth keeps the
-- business-growth surface (HR, recruitment, CRM, sales, marketing, reporting, automation, fleet,
-- projects, helpdesk, knowledge, e-learning, expenses). That split is a PACKAGING decision derived
-- from the advertised feature lists — adjust the array below if commercial intent differs, but keep
-- it a subset of the professional set so "Everything in Starter" stays literally true.

create or replace function public.plan_default_modules(_plan text)
returns text[] language sql immutable as $$
  SELECT CASE _plan
    WHEN 'free' THEN ARRAY[
      'dashboard','settings','app-store','admin','install',
      'client-management','worker-portal','discuss','documents'
    ]
    -- Paid Starter: deliver care, stay compliant, get paid.
    WHEN 'starter' THEN ARRAY[
      'dashboard','settings','app-store','admin','install',
      'client-management','worker-portal','manager-dashboard','family-portal',
      'compliance-docs','planning','timesheets','attendances','time-off',
      'finance','documents','discuss'
    ]
    WHEN 'professional' THEN ARRAY[
      'dashboard','settings','app-store','admin','install',
      'client-management','worker-portal','manager-dashboard','family-portal',
      'compliance-docs','planning','timesheets','attendances','time-off',
      'hr','recruitment','onboarding-approvals','fleet',
      'finance','expenses','documents','reporting',
      'crm','contacts','sales',
      'projects','helpdesk','appointments',
      'communications','discuss','knowledge','elearning','live-chat',
      'workflows'
    ]
    WHEN 'enterprise' THEN ARRAY[
      'dashboard','settings','app-store','admin','install',
      'client-management','worker-portal','manager-dashboard','family-portal',
      'compliance-docs','planning','timesheets','attendances','time-off',
      'hr','recruitment','onboarding-approvals','fleet',
      'finance','expenses','documents','reporting',
      'crm','contacts','sales',
      'projects','helpdesk','appointments',
      'communications','discuss','knowledge','elearning','live-chat',
      'workflows',
      'payroll','auditor-portal','field-service',
      'ai','agents','sales-agent',
      'subscriptions','appraisals','referrals','purchase','inventory',
      'approvals','marketing-automation','sms-marketing','social-marketing',
      'enterprise','data-migration'
    ]
    ELSE ARRAY[  -- unknown plan → free baseline
      'dashboard','settings','app-store','admin','install',
      'client-management','worker-portal','discuss','documents'
    ]
  END;
$$;

-- Module cap counts NON-platform modules (free = 4 == the four modules FREE_MODULES grants).
-- Starter grants 12 of them; professional and enterprise are uncapped.
create or replace function public.plan_max_modules(_plan text)
returns integer language sql immutable as $$
  SELECT CASE _plan
    WHEN 'professional' THEN -1
    WHEN 'enterprise'   THEN -1
    WHEN 'starter'      THEN 12
    ELSE 4
  END;
$$;

comment on function public.plan_max_modules(text) is
  'Cap on non-platform modules per plan (-1 = unlimited). Mirrors TIER_CONFIGS.maxModules in src/lib/module-tiers.ts — keep both in sync.';

-- Re-pin search_path: CREATE OR REPLACE keeps the old setting, but be explicit so a future
-- replace cannot silently drop it (these are referenced from RLS via module_entitled_for_tenant).
alter function public.plan_default_modules(text) set search_path = public;
alter function public.plan_max_modules(text) set search_path = public;

-- ---------------------------------------------------------------------------
-- Platform staff need a way to set a plan on ANY tenant
-- ---------------------------------------------------------------------------
-- The tenants UPDATE policy is `id = get_user_tenant_id(auth.uid())` — own tenant only — so even a
-- platform_admin cannot administer another tenant's plan through the table. This definer RPC is
-- that path, and it is the only client-reachable way to change a plan now that
-- trg_tenants_guard_billing_columns is in place.
create or replace function public.set_tenant_plan(_tenant_id uuid, _plan text)
returns void
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
begin
  if not public.has_role(auth.uid(), 'platform_admin') then
    raise exception 'forbidden: platform_admin required to change a subscription plan'
      using errcode = '42501';
  end if;
  if _plan not in ('free','starter','professional','enterprise') then
    raise exception 'invalid plan: %', _plan using errcode = '22023';
  end if;

  update public.tenants
     set plan = _plan::public.subscription_plan,
         updated_at = now()
   where id = _tenant_id;

  if not found then
    raise exception 'tenant not found: %', _tenant_id using errcode = 'P0002';
  end if;
end;
$$;

revoke all on function public.set_tenant_plan(uuid, text) from public, anon;
grant execute on function public.set_tenant_plan(uuid, text) to authenticated, service_role;

comment on function public.set_tenant_plan(uuid, text) is
  'Platform-staff-only plan change for any tenant. Runs as definer so it passes both the own-tenant-only tenants RLS policy and trg_tenants_guard_billing_columns; the platform_admin check inside is the real authorization. Paying customers change plans through Stripe (payments-webhook), never through this.';

-- No backfill: public.subscriptions is empty (verified 2026-08-14), so no existing tenant is on a
-- paid Starter subscription that would need moving off 'free'. Tenants currently on 'free' are
-- genuinely unpaid and stay there.

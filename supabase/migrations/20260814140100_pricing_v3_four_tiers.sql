-- Pricing v3 — the four-tier lineup that replaces pricing v2.
--
--   Starter     A$299/mo   A$2,990/yr   12 modules   2 segments   30 active clients
--   Growth      A$549/mo   A$5,490/yr   19 modules   2 segments   90 active clients
--   Business    A$899/mo   A$8,990/yr   29 modules   2 segments  150 active clients
--   Enterprise  from A$1,499/mo  custom 46 modules   unlimited    unlimited
--
-- WHAT CHANGES FROM v2
--   * Starter rises A$199 → A$299 and gains a second care segment (was 1).
--   * Growth keeps A$549 but its module set SHRINKS 29 → 19; active clients 120 → 90; 2 segments.
--   * NEW 'business' tier at A$899 carries what Growth used to include (the full 29 non-premium set).
--   * Enterprise entry drops A$1,999 → A$1,499.
--   * Multi-Segment is RETIRED — de-listed (is_public=false), not deleted, so historical references
--     and its Stripe price ids survive. public.subscriptions is empty, so nobody is stranded on it.
--   * Annual becomes exactly TWO MONTHS FREE (10 × monthly). v2 stored monthly × 0.85 × 10, i.e. 15%
--     off AND two months free (~29%), while the page claimed 15% — both the maths and the copy are
--     now one thing: 10 × monthly.
--
-- MODULE SPLIT — derived from the published counts, which reconcile exactly:
--   Starter 12  +7 = Growth 19  +10 = Business 29  +17 premium = Enterprise 46.
--   Growth adds WORKFORCE & OPERATIONS: hr, recruitment, onboarding-approvals, fleet, expenses,
--     reporting, communications.
--   Business adds COMMERCIAL / SERVICE DESK / LEARNING / AUTOMATION: crm, contacts, sales, projects,
--     helpdesk, appointments, knowledge, elearning, live-chat, workflows.
--   Each tier stays a strict superset of the one below, so "Everything in <lower tier>" is literally
--   true. Adjust the arrays below if commercial intent differs, but preserve that nesting.

-- ---------------------------------------------------------------------------
-- 1. Let the billing table hold the new code
-- ---------------------------------------------------------------------------
alter table public.subscription_plans drop constraint if exists subscription_plans_code_check;
alter table public.subscription_plans
  add constraint subscription_plans_code_check
  check (code in ('starter','professional','business','multi_segment','enterprise'));

-- ---------------------------------------------------------------------------
-- 2. The four public tiers
-- ---------------------------------------------------------------------------
update public.subscription_plans set
  display_name = 'Starter',
  monthly_price_cents = 29900,
  annual_price_cents  = 299000,          -- 10 × monthly = two months free
  max_capabilities = 2,
  max_active_clients_per_capability = 30,
  is_public = true,
  display_order = 1,
  features = '[
    "2 care segments",
    "Up to 30 active clients",
    "Unlimited staff seats",
    "Care delivery & rostering",
    "Compliance docs",
    "In-platform claiming",
    "Family & manager portals",
    "AI onboarding (fair-use)",
    "Email support"
  ]'::jsonb,
  updated_at = now()
where code = 'starter';

update public.subscription_plans set
  display_name = 'Growth',
  monthly_price_cents = 54900,
  annual_price_cents  = 549000,
  max_capabilities = 2,
  max_active_clients_per_capability = 90,
  is_public = true,
  display_order = 2,
  features = '[
    "Everything in Starter",
    "Up to 90 active clients",
    "HR & recruitment",
    "Worker onboarding approvals",
    "Expenses & reimbursements",
    "Advanced reporting",
    "Bulk communications",
    "Fleet management",
    "Priority email + chat"
  ]'::jsonb,
  updated_at = now()
where code = 'professional';

insert into public.subscription_plans
  (code, display_name, monthly_price_cents, annual_price_cents,
   max_capabilities, max_active_clients_per_capability, features, is_public, display_order)
values
  ('business', 'Business', 89900, 899000, 2, 150,
   '[
     "Everything in Growth",
     "Up to 150 active clients",
     "CRM, contacts & sales",
     "Projects & helpdesk",
     "Appointments & scheduling",
     "Knowledge base & e-learning",
     "Live chat",
     "Workflow automation"
   ]'::jsonb, true, 3)
on conflict (code) do update set
  display_name = excluded.display_name,
  monthly_price_cents = excluded.monthly_price_cents,
  annual_price_cents  = excluded.annual_price_cents,
  max_capabilities = excluded.max_capabilities,
  max_active_clients_per_capability = excluded.max_active_clients_per_capability,
  features = excluded.features,
  is_public = excluded.is_public,
  display_order = excluded.display_order,
  updated_at = now();

update public.subscription_plans set
  display_name = 'Enterprise',
  monthly_price_cents = 149900,
  annual_price_cents  = null,            -- custom agreement
  max_capabilities = null,
  max_active_clients_per_capability = null,
  is_public = true,
  display_order = 4,
  features = '[
    "Everything in Business",
    "Unlimited care segments",
    "Unlimited active clients",
    "AI onboarding included",
    "Payroll & auditor portal",
    "SSO & SAML",
    "Multi-site governance",
    "99.9% SLA",
    "Dedicated CSM",
    "Migration assistance included"
  ]'::jsonb,
  updated_at = now()
where code = 'enterprise';

-- Retire Multi-Segment: de-list rather than delete, so its Stripe price ids and any historical
-- reference remain resolvable.
update public.subscription_plans set
  is_public = false,
  display_order = 99,
  updated_at = now()
where code = 'multi_segment';

comment on column public.subscription_plans.max_active_clients_per_capability is
  'Active-client cap. NOTE the column name says per-capability, but the published pricing states a flat per-tenant figure (30/90/150) — nothing currently enforces this column, so it is documentation until a gate is built. Decide which reading applies before enforcing it.';

-- ---------------------------------------------------------------------------
-- 3. Entitlements: the module set per tier
-- ---------------------------------------------------------------------------
create or replace function public.plan_default_modules(_plan text)
returns text[] language sql immutable as $$
  SELECT CASE _plan
    WHEN 'free' THEN ARRAY[
      'dashboard','settings','app-store','admin','install',
      'client-management','worker-portal','discuss','documents'
    ]
    -- Starter (12): deliver care, stay compliant, get paid.
    WHEN 'starter' THEN ARRAY[
      'dashboard','settings','app-store','admin','install',
      'client-management','worker-portal','manager-dashboard','family-portal',
      'compliance-docs','planning','timesheets','attendances','time-off',
      'finance','documents','discuss'
    ]
    -- Growth (19): Starter + workforce & operations.
    WHEN 'professional' THEN ARRAY[
      'dashboard','settings','app-store','admin','install',
      'client-management','worker-portal','manager-dashboard','family-portal',
      'compliance-docs','planning','timesheets','attendances','time-off',
      'finance','documents','discuss',
      'hr','recruitment','onboarding-approvals','fleet','expenses','reporting','communications'
    ]
    -- Business (29): Growth + commercial, service desk, learning, automation.
    WHEN 'business' THEN ARRAY[
      'dashboard','settings','app-store','admin','install',
      'client-management','worker-portal','manager-dashboard','family-portal',
      'compliance-docs','planning','timesheets','attendances','time-off',
      'finance','documents','discuss',
      'hr','recruitment','onboarding-approvals','fleet','expenses','reporting','communications',
      'crm','contacts','sales','projects','helpdesk','appointments','knowledge',
      'elearning','live-chat','workflows'
    ]
    -- Enterprise (46): Business + every premium add-on.
    WHEN 'enterprise' THEN ARRAY[
      'dashboard','settings','app-store','admin','install',
      'client-management','worker-portal','manager-dashboard','family-portal',
      'compliance-docs','planning','timesheets','attendances','time-off',
      'finance','documents','discuss',
      'hr','recruitment','onboarding-approvals','fleet','expenses','reporting','communications',
      'crm','contacts','sales','projects','helpdesk','appointments','knowledge',
      'elearning','live-chat','workflows',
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

-- Cap counts NON-platform modules (free = 4 == what FREE_MODULES grants). Business and Enterprise
-- already hold every module their entitlement allows, so a numeric cap adds nothing — the
-- entitlement check in tenant_modules RLS is what actually blocks anything beyond the plan.
create or replace function public.plan_max_modules(_plan text)
returns integer language sql immutable as $$
  SELECT CASE _plan
    WHEN 'starter'      THEN 12
    WHEN 'professional' THEN 19
    WHEN 'business'     THEN -1
    WHEN 'enterprise'   THEN -1
    ELSE 4
  END;
$$;

alter function public.plan_default_modules(text) set search_path = public;
alter function public.plan_max_modules(text) set search_path = public;

-- ---------------------------------------------------------------------------
-- 4. Platform-staff plan setter must accept the new tier
-- ---------------------------------------------------------------------------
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
  if _plan not in ('free','starter','professional','business','enterprise') then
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

-- No tenant is migrated between tiers here. Existing 'professional' tenants keep the plan label but
-- now resolve to the 19-module Growth set instead of 29; the sync trigger only ever ADDS rows
-- (ON CONFLICT DO NOTHING) and never disables one, so no tenant loses access to a module it already
-- has enabled. Moving anyone onto 'business' is a commercial decision, not a migration.

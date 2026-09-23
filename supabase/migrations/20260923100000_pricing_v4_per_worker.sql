-- Pricing v4 — PER-WORKER billing.
--
-- Decision: 2026-09-23 (operator), closing handoff §7 open item 1 ("per-worker vs
-- per-active-participant"). Price points are the operator's 2 Sep 2026 README sheet.
--
--   Starter     A$7  / worker / month    A$70  / worker / year
--   Growth      A$12 / worker / month    A$120 / worker / year
--   Business    A$18 / worker / month    A$180 / worker / year
--   Enterprise  contact sales — no public price
--
--   * Minimum 5 billable workers on every self-serve tier (quantity = max(5, workers)).
--   * Unlimited active clients / participants on every tier — the cap column is cleared.
--   * Annual stays exactly 10 × monthly (two months free): CI rule E15 is unchanged.
--   * A BILLABLE WORKER = an active, non-deleted, non-demo public.employees row in the tenant.
--     Office admins with no employee record are not billed. Revisitable, but change it in
--     tenant_billable_seats() only — checkout, the webhook and the UI all read that function.
--   * The module ladder (12/20/30/47, strictly nested) is UNCHANGED. Tier placement of
--     individual modules stays a separate product call.
--
-- STRIPE. The stripe_price_* ids on file are the FLAT-tier products (A$299 / A$549 / A$899 …).
-- Under per-worker checkout the line item carries quantity = workers, so those ids would bill
-- 5 × A$299 on day one. They are cleared here on purpose: stripe-checkout answers
-- plan_not_purchasable until per-worker prices exist and are written back (runbook 5.3).

alter table public.subscription_plans
  add column if not exists billing_unit text not null default 'tenant',
  add column if not exists min_seats    integer not null default 1;

alter table public.subscription_plans drop constraint if exists subscription_plans_billing_unit_check;
alter table public.subscription_plans
  add constraint subscription_plans_billing_unit_check
  check (billing_unit in ('tenant', 'worker') and min_seats >= 1);

comment on column public.subscription_plans.billing_unit is
  'tenant = one flat price per tenant; worker = price is per billable worker (see tenant_billable_seats)';
comment on column public.subscription_plans.min_seats is
  'Minimum billable quantity per subscription when billing_unit = worker';

-- ---------------------------------------------------------------------------
-- The public tiers
-- ---------------------------------------------------------------------------
update public.subscription_plans set
  display_name = 'Starter',
  billing_unit = 'worker',
  min_seats = 5,
  monthly_price_cents = 700,
  annual_price_cents  = 7000,
  max_capabilities = 2,
  max_active_clients_per_capability = null,
  stripe_price_monthly_id = null,
  stripe_price_annual_id  = null,
  is_public = true,
  display_order = 1,
  features = '[
    "Unlimited active clients",
    "2 care segments",
    "Minimum 5 workers",
    "Care delivery & rostering",
    "Compliance docs",
    "In-platform claiming",
    "Family & manager portals",
    "AI form generation",
    "AI onboarding (fair-use)",
    "Connect your own AI (MCP) — free",
    "Email support"
  ]'::jsonb,
  updated_at = now()
where code = 'starter';

update public.subscription_plans set
  display_name = 'Growth',
  billing_unit = 'worker',
  min_seats = 5,
  monthly_price_cents = 1200,
  annual_price_cents  = 12000,
  max_capabilities = 2,
  max_active_clients_per_capability = null,
  stripe_price_monthly_id = null,
  stripe_price_annual_id  = null,
  is_public = true,
  display_order = 2,
  features = '[
    "Everything in Starter",
    "Unlimited active clients",
    "HR & recruitment",
    "Worker onboarding approvals",
    "Expenses & reimbursements",
    "Advanced reporting",
    "NDIS funding periods",
    "Bulk communications",
    "Fleet management",
    "E-signature (U-Sign)",
    "Priority email + chat"
  ]'::jsonb,
  updated_at = now()
where code = 'professional';

update public.subscription_plans set
  display_name = 'Business',
  billing_unit = 'worker',
  min_seats = 5,
  monthly_price_cents = 1800,
  annual_price_cents  = 18000,
  max_capabilities = 2,
  max_active_clients_per_capability = null,
  stripe_price_monthly_id = null,
  stripe_price_annual_id  = null,
  is_public = true,
  display_order = 3,
  features = '[
    "Everything in Growth",
    "Unlimited active clients",
    "CRM, contacts & sales",
    "Projects & helpdesk",
    "Appointments & scheduling",
    "Knowledge base & e-learning",
    "Live chat",
    "Workflow automation",
    "Multi-site & group reporting"
  ]'::jsonb,
  updated_at = now()
where code = 'business';

-- Enterprise is contact-sales: volume per-worker pricing agreed per contract, no public price.
update public.subscription_plans set
  display_name = 'Enterprise',
  billing_unit = 'worker',
  min_seats = 5,
  monthly_price_cents = null,
  annual_price_cents  = null,
  max_capabilities = null,
  max_active_clients_per_capability = null,
  stripe_price_monthly_id = null,
  stripe_price_annual_id  = null,
  is_public = true,
  display_order = 4,
  features = '[
    "Everything in Business",
    "Unlimited care segments",
    "Volume per-worker pricing",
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

-- The retired multi_segment row keeps its flat pricing and stays de-listed (E16).

-- ---------------------------------------------------------------------------
-- Seats on the subscription row: the last quantity synced to Stripe, for the settings page.
-- ---------------------------------------------------------------------------
alter table public.subscriptions
  add column if not exists seats           integer,
  add column if not exists seats_synced_at timestamptz;

-- ---------------------------------------------------------------------------
-- The one definition of a billable worker. SECURITY INVOKER on purpose: a tenant admin calling
-- it from the client sees only their own tenant through employees RLS, and the definer surface
-- stays at its pinned size. Edge functions call it with the service role.
-- ---------------------------------------------------------------------------
create or replace function public.tenant_billable_seats(_tenant_id uuid)
returns integer
language sql
stable
set search_path = public
as $$
  select count(*)::integer
    from public.employees e
   where e.tenant_id = _tenant_id
     and e.is_active
     and e.deleted_at is null
     and coalesce(e.is_demo_data, false) = false;
$$;

comment on function public.tenant_billable_seats(uuid) is
  'Billable workers for per-worker plans: active, non-deleted, non-demo employees in the tenant. Checkout bills max(min_seats, this).';

revoke all on function public.tenant_billable_seats(uuid) from public, anon;
grant execute on function public.tenant_billable_seats(uuid) to authenticated, service_role;

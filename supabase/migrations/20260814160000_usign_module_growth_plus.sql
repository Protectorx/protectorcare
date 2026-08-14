-- Register U-Sign (e-signature) as a first-class module, entitled Growth and above.
--
-- WHY THIS EXISTS
-- U-Sign was already built end to end — 7 edge functions (usign-send / -session / -sign / -seal /
-- -verify / -decline / -provision-key), 5 RLS'd tables, a prepare UI with PDF field placement, and a
-- public token signer at /sign/:token — but it was never registered as a module. Consequences:
--   * No App Store card and no sidebar link, because both are driven by MODULE_REGISTRY. The page
--     was reachable only by typing /esign, so nobody found it.
--   * Its route was entitlement-gated on `documents`, which is in the FREE module set — meaning
--     cryptographically sealed e-signature with an audit trail was available on every tier,
--     including unpaid workspaces.
--
-- Operator ruling (2026-08-14): entitle it Growth+ and take it off `documents`.
--
-- COUNT IMPACT: adding a module raises the billable counts. Growth 19 → 20, Business 29 → 30,
-- Enterprise 46 → 47. Starter stays 12 (it does NOT get U-Sign). The published pricing sheet and
-- the regression assertions are updated to match, because leaving them at 19/29/46 while granting
-- one more module is exactly the kind of quietly-false pricing claim this work has been removing.

-- ---------------------------------------------------------------------------
-- 1. Entitlements — usign joins Growth and cascades upward
-- ---------------------------------------------------------------------------
create or replace function public.plan_default_modules(_plan text)
returns text[] language sql immutable as $$
  SELECT CASE _plan
    WHEN 'free' THEN ARRAY[
      'dashboard','settings','app-store','admin','install',
      'client-management','worker-portal','discuss','documents'
    ]
    -- Starter (12) — deliberately WITHOUT usign.
    WHEN 'starter' THEN ARRAY[
      'dashboard','settings','app-store','admin','install',
      'client-management','worker-portal','manager-dashboard','family-portal',
      'compliance-docs','planning','timesheets','attendances','time-off',
      'finance','documents','discuss'
    ]
    -- Growth (20) — Starter + workforce & operations + U-Sign.
    WHEN 'professional' THEN ARRAY[
      'dashboard','settings','app-store','admin','install',
      'client-management','worker-portal','manager-dashboard','family-portal',
      'compliance-docs','planning','timesheets','attendances','time-off',
      'finance','documents','discuss',
      'hr','recruitment','onboarding-approvals','fleet','expenses','reporting','communications',
      'usign'
    ]
    -- Business (30).
    WHEN 'business' THEN ARRAY[
      'dashboard','settings','app-store','admin','install',
      'client-management','worker-portal','manager-dashboard','family-portal',
      'compliance-docs','planning','timesheets','attendances','time-off',
      'finance','documents','discuss',
      'hr','recruitment','onboarding-approvals','fleet','expenses','reporting','communications',
      'usign',
      'crm','contacts','sales','projects','helpdesk','appointments','knowledge',
      'elearning','live-chat','workflows'
    ]
    -- Enterprise (47).
    WHEN 'enterprise' THEN ARRAY[
      'dashboard','settings','app-store','admin','install',
      'client-management','worker-portal','manager-dashboard','family-portal',
      'compliance-docs','planning','timesheets','attendances','time-off',
      'finance','documents','discuss',
      'hr','recruitment','onboarding-approvals','fleet','expenses','reporting','communications',
      'usign',
      'crm','contacts','sales','projects','helpdesk','appointments','knowledge',
      'elearning','live-chat','workflows',
      'payroll','auditor-portal','field-service',
      'ai','agents','sales-agent',
      'subscriptions','appraisals','referrals','purchase','inventory',
      'approvals','marketing-automation','sms-marketing','social-marketing',
      'enterprise','data-migration'
    ]
    ELSE ARRAY[
      'dashboard','settings','app-store','admin','install',
      'client-management','worker-portal','discuss','documents'
    ]
  END;
$$;

create or replace function public.plan_max_modules(_plan text)
returns integer language sql immutable as $$
  SELECT CASE _plan
    WHEN 'starter'      THEN 12
    WHEN 'professional' THEN 20   -- +1 for usign
    WHEN 'business'     THEN -1
    WHEN 'enterprise'   THEN -1
    ELSE 4
  END;
$$;

alter function public.plan_default_modules(text) set search_path = public;
alter function public.plan_max_modules(text) set search_path = public;

-- ---------------------------------------------------------------------------
-- 2. Sell it — the Growth feature list should say so
-- ---------------------------------------------------------------------------
update public.subscription_plans
   set features = '[
         "Everything in Starter",
         "Up to 90 active clients",
         "HR & recruitment",
         "Worker onboarding approvals",
         "Expenses & reimbursements",
         "Advanced reporting",
         "Bulk communications",
         "Fleet management",
         "E-signature (U-Sign)",
         "Priority email + chat"
       ]'::jsonb,
       updated_at = now()
 where code = 'professional';

-- ---------------------------------------------------------------------------
-- 3. Backfill: existing Growth+ tenants must actually receive it
-- ---------------------------------------------------------------------------
-- trg_tenant_plan_sync_modules only fires on a PLAN CHANGE, so tenants already sitting on
-- professional/business/enterprise would never get the new row and the module would stay invisible
-- to them. Non-destructive: INSERT ... ON CONFLICT DO NOTHING only ADDS, and never flips an existing
-- is_enabled, so a tenant that deliberately disabled it keeps it disabled.
insert into public.tenant_modules (tenant_id, module_id, is_enabled)
select t.id, 'usign', true
  from public.tenants t
 where t.plan::text in ('professional','business','enterprise')
on conflict (tenant_id, module_id) do nothing;

-- Bring the stored cap in line for any tenant whose plan cap changed (professional 19 → 20).
update public.tenants
   set max_modules = public.plan_max_modules(plan::text)
 where max_modules is distinct from public.plan_max_modules(plan::text);

-- Tenants on free/starter get nothing here. Verified 2026-08-14: tenant_modules held ZERO 'usign'
-- rows before this migration (the id did not exist as a module), so there is nothing to revoke — the
-- 5 free/starter tenants that could previously open /esign did so purely through the `documents`
-- gate, and the route now demands the `usign` module instead. The tenant_modules RLS added earlier
-- the same day also prevents them enabling it themselves.

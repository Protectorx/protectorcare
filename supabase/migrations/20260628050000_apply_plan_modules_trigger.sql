-- Make a plan change re-allocate modules automatically.
--
-- Previously nothing re-allocated tenant_modules / max_modules when a tenant's
-- plan changed: SubscriptionSettings only wrote subscriptions.plan_code, and
-- Admin only wrote tenants.plan — so "upgrades" never unlocked the modules the
-- tier advertises. This makes tenants.plan the single source of truth: any
-- change to it re-syncs the module cap and the enabled module set, so every
-- path (Admin, the subscription UI, future billing webhooks) stays correct and
-- can't drift.
--
-- Module lists mirror getDefaultModulesForPlan() in src/lib/module-tiers.ts and
-- PLAN_DEFAULTS in supabase/functions/atomic-onboard — keep all three in sync.

-- Canonical per-plan module set (care taxonomy).
CREATE OR REPLACE FUNCTION public.plan_default_modules(_plan text)
RETURNS text[] LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE _plan
    WHEN 'free' THEN ARRAY[
      'dashboard','settings','app-store','admin','install',
      'client-management','worker-portal','discuss','documents'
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

-- Module cap per plan (-1 = unlimited). Mirrors TIER_CONFIGS.maxModules.
CREATE OR REPLACE FUNCTION public.plan_max_modules(_plan text)
RETURNS integer LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE _plan WHEN 'professional' THEN -1 WHEN 'enterprise' THEN -1 ELSE 4 END;
$$;

-- BEFORE: stamp the correct cap onto the row in-place (no extra write, so it
-- can't re-fire this trigger).
CREATE OR REPLACE FUNCTION public.tenant_plan_set_cap()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- tenants.plan is the subscription_plan enum; cast to the text-param helper.
  IF NEW.plan IS DISTINCT FROM OLD.plan THEN
    NEW.max_modules := public.plan_max_modules(NEW.plan::text);
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_tenant_plan_set_cap ON public.tenants;
CREATE TRIGGER trg_tenant_plan_set_cap
  BEFORE UPDATE OF plan ON public.tenants
  FOR EACH ROW EXECUTE FUNCTION public.tenant_plan_set_cap();

-- AFTER: enable the new plan's modules. SECURITY DEFINER so the sync works for
-- any caller authorised to change the plan (company_admin via the UI,
-- platform_admin via Admin, service-role webhooks) regardless of their direct
-- grants on tenant_modules.
--
-- Additive by design: it ENABLES the tier's modules and never disables others,
-- so a downgrade won't silently strip a purchased add-on. (Premium modules are
-- still gated at read time by canAccessPremium when the plan no longer
-- qualifies.) A strict downgrade that disables out-of-tier modules is a
-- separate decision.
CREATE OR REPLACE FUNCTION public.tenant_plan_sync_modules()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.plan IS DISTINCT FROM OLD.plan THEN
    INSERT INTO public.tenant_modules (tenant_id, module_id, is_enabled)
    SELECT NEW.id, m, true
    FROM (SELECT DISTINCT unnest(public.plan_default_modules(NEW.plan::text)) AS m) d
    ON CONFLICT (tenant_id, module_id) DO UPDATE SET is_enabled = true;
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_tenant_plan_sync_modules ON public.tenants;
CREATE TRIGGER trg_tenant_plan_sync_modules
  AFTER UPDATE OF plan ON public.tenants
  FOR EACH ROW EXECUTE FUNCTION public.tenant_plan_sync_modules();

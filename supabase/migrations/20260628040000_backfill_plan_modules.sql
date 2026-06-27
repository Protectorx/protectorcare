-- Backfill existing tenants to the modules their plan actually advertises.
--
-- atomic-onboard previously provisioned tenants from a stale generic module
-- list (crm/finance/hr/inventory/api-keys/...) that did NOT match
-- getDefaultModulesForPlan() in src/lib/module-tiers.ts — the set the pricing
-- matrix advertises and the in-app gating (useTenantModules) enforces. Result:
-- signed-up tenants were missing their advertised care modules
-- (client-management, worker-portal, family-portal, compliance-docs, ...), and
-- paid tiers were left capped at the wrong max_modules. The function is fixed
-- going forward; this repairs tenants already provisioned.
--
-- Non-destructive: INSERT ... ON CONFLICT DO NOTHING only ADDS missing module
-- rows. It never flips an existing is_enabled, so a tenant that deliberately
-- disabled a module keeps it disabled. Orphaned generic rows from the old
-- defaults (e.g. api-keys/webhooks/monitoring) are intentionally left in place;
-- pruning them is a separate, riskier decision.

WITH plan_modules(plan, module_id) AS (
  VALUES
    -- free = PLATFORM_MODULES + FREE_MODULES
    ('free','dashboard'),('free','settings'),('free','app-store'),('free','admin'),('free','install'),
    ('free','client-management'),('free','worker-portal'),('free','discuss'),('free','documents'),

    -- professional = PLATFORM_MODULES + PROFESSIONAL_MODULES
    ('professional','dashboard'),('professional','settings'),('professional','app-store'),('professional','admin'),('professional','install'),
    ('professional','client-management'),('professional','worker-portal'),('professional','manager-dashboard'),('professional','family-portal'),
    ('professional','compliance-docs'),('professional','planning'),('professional','timesheets'),('professional','attendances'),('professional','time-off'),
    ('professional','hr'),('professional','recruitment'),('professional','onboarding-approvals'),('professional','fleet'),
    ('professional','finance'),('professional','expenses'),('professional','documents'),('professional','reporting'),
    ('professional','crm'),('professional','contacts'),('professional','sales'),
    ('professional','projects'),('professional','helpdesk'),('professional','appointments'),
    ('professional','communications'),('professional','discuss'),('professional','knowledge'),('professional','elearning'),('professional','live-chat'),
    ('professional','workflows'),

    -- enterprise = professional + PREMIUM_ADDON_IDS
    ('enterprise','dashboard'),('enterprise','settings'),('enterprise','app-store'),('enterprise','admin'),('enterprise','install'),
    ('enterprise','client-management'),('enterprise','worker-portal'),('enterprise','manager-dashboard'),('enterprise','family-portal'),
    ('enterprise','compliance-docs'),('enterprise','planning'),('enterprise','timesheets'),('enterprise','attendances'),('enterprise','time-off'),
    ('enterprise','hr'),('enterprise','recruitment'),('enterprise','onboarding-approvals'),('enterprise','fleet'),
    ('enterprise','finance'),('enterprise','expenses'),('enterprise','documents'),('enterprise','reporting'),
    ('enterprise','crm'),('enterprise','contacts'),('enterprise','sales'),
    ('enterprise','projects'),('enterprise','helpdesk'),('enterprise','appointments'),
    ('enterprise','communications'),('enterprise','discuss'),('enterprise','knowledge'),('enterprise','elearning'),('enterprise','live-chat'),
    ('enterprise','workflows'),
    ('enterprise','payroll'),('enterprise','auditor-portal'),('enterprise','field-service'),
    ('enterprise','ai'),('enterprise','agents'),('enterprise','sales-agent'),
    ('enterprise','subscriptions'),('enterprise','appraisals'),('enterprise','referrals'),('enterprise','purchase'),('enterprise','inventory'),
    ('enterprise','approvals'),('enterprise','marketing-automation'),('enterprise','sms-marketing'),('enterprise','social-marketing'),
    ('enterprise','enterprise'),('enterprise','data-migration')
)
-- tenants.plan is the subscription_plan enum, so cast to text to compare with
-- the text plan keys above.
INSERT INTO public.tenant_modules (tenant_id, module_id, is_enabled)
SELECT t.id, pm.module_id, true
FROM public.tenants t
JOIN plan_modules pm ON pm.plan = t.plan::text
ON CONFLICT (tenant_id, module_id) DO NOTHING;

-- Correct the module cap for paid tiers. The 20260604120000 migration set the
-- column default to 4 but explicitly did not backfill existing rows, so paid
-- tenants provisioned before the fix may still be capped (e.g. at 3 or 4).
UPDATE public.tenants
  SET max_modules = -1
  WHERE plan::text IN ('professional', 'enterprise') AND max_modules <> -1;

UPDATE public.tenants
  SET max_modules = 4
  WHERE plan::text = 'free' AND max_modules IS DISTINCT FROM 4;

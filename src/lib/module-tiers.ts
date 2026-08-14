// Entitlement tiers, mirroring the public.subscription_plan enum. NOTE these are ENTITLEMENT
// tiers, not billing codes: subscription_plans sells four codes
// (starter / professional / multi_segment / enterprise) and multi_segment maps onto the same
// modules as professional, differing only in how many care segments it may enable. The
// billing-code → entitlement-tier bridge lives in supabase/functions/payments-webhook (paid) and
// supabase/functions/atomic-onboard (signup).
export type PlanTier = "free" | "starter" | "professional" | "enterprise";

export interface TierConfig {
  name: string;
  price: string;
  period: string;
  description: string;
  maxModules: number;
  features: string[];
  highlighted?: boolean;
  ctaLabel: string;
  ctaLink: string;
}

// Platform modules always available regardless of tier
export const PLATFORM_MODULES = ["dashboard", "settings", "app-store", "admin", "install"];

// Modules included in the free (unpaid / beta) plan
export const FREE_MODULES = ["client-management", "worker-portal", "discuss", "documents"];

// Modules included in the PAID Starter tier (A$199/mo). Scoped to what Starter is advertised as
// including — "Core operations", "Compliance docs", "In-platform claiming", "Family Portal" —
// because the published ladder is capacity-based ("Everything in Starter" + more clients), not a
// module ladder. Must stay a subset of PROFESSIONAL_MODULES so that claim holds literally.
// Keep in sync with plan_default_modules('starter') in the DB and PLAN_DEFAULTS in atomic-onboard.
export const STARTER_MODULES = [
  "client-management", "worker-portal", "manager-dashboard", "family-portal",
  "compliance-docs", "planning", "timesheets", "attendances", "time-off",
  "finance", "documents", "discuss",
];

// Modules included in professional (base, before add-ons)
export const PROFESSIONAL_MODULES = [
  "client-management", "worker-portal", "manager-dashboard", "family-portal",
  "compliance-docs", "planning", "timesheets", "attendances", "time-off",
  "hr", "recruitment", "onboarding-approvals", "fleet",
  "finance", "expenses", "documents", "reporting",
  "crm", "contacts", "sales",
  "projects", "helpdesk", "appointments",
  "communications", "discuss", "knowledge", "elearning", "live-chat",
  "workflows",
];

// Premium add-ons (require professional+ or explicit purchase)
export const PREMIUM_ADDON_IDS = [
  "payroll", "auditor-portal", "field-service",
  "ai", "agents", "sales-agent",
  "subscriptions", "appraisals", "referrals", "purchase", "inventory",
  "approvals", "marketing-automation", "sms-marketing", "social-marketing",
  "elearning", "live-chat",
  "enterprise", "data-migration",
];

/** Returns true if a module requires a premium add-on */
export function isPremiumModule(moduleId: string): boolean {
  return PREMIUM_ADDON_IDS.includes(moduleId);
}

/** Minimum plan required to access premium modules */
export function canAccessPremium(plan: PlanTier): boolean {
  return plan === "professional" || plan === "enterprise";
}

export const TIER_CONFIGS: Record<PlanTier, TierConfig> = {
  free: {
    // NOT called "Starter" — Starter is the paid A$199/mo tier below. This tier previously carried
    // that name at A$0, so the in-app plan card and the public pricing page showed the same tier
    // name at two different prices.
    name: "Free",
    price: "A$0",
    period: "month",
    description: "Unpaid workspace — try client management and shift tracking before you subscribe",
    maxModules: 4,
    features: [
      "Client management & care plans",
      "Worker portal & shift check-in",
      "Team chat & documents",
      "4 active modules",
      "1 GB document storage",
      "Community support",
    ],
    ctaLabel: "Start Free",
    ctaLink: "/signup",
  },
  starter: {
    name: "Starter",
    price: "A$199",
    period: "month",
    description: "For small care teams delivering, documenting and claiming for up to 30 participants",
    maxModules: 12,
    features: [
      "1 care segment",
      "Up to 30 active clients",
      "Unlimited staff seats",
      "Client management & care plans",
      "Rostering, timesheets & attendance",
      "Compliance document library",
      "In-platform claiming",
      "Family & manager portals",
      "Email support",
    ],
    ctaLabel: "Start Trial",
    ctaLink: "/signup?plan=starter",
  },
  professional: {
    name: "Growth",
    price: "A$549",
    period: "month",
    description: "For growing care organisations needing full workforce, billing, and compliance control",
    maxModules: -1,
    highlighted: true,
    features: [
      "Unlimited users",
      "Full NDIS & HCP billing engine",
      "SCHADS Award payroll",
      "Shift rostering with geofencing",
      "Worker, family & manager portals",
      "Incident management & escalation",
      "Workflow automation",
      "Advanced reporting & analytics",
      "Compliance document library",
      "Email campaigns",
      "Priority support",
    ],
    ctaLabel: "Start Trial",
    ctaLink: "/signup?plan=professional",
  },
  enterprise: {
    name: "Enterprise",
    price: "From A$1,999",
    period: "month",
    description: "For large care organisations with complex compliance, multi-site, and SSO requirements",
    maxModules: -1,
    features: [
      "Everything in Growth",
      "SSO & SAML integration",
      "IP allowlists",
      "Custom data retention policies",
      "Dedicated account manager",
      "SLA guarantee",
      "Custom integrations",
      "On-premise data options",
      "NDIS audit support",
    ],
    ctaLabel: "Contact Sales",
    ctaLink: "/signup?plan=enterprise",
  },
};

export function getDefaultModulesForPlan(plan: PlanTier): string[] {
  switch (plan) {
    case "free":
      return [...PLATFORM_MODULES, ...FREE_MODULES];
    case "starter":
      return [...PLATFORM_MODULES, ...STARTER_MODULES];
    case "professional":
      return [...PLATFORM_MODULES, ...PROFESSIONAL_MODULES];
    case "enterprise":
      return [...PLATFORM_MODULES, ...PROFESSIONAL_MODULES, ...PREMIUM_ADDON_IDS];
    default:
      return [...PLATFORM_MODULES, ...FREE_MODULES];
  }
}

export function getMaxModulesForPlan(plan: PlanTier): number {
  return TIER_CONFIGS[plan]?.maxModules ?? 4;
}

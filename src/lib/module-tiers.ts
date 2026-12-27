// Entitlement tiers, mirroring the public.subscription_plan enum. NOTE these are ENTITLEMENT
// tiers, not billing codes: subscription_plans sells starter / professional ("Growth") / business /
// enterprise, plus the RETIRED multi_segment which is de-listed but still resolvable and maps onto
// business. The billing-code → entitlement-tier bridge lives in
// supabase/functions/payments-webhook (paid) and supabase/functions/atomic-onboard (signup).
//
// Billable (non-platform) module counts: free 4, Starter 14, Growth 24, Business 36, Enterprise 53.
export type PlanTier = "free" | "starter" | "professional" | "business" | "enterprise";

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

// Modules included in the PAID Starter tier (A$9 per worker per month, min 5). Scoped to what Starter is advertised as
// including — "Core operations", "Compliance docs", "In-platform claiming", "Family Portal" —
// because the published ladder is capacity-based ("Everything in Starter" + more clients), not a
// module ladder. Must stay a subset of PROFESSIONAL_MODULES so that claim holds literally.
// Keep in sync with plan_default_modules('starter') in the DB and PLAN_DEFAULTS in atomic-onboard.
export const STARTER_MODULES = [
  "client-management", "worker-portal", "manager-dashboard", "family-portal",
  "compliance-docs", "planning", "timesheets", "attendances", "time-off",
  "finance", "documents", "discuss",
  // AI form generation — Starter per the pricing proposal.
  "ai-forms",
  // Bring-your-own-AI is free and is the differentiator, so it is entitled from the cheapest PAID
  // tier up — not on `free`, which is an unpaid trial workspace.
  "mcp",
];

// Growth (23) = Starter + workforce & operations + U-Sign. `professional` is the billing code;
// "Growth" is the display name. Pricing v3 SHRANK this set from 29 — the 10 commercial/service-desk/
// learning/automation modules it used to carry moved up to the new Business tier.
export const PROFESSIONAL_MODULES = [
  ...STARTER_MODULES,
  "hr", "recruitment", "onboarding-approvals", "fleet", "expenses", "reporting", "communications",
  // NDIS funding tranches — Growth+ per the pricing proposal.
  "funding-periods",
  // SIL homes + roster of care — Growth+ (registration group 0138 operators).
  "sil-homes",
  // U-Sign (e-signature). Growth+ per the operator ruling — it used to be entitled via `documents`,
  // which is in the FREE set, so every tier including Free had sealed e-signature.
  "usign",
];

// Business (35) = Growth + commercial, service desk, learning, automation. Apart from U-Sign this
// is exactly what Growth included before pricing v3.
export const BUSINESS_MODULES = [
  ...PROFESSIONAL_MODULES,
  "crm", "contacts", "sales", "projects", "helpdesk", "appointments", "knowledge",
  "elearning", "live-chat", "workflows",
  // Multi-site is an established-provider concern, so it lands here rather than in Starter. The
  // proposed per-worker ladder puts it in Starter — revisit once that pricing decision is settled.
  "locations",
  // Cross-organisation grouping is even less a solo-provider concern than multi-site.
  "franchise",
];

// Premium add-ons — Enterprise only (17). `elearning` and `live-chat` used to be listed here AND in
// the professional set, which made isPremiumModule() lie about them; Business grants both, so they
// live there now. Business (30) + these (17) = the Enterprise count of 47.
export const PREMIUM_ADDON_IDS = [
  "payroll", "auditor-portal", "field-service",
  "ai", "agents", "sales-agent",
  "subscriptions", "appraisals", "referrals", "purchase", "inventory",
  "approvals", "marketing-automation", "sms-marketing", "social-marketing",
  "enterprise", "data-migration",
];

/** Returns true if a module requires a premium add-on */
export function isPremiumModule(moduleId: string): boolean {
  return PREMIUM_ADDON_IDS.includes(moduleId);
}

/** Premium add-ons are Enterprise-only under pricing v3. */
export function canAccessPremium(plan: PlanTier): boolean {
  return plan === "enterprise";
}

export const TIER_CONFIGS: Record<PlanTier, TierConfig> = {
  free: {
    // NOT called "Starter" — Starter is the paid A$9/worker/mo tier below. This tier previously carried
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
      // Team Chat (discuss) is a coming-soon placeholder, so it is not advertised as included.
      "Documents",
      "4 active modules",
      "1 GB document storage",
      "Community support",
    ],
    ctaLabel: "Start Free",
    ctaLink: "/signup",
  },
  starter: {
    name: "Starter",
    // Pricing v4 (2026-09-23): per worker, minimum 5 billable workers, unlimited clients.
    price: "A$9",
    period: "worker / month",
    description: "For small care teams delivering, documenting and claiming — minimum 5 workers",
    maxModules: 14,
    features: [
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
      "Email support",
    ],
    ctaLabel: "Start free trial",
    ctaLink: "/signup?plan=starter",
  },
  professional: {
    name: "Growth",
    price: "A$15",
    period: "worker / month",
    description: "For growing providers hiring, reporting and scaling their roster",
    // 24 since the SIL Homes & Roster of Care module joined Growth+ (handoff program, Sep 2026).
    maxModules: 24,
    highlighted: true,
    features: [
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
      "Priority email + chat",
    ],
    ctaLabel: "Start free trial",
    ctaLink: "/signup?plan=professional",
  },
  business: {
    name: "Business",
    price: "A$22",
    period: "worker / month",
    description: "For established providers running the full commercial operation",
    maxModules: -1,
    features: [
      "Everything in Growth",
      "Unlimited active clients",
      "CRM, contacts & sales",
      // Helpdesk and Knowledge Base are coming-soon placeholders — not advertised until they ship.
      // Keep in sync with subscription_plans.features (migration 20260929080000_honest_ui).
      "Projects",
      "Appointments & scheduling",
      "Worker training (e-learning)",
      "Live chat",
      "Workflow automation",
      "Multi-site & group reporting",
    ],
    ctaLabel: "Start free trial",
    ctaLink: "/signup?plan=business",
  },
  enterprise: {
    name: "Enterprise",
    price: "Custom",
    period: "volume per-worker pricing",
    description: "For multi-site groups with governance, SSO and unlimited scale",
    maxModules: -1,
    features: [
      "Everything in Business",
      "Unlimited care segments",
      "Volume per-worker pricing",
      "AI onboarding included",
      "Payroll & auditor portal",
      "SSO & SAML",
      "Multi-site governance",
      "99.9% SLA",
      "Dedicated CSM",
      "Migration assistance included",
    ],
    ctaLabel: "Contact sales",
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
    case "business":
      return [...PLATFORM_MODULES, ...BUSINESS_MODULES];
    case "enterprise":
      return [...PLATFORM_MODULES, ...BUSINESS_MODULES, ...PREMIUM_ADDON_IDS];
    default:
      return [...PLATFORM_MODULES, ...FREE_MODULES];
  }
}

export function getMaxModulesForPlan(plan: PlanTier): number {
  return TIER_CONFIGS[plan]?.maxModules ?? 4;
}

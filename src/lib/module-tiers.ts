export type PlanTier = "free" | "professional" | "enterprise";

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

// Modules included in the free starter plan
export const FREE_MODULES = ["client-management", "worker-portal", "discuss", "documents"];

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
    name: "Starter",
    price: "A$0",
    period: "month",
    description: "For small care teams getting started with client management and shift tracking",
    maxModules: 4,
    features: [
      "Up to 5 users",
      "Client management & care plans",
      "Worker portal & shift check-in",
      "Team chat & documents",
      "Basic compliance tracking",
      "4 active modules",
      "1 GB document storage",
      "Community support",
    ],
    ctaLabel: "Start Free",
    ctaLink: "/signup",
  },
  professional: {
    name: "Professional",
    price: "A$49",
    period: "user/month",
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
    price: "Contact us",
    period: "",
    description: "For large care organisations with complex compliance, multi-site, and SSO requirements",
    maxModules: -1,
    features: [
      "Everything in Professional",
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

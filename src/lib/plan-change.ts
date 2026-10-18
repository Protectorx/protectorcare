// Plan switching for a tenant — Desktop design → Tenant Admin → Apps & modules (plan cards,
// plan detail, upgrade/downgrade confirmation). Pure: the prices come from subscription_plans,
// the module sets from module-tiers (mirrors plan_default_modules() in the DB), and the switch
// itself is server-side (trial-set-plan in trial, billing/change-plan once a Stripe
// subscription exists, Stripe Checkout otherwise).
import { getDefaultModulesForPlan, PLATFORM_MODULES, type PlanTier } from "./module-tiers";
import { MODULE_REGISTRY, CATEGORY_LABELS, type ERPModule } from "./modules";
import { estimateBillCents, type PlanCode, type SubscriptionPlanRow, type BillingCycle } from "./plan-schemas";

/** Billing code → entitlement tier. Mirrors tenantPlanForCode() in payments-webhook. */
export function tierForCode(code: PlanCode | string | null | undefined): PlanTier {
  switch (code) {
    case "starter": return "starter";
    case "professional": return "professional";
    case "business":
    case "multi_segment": return "business";
    case "enterprise": return "enterprise";
    default: return "free";
  }
}

const RANK: Record<PlanTier, number> = { free: 0, starter: 1, professional: 2, business: 3, enterprise: 4 };
export const tierRank = (t: PlanTier) => RANK[t];

export type SwitchDirection = "current" | "upgrade" | "downgrade" | "sales";

export function switchDirection(from: PlanCode | string | null | undefined, to: PlanCode): SwitchDirection {
  if (from === to) return "current";
  if (to === "enterprise") return "sales";
  return tierRank(tierForCode(to)) > tierRank(tierForCode(from)) ? "upgrade" : "downgrade";
}

/** Billable modules a tier entitles (platform modules excluded — every plan has them). */
export function tierModules(tier: PlanTier): string[] {
  return [...new Set(getDefaultModulesForPlan(tier))].filter((id) => !PLATFORM_MODULES.includes(id));
}

const byId = new Map(MODULE_REGISTRY.map((m) => [m.id, m]));
const moduleName = (id: string) => byId.get(id)?.name ?? id;

export interface ModuleDiff { gained: string[]; lost: string[] }

/** Module names gained/lost moving between tiers, in registry order. */
export function moduleDiff(from: PlanTier, to: PlanTier): ModuleDiff {
  const a = new Set(tierModules(from));
  const b = new Set(tierModules(to));
  const order = (ids: string[]) =>
    ids.sort((x, y) => MODULE_REGISTRY.findIndex((m) => m.id === x) - MODULE_REGISTRY.findIndex((m) => m.id === y)).map(moduleName);
  return { gained: order([...b].filter((id) => !a.has(id))), lost: order([...a].filter((id) => !b.has(id))) };
}

/** Modules first entitled at this tier (the "plus:" line on a plan card). */
export function newAtTier(tier: PlanTier): string[] {
  const prev = (Object.keys(RANK) as PlanTier[]).find((t) => RANK[t] === RANK[tier] - 1);
  // Starter's card lists everything it includes; free is not sold.
  if (!prev || prev === "free") return tierModules(tier).map(moduleName);
  return moduleDiff(prev, tier).gained;
}

export interface ModuleGroup { category: string; modules: ERPModule[] }

/** A tier's modules grouped by catalogue category, for the plan detail view. */
export function groupedTierModules(tier: PlanTier): ModuleGroup[] {
  const ids = new Set(tierModules(tier));
  return (Object.keys(CATEGORY_LABELS) as Array<keyof typeof CATEGORY_LABELS>)
    .map((c) => ({ category: CATEGORY_LABELS[c], modules: MODULE_REGISTRY.filter((m) => m.category === c && ids.has(m.id)) }))
    .filter((g) => g.modules.length > 0);
}

export interface SwitchQuote {
  direction: SwitchDirection;
  /** Per-worker (or flat) unit price for the cycle, cents. */
  fromUnitCents: number | null;
  toUnitCents: number | null;
  fromBillCents: number | null;
  toBillCents: number | null;
  diff: ModuleDiff;
}

export function quoteSwitch(
  from: SubscriptionPlanRow | undefined,
  to: SubscriptionPlanRow,
  workers: number,
  cycle: BillingCycle,
): SwitchQuote {
  const unit = (p?: SubscriptionPlanRow) => (p ? (cycle === "annual" ? p.annual_price_cents : p.monthly_price_cents) : null);
  return {
    direction: switchDirection(from?.code, to.code),
    fromUnitCents: unit(from),
    toUnitCents: unit(to),
    fromBillCents: from ? estimateBillCents(from, workers, cycle) : null,
    toBillCents: estimateBillCents(to, workers, cycle),
    diff: moduleDiff(tierForCode(from?.code), tierForCode(to.code)),
  };
}

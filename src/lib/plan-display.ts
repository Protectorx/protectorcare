import type { SubscriptionPlanRow } from "@/lib/plan-schemas";
import { TIER_CONFIGS, type PlanTier } from "@/lib/module-tiers";

/**
 * Plan copy shown to users comes from the live plan table (subscription_plans), never from
 * hard-coded strings. Audit 2026-09: the landing page said "From $149/mo" while the pricing page
 * said A$7/worker (min 5), and Settings showed "Up to 5 participants" to paying Business tenants.
 */

const fmtAud = (cents: number) => {
  const dollars = cents / 100;
  return `A$${Number.isInteger(dollars) ? dollars.toFixed(0) : dollars.toFixed(2)}`;
};

export interface EntryPrice {
  perUnit: string;          // "A$7"
  unit: "worker" | "month"; // per worker per month, or flat per month
  minSeats: number;
  minMonthly: string;       // "A$35"
  planName: string;         // "Starter"
}

/** The cheapest public, self-serve monthly price — or null when there is none to show. */
export function entryPrice(plans: SubscriptionPlanRow[] | undefined | null): EntryPrice | null {
  const priced = (plans ?? []).filter((p) => p.is_public && typeof p.monthly_price_cents === "number" && p.monthly_price_cents > 0);
  if (priced.length === 0) return null;
  const minTotal = (p: SubscriptionPlanRow) =>
    (p.monthly_price_cents as number) * (p.billing_unit === "worker" ? Math.max(1, p.min_seats || 1) : 1);
  const cheapest = [...priced].sort((a, b) => minTotal(a) - minTotal(b))[0];
  const perWorker = cheapest.billing_unit === "worker";
  return {
    perUnit: fmtAud(cheapest.monthly_price_cents as number),
    unit: perWorker ? "worker" : "month",
    minSeats: perWorker ? Math.max(1, cheapest.min_seats || 1) : 1,
    minMonthly: fmtAud(minTotal(cheapest)),
    planName: cheapest.display_name,
  };
}

/** "From A$35/mo (A$7 per worker, min 5)" — or null. */
export function entryPriceLabel(plans: SubscriptionPlanRow[] | undefined | null): string | null {
  const e = entryPrice(plans);
  if (!e) return null;
  return e.unit === "worker"
    ? `From ${e.minMonthly}/mo (${e.perUnit} per worker, min ${e.minSeats})`
    : `From ${e.perUnit}/mo`;
}

/** Name and included features for the tenant's plan: the plan row when there is one, else the free tier. */
export function planDisplay(plan: string | null | undefined, plans: SubscriptionPlanRow[] | undefined | null): { name: string; features: string[]; known: boolean } {
  const code = (plan || "free").toLowerCase();
  const row = (plans ?? []).find((p) => p.code === code);
  if (row) return { name: row.display_name, features: row.features ?? [], known: true };
  const tier = TIER_CONFIGS[code as PlanTier];
  if (tier) return { name: tier.name, features: tier.features, known: true };
  return { name: code.charAt(0).toUpperCase() + code.slice(1), features: [], known: false };
}

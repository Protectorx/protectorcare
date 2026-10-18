import { z } from "zod";

// Billing codes. `professional` bills as "Growth"; `business` is the tier between Growth and
// Enterprise. `multi_segment` is RETIRED (de-listed, is_public=false) but kept in the union so
// historical rows and its Stripe price ids still parse.
export const planCodeSchema = z.enum([
  "starter",
  "professional",
  "business",
  "multi_segment",
  "enterprise",
]);
export type PlanCode = z.infer<typeof planCodeSchema>;

/**
 * Care-segment (capability) cap per billing tier. `null` = unlimited.
 * Mirrors subscription_plans.max_capabilities — keep in sync.
 */
export const CAPABILITY_LIMITS: Record<PlanCode, number | null> = {
  starter: 2,
  professional: 2,
  business: 2,
  multi_segment: 3, // retired tier, retained for legacy rows
  enterprise: null,
};

export const billingCycleSchema = z.enum(["monthly", "annual"]);
export type BillingCycle = z.infer<typeof billingCycleSchema>;

/**
 * Pricing v4 (2026-09-23): every public tier bills PER WORKER — price × max(min_seats, workers).
 * `tenant` is the legacy flat model, kept only for the retired multi_segment row.
 */
export const billingUnitSchema = z.enum(["tenant", "worker"]);
export type BillingUnit = z.infer<typeof billingUnitSchema>;

/** Self-serve tiers never bill fewer than this many workers. Mirrors subscription_plans.min_seats. */
export const MIN_BILLABLE_WORKERS = 5;

export interface SubscriptionPlanRow {
  id: string;
  code: PlanCode;
  display_name: string;
  /** Per-worker plans: price PER WORKER. Flat plans: price per tenant. null = contact sales. */
  monthly_price_cents: number | null;
  annual_price_cents: number | null;
  max_capabilities: number | null;
  max_active_clients_per_capability: number | null;
  billing_unit: BillingUnit;
  min_seats: number;
  features: string[];
  is_public: boolean;
  display_order: number;
  /** Stripe price ids (public columns). A cycle without a price id cannot be bought or switched to. */
  stripe_price_monthly_id?: string | null;
  stripe_price_annual_id?: string | null;
}

/**
 * Whether a plan can be billed on this cycle: it needs a listed price AND a Stripe price id —
 * stripe-checkout / billing/change-plan refuse the change ("plan_not_purchasable") without one.
 */
export function cycleAvailable(
  p: Pick<SubscriptionPlanRow, "monthly_price_cents" | "annual_price_cents" | "stripe_price_monthly_id" | "stripe_price_annual_id">,
  cycle: "monthly" | "annual",
): boolean {
  return cycle === "annual"
    ? p.annual_price_cents != null && !!p.stripe_price_annual_id
    : p.monthly_price_cents != null && !!p.stripe_price_monthly_id;
}

/** Format AUD cents → "$149" (no decimals when whole dollar). */
export function formatAud(cents: number | null): string {
  if (cents == null) return "Custom";
  const dollars = cents / 100;
  return dollars % 1 === 0
    ? `$${dollars.toLocaleString("en-AU")}`
    : `$${dollars.toLocaleString("en-AU", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** The quantity a per-worker subscription bills: the worker count, never below the plan minimum. */
export function billableQuantity(activeWorkers: number, minSeats: number = MIN_BILLABLE_WORKERS): number {
  const workers = Number.isFinite(activeWorkers) ? Math.max(0, Math.floor(activeWorkers)) : 0;
  const floor = Number.isFinite(minSeats) ? Math.max(1, Math.floor(minSeats)) : 1;
  return Math.max(floor, workers);
}

/**
 * What a plan costs for a tenant with `activeWorkers` billable workers, in cents, for the cycle.
 * Per-worker: unit × max(min_seats, workers). Flat: the unit price. null = contact sales.
 */
export function estimateBillCents(
  plan: Pick<SubscriptionPlanRow, "billing_unit" | "min_seats" | "monthly_price_cents" | "annual_price_cents">,
  activeWorkers: number,
  cycle: BillingCycle = "monthly",
): number | null {
  const unit = cycle === "annual" ? plan.annual_price_cents : plan.monthly_price_cents;
  if (unit == null) return null;
  if (plan.billing_unit !== "worker") return unit;
  return unit * billableQuantity(activeWorkers, plan.min_seats);
}

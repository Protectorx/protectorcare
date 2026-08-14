import { z } from "zod";

// Billing codes. `professional` bills as "Growth"; `business` is the pricing-v3 tier between Growth
// and Enterprise. `multi_segment` is RETIRED (de-listed, is_public=false) but kept in the union so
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
 * Pricing v3 gives every paid tier 2 segments (was 1 on Starter/Growth, 3 on Multi-Segment).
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

export interface SubscriptionPlanRow {
  id: string;
  code: PlanCode;
  display_name: string;
  monthly_price_cents: number | null;
  annual_price_cents: number | null;
  max_capabilities: number | null;
  max_active_clients_per_capability: number | null;
  features: string[];
  is_public: boolean;
  display_order: number;
}

/** Format AUD cents → "$149" (no decimals when whole dollar). */
export function formatAud(cents: number | null): string {
  if (cents == null) return "Custom";
  const dollars = cents / 100;
  return dollars % 1 === 0
    ? `$${dollars.toLocaleString("en-AU")}`
    : `$${dollars.toLocaleString("en-AU", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

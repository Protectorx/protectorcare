import { supabase } from "@/integrations/supabase/client";

const publishableKey = import.meta.env.VITE_STRIPE_PUBLISHABLE_KEY as string | undefined;

/** Test vs live, derived from the publishable key prefix. */
export function getStripeEnvironment(): "sandbox" | "live" {
  return publishableKey?.startsWith("pk_test_") ? "sandbox" : "live";
}

/**
 * Create a Stripe Checkout Session via the stripe-checkout edge function and
 * redirect the browser to Stripe's hosted checkout page.
 */
const CHECKOUT_ERRORS: Record<string, string> = {
  plan_not_purchasable:
    "This plan isn't available for purchase yet — its payment prices haven't been set up. Please email hello@prtcas.com.au and we'll switch it on for you.",
  "Authentication required": "Please sign in again to change your plan.",
  Unauthorized: "Please sign in again to change your plan.",
  "No tenant": "Your account isn't attached to an organisation yet.",
  not_eligible: "Compliance documents are available only to registered NDIS/aged-care provider admins.",
  admin_only: "Only company admins can change the plan.",
  already_subscribed: "You already have a subscription — change plan from Apps & modules instead of starting a new one.",
  no_subscription: "No active subscription found — choose a plan to subscribe.",
  subscription_not_active: "Your subscription isn't active — update your payment details in the billing portal first.",
  payment_failed: "The pro-rata charge was declined, so the upgrade wasn't applied. Update your card in the billing portal and try again.",
  contact_sales: "Enterprise is a tailored agreement — our sales team will be in touch.",
  invalid_interval: "Choose monthly or annual billing.",
  invalid_billing_cycle: "Choose monthly or annual billing.",
  trial_not_active: "Your trial has ended — add payment details to change plans.",
};

async function functionError(error: unknown, data: unknown): Promise<string> {
  try {
    const ctx = (error as { context?: Response } | null)?.context;
    const parsed = ctx ? await ctx.clone().json() : (data as { error?: string } | null);
    return String(parsed?.error ?? parsed?.message ?? "");
  } catch { return ""; }
}

export type BillingCycle = "monthly" | "annual";
export interface PlanChangeResult { mode: "upgraded" | "scheduled" | "unchanged"; plan_code: string; interval?: "month" | "year"; effective_at?: string }

/** Change the plan of the tenant's live Stripe subscription in place (billing/change-plan):
 *  upgrades now with a pro-rata charge, downgrades at the end of the cycle. */
export async function changeStripePlan(planCode: string, cycle?: BillingCycle): Promise<PlanChangeResult> {
  const body: Record<string, string> = { plan_code: planCode };
  if (cycle) body.interval = cycle === "annual" ? "year" : "month";
  const { data, error } = await supabase.functions.invoke("billing/change-plan", { body });
  if (error || (data as { error?: string } | null)?.error) {
    const code = await functionError(error, data);
    throw new Error(CHECKOUT_ERRORS[code] || code || (error as Error | null)?.message || "Could not change plan");
  }
  return data as PlanChangeResult;
}

export async function startStripeCheckout(body: Record<string, unknown>): Promise<void> {
  const { data, error } = await supabase.functions.invoke("stripe-checkout", { body });
  if (error || !data?.url) {
    // supabase-js FunctionsHttpError.message is always the generic "Edge Function returned a
    // non-2xx status code"; the real reason is in the response body. Read it so the user sees
    // WHY checkout refused (e.g. plan_not_purchasable) instead of a dead end.
    const code = await functionError(error, data);
    throw new Error(CHECKOUT_ERRORS[code] || code || error?.message || "Failed to start checkout");
  }
  window.location.assign(data.url as string);
}

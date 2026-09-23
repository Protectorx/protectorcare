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
};

export async function startStripeCheckout(body: Record<string, unknown>): Promise<void> {
  const { data, error } = await supabase.functions.invoke("stripe-checkout", { body });
  if (error || !data?.url) {
    // supabase-js FunctionsHttpError.message is always the generic "Edge Function returned a
    // non-2xx status code"; the real reason is in the response body. Read it so the user sees
    // WHY checkout refused (e.g. plan_not_purchasable) instead of a dead end.
    let code = "";
    try {
      const ctx = (error as { context?: Response } | null)?.context;
      const parsed = ctx ? await ctx.clone().json() : (data as { error?: string } | null);
      code = String(parsed?.error ?? parsed?.message ?? "");
    } catch { /* no body */ }
    throw new Error(CHECKOUT_ERRORS[code] || code || error?.message || "Failed to start checkout");
  }
  window.location.assign(data.url as string);
}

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
export async function startStripeCheckout(body: Record<string, unknown>): Promise<void> {
  const { data, error } = await supabase.functions.invoke("stripe-checkout", { body });
  if (error || !data?.url) {
    throw new Error(error?.message || "Failed to start checkout");
  }
  window.location.assign(data.url as string);
}

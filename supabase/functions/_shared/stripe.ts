// Shared Stripe client + webhook verification for edge functions.
// Replaces _shared/paddle.ts. Uses the Stripe SDK over fetch (Deno-compatible).
import Stripe from "npm:stripe@17.5.0";

let _client: Stripe | null = null;

/** Lazily construct the Stripe client from STRIPE_SECRET_KEY. Throws if unset. */
export function getStripe(): Stripe {
  if (_client) return _client;
  const key = Deno.env.get("STRIPE_SECRET_KEY");
  if (!key) throw new Error("STRIPE_SECRET_KEY not configured");
  _client = new Stripe(key, {
    apiVersion: "2024-12-18.acacia",
    // Deno uses the Web Crypto + fetch HTTP client, not Node's.
    httpClient: Stripe.createFetchHttpClient(),
  });
  return _client;
}

/**
 * Verify a Stripe webhook signature and return the parsed event.
 * Uses the async constructor (Web Crypto) required in Deno. Throws on bad
 * signature — callers should return 400.
 */
export async function verifyStripeWebhook(
  body: string,
  signature: string | null,
): Promise<Stripe.Event> {
  const secret = Deno.env.get("STRIPE_WEBHOOK_SECRET");
  if (!secret) throw new Error("STRIPE_WEBHOOK_SECRET not configured");
  if (!signature) throw new Error("Missing stripe-signature header");
  const stripe = getStripe();
  return await stripe.webhooks.constructEventAsync(
    body,
    signature,
    secret,
    undefined,
    Stripe.createSubtleCryptoProvider(),
  );
}

/** true when running against Stripe test mode (sk_test_...). */
export function isStripeTestMode(): boolean {
  return (Deno.env.get("STRIPE_SECRET_KEY") ?? "").startsWith("sk_test_");
}

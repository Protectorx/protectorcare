// Create a Stripe Billing Customer Portal session so an admin can update or
// cancel their subscription in Stripe (proration/cancel handled by Stripe; the
// resulting customer.subscription.* webhooks sync tenants.plan back).
//
// {flow:"pay_invoice"} — the "Activate your subscription" path for a subscription whose charge failed
// (past_due / unpaid / incomplete): returns the open invoice's Stripe-hosted payment page, where the
// admin pays with a new or updated card. invoice.paid then re-syncs the tenant and lifts the lock.
// With no open invoice it falls back to the billing portal.
import { createClient } from "npm:@supabase/supabase-js@2";
import { getStripe } from "../_shared/stripe.ts";
import { appUrlOrResponse } from "../_shared/app-url.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*", // bearer-token auth; a pinned origin blocked every non-prod host (QA 2026-09-24)
  "Vary": "Origin",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...corsHeaders, "Content-Type": "application/json" } });

export async function handler(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const authHeader = req.headers.get("Authorization") || "";
  const bearer = authHeader.toLowerCase().startsWith("bearer ") ? authHeader.slice(7).trim() : "";
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY") || "";
  if (!bearer || bearer === anonKey) return json({ error: "Authentication required" }, 401);

  const { data: { user }, error: authErr } = await admin.auth.getUser(bearer);
  if (authErr || !user) return json({ error: "Unauthorized" }, 401);

  const isAdmin = (await admin.rpc("has_role", { _user_id: user.id, _role: "company_admin" })).data === true ||
    (await admin.rpc("has_role", { _user_id: user.id, _role: "platform_admin" })).data === true;
  if (!isAdmin) return json({ error: "Admin only" }, 403);

  const { data: tenantId } = await admin.rpc("get_user_tenant_id", { _user_id: user.id });
  if (!tenantId) return json({ error: "No tenant" }, 403);

  let body: { flow?: string } = {};
  try { body = await req.json(); } catch { /* no body = portal */ }

  const { data: sub, error: subErr } = await admin
    .from("subscriptions")
    .select("stripe_customer_id, stripe_subscription_id, status")
    .eq("tenant_id", tenantId)
    .eq("is_platform_billing", true)
    .not("stripe_customer_id", "is", null)
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (subErr) return json({ error: "subscription_unavailable" }, 500);
  if (!sub?.stripe_customer_id) return json({ error: "no_stripe_customer" }, 400);

  if (body.flow === "pay_invoice" && sub.stripe_subscription_id) {
    const stripe = getStripe();
    const live = await stripe.subscriptions.retrieve(sub.stripe_subscription_id as string, { expand: ["latest_invoice"] });
    const inv = live.latest_invoice as { status?: string; hosted_invoice_url?: string | null } | null;
    if (inv && typeof inv === "object" && inv.status === "open" && inv.hosted_invoice_url) {
      return json({ url: inv.hosted_invoice_url, flow: "pay_invoice" });
    }
  }

  // Stripe returns the admin to the app (the APP_URL secret; no fallback, and not the caller's Origin header:
  // board task CFG2).
  const origin = appUrlOrResponse(corsHeaders);
  if (origin instanceof Response) return origin;
  const session = await getStripe().billingPortal.sessions.create({
    customer: sub.stripe_customer_id as string,
    return_url: `${origin}/settings/subscription`,
  });
  return json({ url: session.url, flow: "portal" });
}

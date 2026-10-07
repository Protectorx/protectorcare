// The tenant's ProtectorCare subscription invoices, read live from Stripe (tenant admins only).
//
// Apps & modules and Subscription pointed admins to "Subscription for invoices", but the page had no
// invoice list — the only way to see one was the Stripe billing portal. This returns the invoices of
// the tenant's own Stripe customer (never another tenant's: the customer id comes from the caller's
// platform billing row), with Stripe's hosted page and PDF links.
//
// Responses: 200 {invoices: [...], customer: true}; 200 {invoices: [], customer: false} when the
// tenant has never been through Stripe checkout (nothing has been invoiced); 4xx/5xx with an error
// code otherwise — an unreachable Stripe is an error, never an empty list.
import { createClient } from "npm:@supabase/supabase-js@2";
import { getStripe } from "../_shared/stripe.ts";
import { serveWithSentry } from "../_shared/sentry-edge.ts";
import { mapStripeInvoice, type StripeInvoiceLike } from "../_shared/billing-invoices.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*", // bearer-token auth
  "Vary": "Origin",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...corsHeaders, "Content-Type": "application/json" } });

serveWithSentry("billing-invoices", async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const authHeader = req.headers.get("Authorization") || "";
  const bearer = authHeader.toLowerCase().startsWith("bearer ") ? authHeader.slice(7).trim() : "";
  if (!bearer || bearer === (Deno.env.get("SUPABASE_ANON_KEY") || "")) return json({ error: "Authentication required" }, 401);
  const { data: { user }, error: authErr } = await admin.auth.getUser(bearer);
  if (authErr || !user) return json({ error: "Unauthorized" }, 401);

  const isAdmin = (await admin.rpc("has_role", { _user_id: user.id, _role: "company_admin" })).data === true ||
    (await admin.rpc("has_role", { _user_id: user.id, _role: "platform_admin" })).data === true;
  if (!isAdmin) return json({ error: "admin_only" }, 403);
  const { data: tenantId } = await admin.rpc("get_user_tenant_id", { _user_id: user.id });
  if (!tenantId) return json({ error: "no_tenant" }, 403);

  const { data: sub, error: subErr } = await admin
    .from("subscriptions")
    .select("stripe_customer_id")
    .eq("tenant_id", tenantId)
    .eq("is_platform_billing", true)
    .not("stripe_customer_id", "is", null)
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (subErr) return json({ error: "subscription_unavailable" }, 500);
  if (!sub?.stripe_customer_id) return json({ invoices: [], customer: false });

  let stripe;
  try { stripe = getStripe(); } catch { return json({ error: "stripe_not_configured" }, 503); }
  try {
    const page = await stripe.invoices.list({ customer: sub.stripe_customer_id as string, limit: 36 });
    const invoices = page.data.map((i) => mapStripeInvoice(i as unknown as StripeInvoiceLike));
    return json({ invoices, customer: true, has_more: page.has_more });
  } catch (e) {
    return json({ error: "stripe_error", detail: (e as Error).message }, 502);
  }
});

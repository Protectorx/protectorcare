// Create a Stripe Checkout Session. Replaces Paddle Checkout.open + get-paddle-price.
//   kind:"doc"          → mode=payment, one-off compliance-doc / bundle purchase.
//                         LOCKED: signed-in admins of a registered NDIS/aged-care
//                         provider tenant only (is_registered_provider_admin).
//   kind:"subscription" → mode=subscription for a plan tier (auth required).
// verify_jwt=false: both branches self-authenticate from the Bearer JWT below.
import { createClient } from "npm:@supabase/supabase-js@2";
import { getStripe } from "../_shared/stripe.ts";
import { serveWithSentry } from "../_shared/sentry-edge.ts";
import { billableQuantity, countBillableSeats } from "../_shared/billing-seats.ts";
import { ANCHOR_SESSION_TTL_MS, checkoutTrialTerms, subscriptionDataFor } from "../_shared/trial-billing.ts";
import { appUrlOrResponse } from "../_shared/app-url.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*", // bearer-token auth; a pinned origin blocked every non-prod host (QA 2026-09-24)
  "Vary": "Origin",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

// Fixed bundle prices (AUD cents) — mirror ComplianceDocs.tsx. Single documents
// are priced dynamically from compliance_documents.price_aud.
const BUNDLE_CENTS: Record<string, number> = {
  bundle_core: 439950,
  bundle_sda: 439950,
  bundle_both: 879900,
};

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

serveWithSentry("stripe-checkout", async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const admin = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  );
  const stripe = getStripe();
  // Checkout returns the buyer to the app (the APP_URL secret; no fallback, and not the caller's Origin header:
  // board task CFG2). Checked before any session is created.
  const origin = appUrlOrResponse(corsHeaders);
  if (origin instanceof Response) return origin;

  let body: any;
  try { body = await req.json(); } catch { return json({ error: "Invalid JSON" }, 400); }
  const kind = body?.kind;

  // ───────────────────────── Subscriptions (auth required) ─────────────────
  if (kind === "subscription") {
    const authHeader = req.headers.get("Authorization") || "";
    const bearer = authHeader.toLowerCase().startsWith("bearer ") ? authHeader.slice(7).trim() : "";
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY") || "";
    if (!bearer || bearer === anonKey) return json({ error: "Authentication required" }, 401);

    const { data: { user }, error: authErr } = await admin.auth.getUser(bearer);
    if (authErr || !user) return json({ error: "Unauthorized" }, 401);

    // Buying for the tenant is an admin act (billing/portal already required this; checkout didn't,
    // so any employee could start a subscription on the tenant's behalf).
    const isAdmin = (await admin.rpc("has_role", { _user_id: user.id, _role: "company_admin" })).data === true ||
      (await admin.rpc("has_role", { _user_id: user.id, _role: "platform_admin" })).data === true;
    if (!isAdmin) return json({ error: "admin_only" }, 403);

    const { data: tenantId } = await admin.rpc("get_user_tenant_id", { _user_id: user.id });
    if (!tenantId) return json({ error: "No tenant" }, 403);

    // A tenant with a live subscription changes plan in place (billing/change-plan). A second
    // checkout would create a second subscription and bill twice.
    const { data: liveSub } = await admin
      .from("subscriptions")
      .select("id")
      .eq("tenant_id", tenantId)
      .eq("is_platform_billing", true)
      .not("stripe_subscription_id", "is", null)
      // unpaid / incomplete subscriptions still exist in Stripe and can still be paid (the open
      // invoice): a second checkout next to one would bill twice. Those activate by paying the
      // invoice (billing/portal {flow:'pay_invoice'}).
      .in("status", ["active", "trialing", "past_due", "unpaid", "incomplete"])
      .limit(1)
      .maybeSingle();
    if (liveSub) return json({ error: "already_subscribed" }, 409);

    const planCode = String(body.plan_code || "");
    const interval = body.interval === "year" ? "year" : "month";
    const { data: plan } = await admin
      .from("subscription_plans")
      .select("code, stripe_price_monthly_id, stripe_price_annual_id, billing_unit, min_seats")
      .eq("code", planCode)
      .maybeSingle();
    const priceId = interval === "year"
      ? plan?.stripe_price_annual_id
      : plan?.stripe_price_monthly_id;
    if (!plan || !priceId) return json({ error: "plan_not_purchasable" }, 400);

    // Pricing v4: per-worker plans bill quantity = max(min_seats, billable workers). The Stripe
    // price is per worker, so this quantity IS the bill. Flat (legacy) plans stay at quantity 1.
    let quantity = 1;
    let seats: number | null = null;
    if (plan.billing_unit === "worker") {
      seats = await countBillableSeats(admin, String(tenantId));
      quantity = billableQuantity(seats, Number(plan.min_seats ?? 5));
    }

    // 30-day trial, done by Stripe (see _shared/trial-billing.ts): nothing is charged before the
    // trial ends, and the billing cycle stays anchored to the trial end (signup day + 30).
    const { data: tenantRow, error: tenantErr } = await admin.from("tenants").select("trial_ends_at").eq("id", tenantId).maybeSingle();
    if (tenantErr) return json({ error: "tenant_unavailable" }, 500);
    const trialTerms = checkoutTrialTerms(tenantRow?.trial_ends_at as string | null, new Date(), interval);

    // Reuse a Stripe customer per tenant if we already have one.
    const { data: existingSub } = await admin
      .from("subscriptions")
      .select("stripe_customer_id")
      .eq("tenant_id", tenantId)
      .not("stripe_customer_id", "is", null)
      .order("updated_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    const session = await stripe.checkout.sessions.create({
      mode: "subscription",
      line_items: [{ price: priceId, quantity }],
      ...(existingSub?.stripe_customer_id
        ? { customer: existingSub.stripe_customer_id }
        : { customer_email: user.email ?? undefined }),
      client_reference_id: String(tenantId),
      metadata: {
        kind: "subscription", tenant_id: String(tenantId), plan_code: planCode, user_id: user.id,
        billing_unit: plan.billing_unit ?? "tenant", seats_at_checkout: String(seats ?? ""),
        trial_terms: trialTerms.kind,
      },
      subscription_data: {
        metadata: {
          tenant_id: String(tenantId), plan_code: planCode, user_id: user.id,
          billing_unit: plan.billing_unit ?? "tenant",
        },
        ...subscriptionDataFor(trialTerms),
      },
      // Always collect a card, even while the trial still has days to run.
      payment_method_collection: "always",
      allow_promotion_codes: true,
      // A billing_cycle_anchor must still be in the future when the session is completed: such a
      // session expires after an hour (the anchor was chosen at least 90 minutes out).
      ...(trialTerms.kind === "anchor_free" || trialTerms.kind === "anchor_prorated"
        ? { expires_at: Math.floor((Date.now() + ANCHOR_SESSION_TTL_MS) / 1000) }
        : {}),
      success_url: `${origin}/settings/subscription?checkout=success&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${origin}/settings/subscription?checkout=cancelled`,
    });
    return json({ url: session.url, trial_terms: trialTerms.kind });
  }

  // ─────────── Compliance docs (registered-provider tenant admins ONLY) ─────
  // Locked down from the old public/guest store: the caller must be signed in AND
  // an admin of a registered NDIS/aged-care provider tenant (is_registered_provider_admin).
  // Umbrella providers, subcontractors, plan managers, support coordinators,
  // non-admins and the public are denied.
  if (kind === "doc") {
    const authHeader = req.headers.get("Authorization") || "";
    const bearer = authHeader.toLowerCase().startsWith("bearer ") ? authHeader.slice(7).trim() : "";
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY") || "";
    if (!bearer || bearer === anonKey) return json({ error: "Authentication required" }, 401);
    const { data: { user }, error: authErr } = await admin.auth.getUser(bearer);
    if (authErr || !user) return json({ error: "Unauthorized" }, 401);
    const { data: eligible } = await admin.rpc("is_registered_provider_admin", { _uid: user.id });
    if (!eligible) {
      return json({ error: "not_eligible", message: "Compliance documents are available only to registered NDIS/aged-care provider admins." }, 403);
    }
    const { data: verifiedTenantId } = await admin.rpc("get_user_tenant_id", { _user_id: user.id });

    const scope = String(body.scope || "");
    const email = String(body.email || "").trim().toLowerCase();
    if (!EMAIL_RE.test(email)) return json({ error: "valid email required" }, 400);

    let unitAmount: number;
    let productName: string;
    const documentIds: string[] = [];

    if (scope === "document") {
      const documentId = String(body.documentId || "");
      if (!documentId) return json({ error: "documentId required" }, 400);
      const { data: doc } = await admin
        .from("compliance_documents")
        .select("title, price_aud, is_active")
        .eq("id", documentId)
        .maybeSingle();
      if (!doc || !doc.is_active) return json({ error: "document_not_found" }, 404);
      unitAmount = Math.round(Number(doc.price_aud) * 100);
      productName = `Compliance document: ${doc.title}`;
      documentIds.push(documentId);
    } else if (BUNDLE_CENTS[scope] != null) {
      unitAmount = BUNDLE_CENTS[scope];
      productName = `Compliance bundle: ${scope.replace("bundle_", "").toUpperCase()}`;
    } else {
      return json({ error: "invalid scope" }, 400);
    }
    if (!Number.isFinite(unitAmount) || unitAmount <= 0) {
      return json({ error: "invalid price" }, 400);
    }

    const session = await stripe.checkout.sessions.create({
      mode: "payment",
      line_items: [{
        quantity: 1,
        price_data: {
          currency: "aud",
          unit_amount: unitAmount,
          product_data: { name: productName },
        },
      }],
      customer_email: email,
      metadata: {
        kind: "doc",
        scope,
        document_ids: documentIds.join(","),
        email,
        user_id: user.id,
        tenant_id: String(verifiedTenantId || ""),
        prefill: body.prefill ? "1" : "",
        invoice_email: String(body.invoiceEmail || email),
      },
      success_url: `${origin}/compliance-docs/success?session_id={CHECKOUT_SESSION_ID}&email=${encodeURIComponent(email)}`,
      cancel_url: `${origin}/compliance-docs`,
    });
    return json({ url: session.url });
  }

  return json({ error: "invalid kind" }, 400);
});

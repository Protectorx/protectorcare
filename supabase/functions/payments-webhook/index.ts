// Stripe webhook. Replaces the Paddle integration.
//   checkout.session.completed (mode=payment)      → grant compliance_doc_entitlements
//   checkout.session.completed (mode=subscription)  → capture customer/subscription
//   customer.subscription.created|updated           → sync subscriptions + tenants.plan
//   customer.subscription.deleted                   → cancel → tenants.plan = free
//   (plan switches on a live subscription: stripe-change-plan — never a second checkout)
//   invoice.upcoming                                → recount billable workers, set quantity
//                                                     (pricing v4 per-worker; no proration)
// Setting tenants.plan fires trg_tenant_plan_sync_modules, which reallocates the
// tenant's modules to the new tier automatically.
import { createClient } from "npm:@supabase/supabase-js@2";
import Stripe from "npm:stripe@17.5.0";
import { verifyStripeWebhook } from "../_shared/stripe.ts";
import { serveWithSentry } from "../_shared/sentry-edge.ts";
import { syncStripeSeatQuantity } from "../_shared/billing-seats.ts";

let _sb: ReturnType<typeof createClient> | null = null;
function sb() {
  if (!_sb) _sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  return _sb;
}

// billing plan_code → tenants.plan enum (free | starter | professional | business | enterprise)
//
// 'starter' used to fall through to 'free' here, which meant a customer who actually PAID for
// Starter was entitled to the free module set — no compliance docs, no family portal, no claiming,
// no rostering — despite all four being advertised on the tier. It now maps to its own tier.
//
// Pricing v3 adds 'business' (A$899) between Growth and Enterprise, and RETIRES multi_segment;
// legacy multi_segment rows resolve to business, the nearest live tier, which carries the module
// set Growth used to have.
function tenantPlanForCode(
  code: string,
): "free" | "starter" | "professional" | "business" | "enterprise" {
  switch (code) {
    case "starter": return "starter";
    case "professional": return "professional";   // bills as "Growth"
    case "business": return "business";
    case "multi_segment": return "business";      // retired tier
    case "enterprise": return "enterprise";
    default: return "free"; // unknown code → least privilege
  }
}

function isoOrNull(unixSeconds: number | null | undefined): string | null {
  return unixSeconds ? new Date(unixSeconds * 1000).toISOString() : null;
}

// Keep exactly one subscriptions row per tenant, then set tenants.plan.
async function syncTenantSubscription(fields: {
  tenant_id: string;
  plan_code: string;
  status: string;
  stripe_customer_id?: string | null;
  stripe_subscription_id?: string | null;
  current_period_end?: string | null;
  billing_cycle?: string | null;
  seats?: number | null;
  has_schedule?: boolean;
}) {
  const { data: existing } = await sb()
    .from("subscriptions")
    .select("id, status, stripe_subscription_id, pending_plan_code")
    .eq("tenant_id", fields.tenant_id)
    .eq("is_platform_billing", true) // never a customer's recurring contract (same table)
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();

  // One row per tenant, but a tenant can briefly hold two Stripe subscriptions (a retried checkout,
  // or the old checkout-to-switch-plan path). An event for a subscription that is NOT the recorded
  // one must never take a live tenant down: cancelling the stray duplicate used to reset
  // tenants.plan to free while the real subscription kept billing.
  const live = (s: unknown) => s === "active" || s === "trialing" || s === "past_due";
  if (existing?.stripe_subscription_id && fields.stripe_subscription_id &&
      existing.stripe_subscription_id !== fields.stripe_subscription_id &&
      live(existing.status) && !live(fields.status)) {
    console.warn("ignoring non-live event for a superseded subscription", { tenant: fields.tenant_id, sub: fields.stripe_subscription_id });
    return;
  }

  const payload: Record<string, unknown> = {
    plan_code: fields.plan_code,
    status: fields.status,
    updated_at: new Date().toISOString(),
  };
  // A scheduled downgrade (stripe-change-plan) is done once the subscription is on that plan, or
  // when no schedule remains (released or cancelled).
  if (existing?.pending_plan_code && (existing.pending_plan_code === fields.plan_code || fields.has_schedule === false)) {
    payload.pending_plan_code = null;
    payload.pending_plan_effective_at = null;
  }
  if (fields.stripe_customer_id !== undefined) payload.stripe_customer_id = fields.stripe_customer_id;
  if (fields.stripe_subscription_id !== undefined) payload.stripe_subscription_id = fields.stripe_subscription_id;
  if (fields.current_period_end !== undefined) payload.current_period_end = fields.current_period_end;
  if (fields.billing_cycle) payload.billing_cycle = fields.billing_cycle;
  if (fields.seats != null) { payload.seats = fields.seats; payload.seats_synced_at = new Date().toISOString(); }

  // Write errors must fail the webhook (500) so Stripe retries — they used to be ignored, leaving
  // tenants.plan out of step with what the customer pays for.
  const { error: subErr } = existing
    ? await sb().from("subscriptions").update(payload).eq("id", existing.id)
    : await sb().from("subscriptions").insert({ tenant_id: fields.tenant_id, is_platform_billing: true, ...payload });
  if (subErr) throw new Error(`subscriptions write failed: ${subErr.message}`);

  // Set tenants.plan → triggers module reallocation. Only write when it changes
  // (the trigger keys off a DISTINCT plan).
  const nextPlan = fields.status === "active" || fields.status === "trialing"
    ? tenantPlanForCode(fields.plan_code)
    : "free";
  const { error: planErr } = await sb().from("tenants").update({ plan: nextPlan }).eq("id", fields.tenant_id).neq("plan", nextPlan);
  if (planErr) throw new Error(`tenants.plan write failed: ${planErr.message}`);

  // A live subscription lifts the trial paywall: clear the expiry stamp expire_trials() set.
  if (fields.stripe_subscription_id && (fields.status === "active" || fields.status === "trialing" || fields.status === "past_due")) {
    await sb().from("tenants").update({ trial_expired_at: null }).eq("id", fields.tenant_id).not("trial_expired_at", "is", null);
  }
}

async function handleSubscriptionEvent(subObj: Stripe.Subscription) {
  const tenantId = (subObj.metadata?.tenant_id as string) || "";
  const item = subObj.items?.data?.[0];
  // The billed price is the truth: a plan switched by stripe-change-plan or in the Stripe portal
  // changes the price, and subscription metadata can lag it. Metadata is only the fallback.
  let pricedCode = "";
  if (item?.price?.id) {
    const { data: p } = await sb()
      .from("subscription_plans")
      .select("code")
      .or(`stripe_price_monthly_id.eq.${item.price.id},stripe_price_annual_id.eq.${item.price.id}`)
      .limit(1)
      .maybeSingle();
    pricedCode = (p?.code as string) || "";
  }
  const planCode = pricedCode || (item?.price?.metadata?.plan_code as string) ||
    (subObj.metadata?.plan_code as string) || "";
  if (!tenantId || !planCode) {
    console.warn("subscription event missing tenant_id/plan_code", subObj.id);
    return;
  }
  await syncTenantSubscription({
    tenant_id: tenantId,
    plan_code: planCode,
    status: subObj.status,
    stripe_customer_id: (subObj.customer as string) ?? null,
    stripe_subscription_id: subObj.id,
    current_period_end: isoOrNull(subObj.current_period_end),
    billing_cycle: item?.price?.recurring?.interval === "year" ? "annual" : "monthly",
    // Per-worker plans: the line-item quantity is the billed worker count.
    seats: item?.quantity ?? null,
    has_schedule: !!subObj.schedule,
  });
}

// Stripe fires invoice.upcoming a few days before each renewal. Recount the tenant's billable
// workers and set the quantity so the renewal invoice bills the true count (minimum applied).
async function handleInvoiceUpcoming(inv: Stripe.Invoice) {
  const subId = typeof inv.subscription === "string" ? inv.subscription : inv.subscription?.id;
  if (!subId) return;
  const { getStripe } = await import("../_shared/stripe.ts");
  const stripe = getStripe();
  const sub = await stripe.subscriptions.retrieve(subId);
  const tenantId = (sub.metadata?.tenant_id as string) || "";
  if (!tenantId) { console.warn("invoice.upcoming without tenant_id", subId); return; }
  const r = await syncStripeSeatQuantity({ stripe, admin: sb(), tenantId, reason: `invoice.upcoming:${inv.id}` });
  console.log("seat sync", { tenantId, ...r });
}

async function handleDocPayment(session: Stripe.Checkout.Session) {
  const m = session.metadata || {};
  const email = (m.email as string) || session.customer_details?.email || "";
  if (!email) { console.warn("doc payment without email", session.id); return; }
  const scope = (m.scope as string) || "document";
  const txnId = (session.payment_intent as string) || session.id;
  const amount = (session.amount_total ?? 0) / 100;
  const base = {
    email,
    user_id: (m.user_id as string) || null,
    tenant_id: (m.tenant_id as string) || null,
    paddle_transaction_id: txnId, // legacy column name; now holds the Stripe id
    paddle_customer_id: (session.customer as string) || null,
    amount_paid: amount,
    currency: (session.currency || "aud").toUpperCase(),
    environment: session.livemode ? "production" : "sandbox",
    status: "active",
    prefill: m.prefill === "1",
    invoice_email: (m.invoice_email as string) || email,
  };

  if (scope === "document") {
    const docIds = String(m.document_ids || "").split(",").filter(Boolean);
    for (const docId of docIds) {
      await sb().from("compliance_doc_entitlements").upsert(
        { ...base, scope: "document", document_id: docId },
        { onConflict: "paddle_transaction_id,scope,document_id", ignoreDuplicates: true },
      );
    }
  } else {
    await sb().from("compliance_doc_entitlements").insert({ ...base, scope, document_id: null });
  }

  // Receipt email (best-effort).
  try {
    const origin = Deno.env.get("PUBLIC_SITE_ORIGIN") || "";
    await sb().functions.invoke("send-transactional-email", {
      body: {
        templateName: "compliance-purchase-receipt",
        recipientEmail: base.invoice_email,
        idempotencyKey: `compliance-receipt-${txnId}`,
        templateData: {
          accessUrl: `${origin}/compliance-docs/success?email=${encodeURIComponent(base.invoice_email)}`,
          prefill: base.prefill,
          transactionId: txnId,
        },
      },
    });
  } catch (e) {
    console.warn("receipt email failed", e);
  }
}

serveWithSentry("payments-webhook", async (req) => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  const raw = await req.text();
  let event: Stripe.Event;
  try {
    event = await verifyStripeWebhook(raw, req.headers.get("stripe-signature"));
  } catch (e) {
    console.error("Stripe signature verification failed:", (e as Error).message);
    return new Response("Invalid signature", { status: 400 });
  }

  try {
    switch (event.type) {
      case "checkout.session.completed": {
        const session = event.data.object as Stripe.Checkout.Session;
        if (session.mode === "payment") {
          await handleDocPayment(session);
        } else if (session.mode === "subscription" && session.subscription) {
          // Fetch the full subscription to sync status/plan/period.
          const { getStripe } = await import("../_shared/stripe.ts");
          const sub = await getStripe().subscriptions.retrieve(session.subscription as string);
          // Ensure metadata (Checkout metadata isn't copied to the subscription unless set).
          if (!sub.metadata?.tenant_id && session.metadata?.tenant_id) {
            (sub.metadata as any) = { ...sub.metadata, ...session.metadata };
          }
          await handleSubscriptionEvent(sub);
        }
        break;
      }
      case "customer.subscription.created":
      case "customer.subscription.updated":
        await handleSubscriptionEvent(event.data.object as Stripe.Subscription);
        break;
      case "customer.subscription.deleted": {
        const sub = event.data.object as Stripe.Subscription;
        await handleSubscriptionEvent({ ...sub, status: "canceled" } as Stripe.Subscription);
        break;
      }
      case "invoice.upcoming":
        await handleInvoiceUpcoming(event.data.object as Stripe.Invoice);
        break;
      default:
        // ignore other events
        break;
    }
    return new Response(JSON.stringify({ received: true }), {
      status: 200, headers: { "Content-Type": "application/json" },
    });
  } catch (e) {
    console.error("Webhook handler error:", e);
    return new Response("Webhook handler error", { status: 500 });
  }
});

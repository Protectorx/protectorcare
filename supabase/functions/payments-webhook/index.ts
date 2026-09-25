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
import { handleSubscriptionEvent as syncSubscription } from "../_shared/billing-sync.ts";

const handleSubscriptionEvent = (sub: Stripe.Subscription) => syncSubscription(sb, sub);

let _sb: ReturnType<typeof createClient> | null = null;
function sb() {
  if (!_sb) _sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  return _sb;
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

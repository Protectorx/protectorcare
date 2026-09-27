// Stripe webhook. Replaces the Paddle integration.
// Every event is recorded in stripe_webhook_events (dedupe by event id; a late snapshot of a
// subscription that already has a newer event applied is skipped) and every handler failure answers
// non-2xx so Stripe retries.
//   checkout.session.completed (mode=payment)      → grant compliance_doc_entitlements
//   checkout.session.async_payment_succeeded        → same, for delayed payment methods
//   checkout.session.completed (mode=subscription)  → capture customer/subscription
//   customer.subscription.created|updated|deleted   → re-read the LIVE subscription from Stripe and
//                                                     sync subscriptions + tenants.plan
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
import { invokeInternalFunction } from "../_shared/service-auth.ts";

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

const DOC_SCOPES = new Set(["document", "bundle_core", "bundle_sda", "bundle_both"]);

async function handleDocPayment(session: Stripe.Checkout.Session) {
  // Delayed payment methods complete the session before the money arrives; the entitlement is granted
  // on checkout.session.async_payment_succeeded instead.
  if (session.payment_status !== "paid" && session.payment_status !== "no_payment_required") {
    console.log("doc payment not yet paid; waiting for async_payment_succeeded", session.id, session.payment_status);
    return;
  }
  const m = session.metadata || {};
  const email = (m.email as string) || session.customer_details?.email || "";
  if (!email) throw new Error(`doc payment ${session.id} has no email — cannot grant an entitlement`);
  const scope = (m.scope as string) || "document";
  if (!DOC_SCOPES.has(scope)) throw new Error(`doc payment ${session.id} has unknown scope '${scope}'`);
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
    // The column's CHECK allows 'sandbox' | 'live' — 'production' used to violate it.
    environment: session.livemode ? "live" : "sandbox",
    prefill: m.prefill === "1",
    invoice_email: (m.invoice_email as string) || email,
  };
  const docIds = scope === "document" ? String(m.document_ids || "").split(",").map((x) => x.trim()).filter(Boolean) : [];
  if (scope === "document" && docIds.length === 0) {
    throw new Error(`doc payment ${session.id} has no document_ids`);
  }

  // Idempotent grant through the real unique index (the client upsert targeted a column list with no
  // matching index: 42P10, ignored — so paid purchases created no entitlement). Raises unless every
  // entitlement exists afterwards; the error propagates so Stripe retries.
  const { error: grantErr } = await sb().rpc("stripe_grant_doc_entitlements", {
    p_base: base, p_scope: scope, p_document_ids: scope === "document" ? docIds : null,
  });
  if (grantErr) throw new Error(`entitlement grant failed: ${grantErr.message}`);

  // Receipt / access email. Idempotent per transaction, so a retry after a failure here cannot
  // double-send. A failure is a handler failure: Stripe retries until the customer's access email
  // is actually queued.
  const origin = Deno.env.get("PUBLIC_SITE_ORIGIN") || "";
  const receipt = await invokeInternalFunction<{ queued?: boolean; reason?: string; replayed?: boolean }>(
    sb(), "send-transactional-email", {
      templateName: "compliance-purchase-receipt",
      recipientEmail: base.invoice_email,
      idempotencyKey: `compliance-receipt-${txnId}`,
      templateData: {
        accessUrl: `${origin}/compliance-docs/success?email=${encodeURIComponent(base.invoice_email)}`,
        prefill: base.prefill,
        transactionId: txnId,
      },
    },
  );
  const settled = receipt.ok && (receipt.data?.queued === true || receipt.data?.replayed === true ||
    receipt.data?.reason === "email_suppressed");
  if (!settled) {
    throw new Error(`receipt email not queued: ${receipt.error ?? JSON.stringify(receipt.data)}`);
  }
}

// The object an event describes, for ordering. Subscription events (and subscription checkouts) key on
// the subscription id, so a late snapshot of the same subscription is recognised as stale.
function orderingObjectId(event: Stripe.Event): string | null {
  const obj = event.data.object as { id?: string; object?: string; subscription?: unknown; mode?: string };
  if (event.type.startsWith("customer.subscription.")) return obj.id ?? null;
  if (event.type.startsWith("checkout.session.")) {
    if (obj.mode === "subscription" && typeof obj.subscription === "string") return obj.subscription;
    return obj.id ?? null;
  }
  return null;
}

// Always sync from the LIVE subscription: Stripe delivers out of order and retries, so the event's
// embedded snapshot can be older than what was already applied (a late `created` with status
// 'incomplete' used to downgrade a paying tenant to free).
async function syncLiveSubscription(subId: string, fallback: Stripe.Subscription | null, metadataFallback?: Record<string, string>) {
  const { getStripe } = await import("../_shared/stripe.ts");
  let sub: Stripe.Subscription;
  try {
    sub = await getStripe().subscriptions.retrieve(subId);
  } catch (e) {
    const code = (e as { code?: string }).code;
    if (code === "resource_missing" && fallback) {
      sub = { ...fallback, status: "canceled" } as Stripe.Subscription;
    } else {
      throw e;
    }
  }
  // Checkout metadata isn't copied to the subscription unless set there.
  if (!sub.metadata?.tenant_id && metadataFallback?.tenant_id) {
    (sub.metadata as Record<string, string>) = { ...sub.metadata, ...metadataFallback };
  }
  await handleSubscriptionEvent(sub);
}

async function handleEvent(event: Stripe.Event) {
  switch (event.type) {
    case "checkout.session.completed":
    case "checkout.session.async_payment_succeeded": {
      const session = event.data.object as Stripe.Checkout.Session;
      if (session.mode === "payment") {
        await handleDocPayment(session);
      } else if (session.mode === "subscription" && session.subscription) {
        await syncLiveSubscription(session.subscription as string, null, (session.metadata ?? {}) as Record<string, string>);
      }
      break;
    }
    case "customer.subscription.created":
    case "customer.subscription.updated":
    case "customer.subscription.deleted": {
      const sub = event.data.object as Stripe.Subscription;
      await syncLiveSubscription(sub.id, sub);
      break;
    }
    case "invoice.upcoming":
      await handleInvoiceUpcoming(event.data.object as Stripe.Invoice);
      break;
    default:
      // ignore other events
      break;
  }
}

const jsonRes = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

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

  // Event-id dedupe + ordering guard. Any failure to record the event is itself a failure (non-2xx):
  // Stripe retries rather than the event being processed without a trace.
  const { data: claim, error: claimErr } = await sb().rpc("stripe_webhook_event_begin", {
    p_event_id: event.id,
    p_event_type: event.type,
    p_object_id: orderingObjectId(event),
    p_event_created: new Date(event.created * 1000).toISOString(),
  });
  if (claimErr) {
    console.error("could not record webhook event", claimErr.message);
    return jsonRes(500, { error: "event_log_unavailable" });
  }
  if (claim === "duplicate" || claim === "stale") {
    return jsonRes(200, { received: true, skipped: claim });
  }
  if (claim === "in_progress") {
    // Another delivery of this event is being handled right now; ask Stripe to try again later.
    return jsonRes(409, { error: "event_in_progress" });
  }

  try {
    await handleEvent(event);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error("Webhook handler error:", msg);
    const { error: finErr } = await sb().rpc("stripe_webhook_event_finish", { p_event_id: event.id, p_ok: false, p_error: msg });
    if (finErr) console.error("could not mark webhook event failed", finErr.message);
    return jsonRes(500, { error: "handler_error" });
  }

  const { error: finErr } = await sb().rpc("stripe_webhook_event_finish", { p_event_id: event.id, p_ok: true });
  if (finErr) {
    // The work is done (and idempotent); failing here makes Stripe retry, which re-applies it safely
    // and records it next time.
    console.error("could not mark webhook event processed", finErr.message);
    return jsonRes(500, { error: "event_log_unavailable" });
  }
  return jsonRes(200, { received: true });
});

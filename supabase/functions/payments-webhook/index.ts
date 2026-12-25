// Stripe webhook. Replaces the Paddle integration.
// Every event is recorded in stripe_webhook_events (dedupe by event id; a late snapshot of a
// subscription that already has a newer event applied is skipped) and every handler failure answers
// non-2xx so Stripe retries.
//   checkout.session.completed (mode=payment)      → grant compliance_doc_entitlements
//   checkout.session.async_payment_succeeded        → same, for delayed payment methods
//   checkout.session.completed (mode=subscription)  → capture customer/subscription
//   customer.subscription.created|updated|deleted   → re-read the LIVE subscription from Stripe and
//                                                     sync subscriptions + tenants.plan
//   (plan switches on a live subscription: billing/change-plan — never a second checkout)
//   customer.subscription.trial_will_end            → (3 days before the trial ends) email the billing
//                                                     contact: first charge date, or "add a card"
//   invoice.paid                                    → record first_paid_at (first money collected),
//                                                     then re-sync the live subscription
//   invoice.payment_failed                          → record last_payment_failed_at, re-sync. Every
//                                                     failed payment (the first charge after the trial
//                                                     included) gets the 10-day grace; notices go out
//                                                     from run_billing_grace_notices (pg_cron).
//   invoice.upcoming                                → recount billable workers, set quantity
//                                                     (pricing v4 per-worker; no proration)
// Ordering: subscription snapshots key on the subscription id (a late snapshot is skipped as stale).
// Invoice events and trial_will_end are deduped by event id only — each is a distinct fact (a
// payment, a reminder) that a newer subscription event must not cause to be skipped, and every
// handler re-reads the LIVE subscription, so applying one late is safe.
// Setting tenants.plan fires trg_tenant_plan_sync_modules, which reallocates the
// tenant's modules to the new tier automatically.
import { createClient } from "npm:@supabase/supabase-js@2";
import Stripe from "npm:stripe@17.5.0";
import { verifyStripeWebhook } from "../_shared/stripe.ts";
import { serveWithSentry } from "../_shared/sentry-edge.ts";
import { syncStripeSeatQuantity } from "../_shared/billing-seats.ts";
import { handleSubscriptionEvent as syncSubscription } from "../_shared/billing-sync.ts";
import { firstPaidAtFromStripe } from "../_shared/billing-grace.ts";
import { invokeInternalFunction } from "../_shared/service-auth.ts";
import { appLink } from "../_shared/app-url.ts";

const handleSubscriptionEvent = (sub: Stripe.Subscription, extra?: { firstPaidAt?: string | null }) =>
  syncSubscription(sb, sub, extra);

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
  // is actually queued. The link goes to the app (the APP_URL secret; no fallback: board task CFG2): without it
  // appLink throws, so Stripe retries until the setting is fixed rather than a link that opens nothing being sent.
  const receipt = await invokeInternalFunction<{ queued?: boolean; reason?: string; replayed?: boolean }>(
    sb(), "send-transactional-email", {
      templateName: "compliance-purchase-receipt",
      recipientEmail: base.invoice_email,
      idempotencyKey: `compliance-receipt-${txnId}`,
      templateData: {
        accessUrl: appLink(`/compliance-docs/success?email=${encodeURIComponent(base.invoice_email)}`),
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
  if (event.type === "customer.subscription.trial_will_end") return null; // a reminder, not a snapshot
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
async function syncLiveSubscription(
  subId: string, fallback: Stripe.Subscription | null, metadataFallback?: Record<string, string>,
  extra?: { firstPaidAt?: string | null },
): Promise<Stripe.Subscription> {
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
  // first_paid_at tells a failed FIRST charge apart from a failed renewal (both get the 10-day grace;
  // the notices and the app wording differ). invoice.paid normally supplies it; if that event was
  // missed (or the endpoint is not subscribed to it yet), ask Stripe — once, while our row has none.
  let effectiveExtra = extra;
  if (!extra?.firstPaidAt && ["active", "past_due", "unpaid"].includes(sub.status)) {
    const { data: row, error: rowErr } = await sb().from("subscriptions")
      .select("first_paid_at").eq("stripe_subscription_id", sub.id).eq("is_platform_billing", true).maybeSingle();
    if (rowErr) throw new Error(`first_paid_at read failed: ${rowErr.message}`);
    if (!row?.first_paid_at) {
      effectiveExtra = { ...extra, firstPaidAt: await firstPaidAtFromStripe(getStripe(), sub.id) };
    }
  }
  await handleSubscriptionEvent(sub, effectiveExtra);
  return sub;
}

// Re-sync for an invoice event; a subscription Stripe no longer has at all (deleted test data) is
// acknowledged rather than retried forever.
async function syncForInvoice(subId: string, extra?: { firstPaidAt?: string | null }): Promise<boolean> {
  try {
    await syncLiveSubscription(subId, null, undefined, extra);
    return true;
  } catch (e) {
    if ((e as { code?: string }).code === "resource_missing") {
      console.warn("invoice event for a subscription Stripe no longer has", subId);
      return false;
    }
    throw e;
  }
}

// Webhook payloads are rendered in the ENDPOINT's API version, not the SDK's: from 2025-03-31
// (basil) Stripe moved invoice.subscription to invoice.parent.subscription_details.subscription.
// Read both, so an endpoint on a newer version does not silently drop every invoice event.
function invoiceSubscriptionId(inv: Stripe.Invoice): string | null {
  const idOf = (v: unknown): string | null =>
    typeof v === "string" ? v : (v && typeof v === "object" && typeof (v as { id?: unknown }).id === "string") ? (v as { id: string }).id : null;
  const legacy = idOf((inv as { subscription?: unknown }).subscription);
  if (legacy) return legacy;
  const parent = (inv as { parent?: { subscription_details?: { subscription?: unknown } | null } | null }).parent;
  return idOf(parent?.subscription_details?.subscription);
}

// Money collected. The first invoice with amount_paid > 0 stamps first_paid_at (a $0 trial-start or
// anchor invoice does not count), then the live subscription is re-synced (past_due → active lifts
// the lock). An invoice with no subscription (one-off) is not ours to handle here.
async function handleInvoicePaid(inv: Stripe.Invoice) {
  const subId = invoiceSubscriptionId(inv);
  if (!subId) return;
  const paidAt = inv.status_transitions?.paid_at ?? inv.created;
  const firstPaidAt = (inv.amount_paid ?? 0) > 0 ? new Date(paidAt * 1000).toISOString() : null;
  if (!(await syncForInvoice(subId, { firstPaidAt }))) return;
  // Money collected: the failure episode is over. last_payment_failed_at marks an UNCURED failure (a
  // subscription Stripe then cancels stays locked on it), so it is cleared once a charge succeeds.
  if (firstPaidAt) {
    const { error } = await sb().from("subscriptions")
      .update({ last_payment_failed_at: null })
      .eq("stripe_subscription_id", subId)
      .eq("is_platform_billing", true)
      .not("last_payment_failed_at", "is", null);
    if (error) throw new Error(`last_payment_failed_at clear failed: ${error.message}`);
  }
}

async function handleInvoicePaymentFailed(inv: Stripe.Invoice) {
  const subId = invoiceSubscriptionId(inv);
  if (!subId) return;
  if (!(await syncForInvoice(subId))) return;
  const { error } = await sb().from("subscriptions")
    .update({ last_payment_failed_at: new Date(inv.created * 1000).toISOString() })
    .eq("stripe_subscription_id", subId)
    .eq("is_platform_billing", true);
  if (error) throw new Error(`last_payment_failed_at write failed: ${error.message}`);
}

// Stripe fires this 3 days before trial end. Email the billing contact (the Stripe customer's email)
// what will happen: the first charge date if a payment method is on file, otherwise that the
// workspace locks at trial end until a card is added. Idempotent per subscription + trial end.
async function handleTrialWillEnd(subEvent: Stripe.Subscription) {
  const sub = await syncLiveSubscription(subEvent.id, subEvent);
  if (sub.status !== "trialing" || !sub.trial_end) return; // trial already over or cancelled
  const { getStripe } = await import("../_shared/stripe.ts");
  const stripe = getStripe();
  const customerId = typeof sub.customer === "string" ? sub.customer : sub.customer?.id;
  if (!customerId) throw new Error(`trial_will_end ${sub.id}: no customer`);
  const customer = await stripe.customers.retrieve(customerId);
  if ((customer as { deleted?: boolean }).deleted) return;
  const email = (customer as Stripe.Customer).email;
  if (!email) {
    console.warn("trial_will_end: customer has no email; no reminder sent", { sub: sub.id });
    return;
  }
  const hasPaymentMethod = !!(sub.default_payment_method ||
    (customer as Stripe.Customer).invoice_settings?.default_payment_method ||
    (customer as Stripe.Customer).default_source);
  // The billing link goes to the app (APP_URL; no fallback: board task CFG2); appLink throws without it, and Stripe
  // retries.
  const r = await invokeInternalFunction<{ queued?: boolean; replayed?: boolean; reason?: string }>(
    sb(), "send-transactional-email", {
      templateName: "trial-ending",
      recipientEmail: email,
      idempotencyKey: `trial-will-end-${sub.id}-${sub.trial_end}`,
      templateData: {
        trialEndsAt: new Date(sub.trial_end * 1000).toISOString(),
        hasPaymentMethod,
        billingUrl: appLink("/settings/subscription"),
      },
    },
  );
  const settled = r.ok && (r.data?.queued === true || r.data?.replayed === true || r.data?.reason === "email_suppressed");
  if (!settled) throw new Error(`trial reminder not queued: ${r.error ?? JSON.stringify(r.data)}`);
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
    case "customer.subscription.trial_will_end":
      await handleTrialWillEnd(event.data.object as Stripe.Subscription);
      break;
    case "invoice.paid":
      await handleInvoicePaid(event.data.object as Stripe.Invoice);
      break;
    case "invoice.payment_failed":
      await handleInvoicePaymentFailed(event.data.object as Stripe.Invoice);
      break;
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

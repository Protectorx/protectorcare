// Stripe subscription → subscriptions row + tenants.plan. Shared by payments-webhook (events) and
// billing/resync (platform-admin repair: re-reads every live subscription from Stripe).
// Setting tenants.plan fires trg_tenant_plan_sync_modules, which reallocates modules.
import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import type Stripe from "npm:stripe@17.5.0";
import { keepsPaidPlan } from "./billing-grace.ts";

export { keepsPaidPlan };

// billing plan_code → tenants.plan enum (free | starter | professional | business | enterprise)
//
// 'starter' used to fall through to 'free' here, which meant a customer who actually PAID for
// Starter was entitled to the free module set — no compliance docs, no family portal, no claiming,
// no rostering — despite all four being advertised on the tier. It now maps to its own tier.
//
// Pricing v3 adds 'business' (A$899) between Growth and Enterprise, and RETIRES multi_segment;
// legacy multi_segment rows resolve to business, the nearest live tier, which carries the module
// set Growth used to have.
export function tenantPlanForCode(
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
async function syncTenantSubscription(sb: () => SupabaseClient, fields: {
  tenant_id: string;
  plan_code: string;
  status: string;
  stripe_customer_id?: string | null;
  stripe_subscription_id?: string | null;
  current_period_end?: string | null;
  billing_cycle?: string | null;
  seats?: number | null;
  has_schedule?: boolean;
  trial_ends_at?: string | null;
  first_paid_at?: string | null;
}) {
  const { data: existing } = await sb()
    .from("subscriptions")
    .select("id, status, stripe_subscription_id, pending_plan_code, past_due_since, first_paid_at")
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
  // Failed payment: remember when it started (first failure), clear once paid again. 'unpaid' (Stripe
  // still holding the open invoice) continues the same episode, so the 10-day grace is measured from the
  // first failure either way.
  const failing = fields.status === "past_due" || fields.status === "unpaid";
  const pastDueSince = failing
    ? ((existing?.past_due_since as string | null) ?? new Date().toISOString())
    : null;
  payload.past_due_since = pastDueSince;

  // A scheduled downgrade (billing/change-plan) is done once the subscription is on that plan, or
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
  // Stripe's trial end (first charge date) while trialing; cleared once the trial is over.
  if (fields.trial_ends_at !== undefined) payload.trial_ends_at = fields.trial_ends_at;
  // First money collected: set once, never moved (invoice.paid supplies it).
  const firstPaidAt = (existing?.first_paid_at as string | null | undefined) ?? fields.first_paid_at ?? null;
  if (!existing?.first_paid_at && fields.first_paid_at) payload.first_paid_at = fields.first_paid_at;

  // Write errors must fail the webhook (500) so Stripe retries — they used to be ignored, leaving
  // tenants.plan out of step with what the customer pays for.
  const { error: subErr } = existing
    ? await sb().from("subscriptions").update(payload).eq("id", existing.id)
    : await sb().from("subscriptions").insert({ tenant_id: fields.tenant_id, is_platform_billing: true, ...payload });
  if (subErr) throw new Error(`subscriptions write failed: ${subErr.message}`);

  // Set tenants.plan → triggers module reallocation. Only write when it changes
  // (the trigger keys off a DISTINCT plan).
  // past_due / unpaid keep the paid plan for GRACE_MS (10 days) from the first failure, the first
  // charge after the trial included (keepsPaidPlan). After that, or once Stripe cancels, → free, and the
  // app shows "Activate your subscription" until a payment succeeds.
  const paid = keepsPaidPlan(fields.status, pastDueSince, firstPaidAt);
  const nextPlan = paid ? tenantPlanForCode(fields.plan_code) : "free";
  const { error: planErr } = await sb().from("tenants").update({ plan: nextPlan }).eq("id", fields.tenant_id).neq("plan", nextPlan);
  if (planErr) throw new Error(`tenants.plan write failed: ${planErr.message}`);

  // A subscription that counts as paid (including one inside the failed-payment grace) lifts the trial
  // paywall: clear the stamp expire_trials() set.
  if (fields.stripe_subscription_id && paid) {
    const { error: clearErr } = await sb().from("tenants").update({ trial_expired_at: null })
      .eq("id", fields.tenant_id).not("trial_expired_at", "is", null);
    if (clearErr) throw new Error(`trial_expired_at clear failed: ${clearErr.message}`);
  }
}

export async function handleSubscriptionEvent(
  sb: () => SupabaseClient, subObj: Stripe.Subscription, extra?: { firstPaidAt?: string | null },
) {
  const tenantId = (subObj.metadata?.tenant_id as string) || "";
  const item = subObj.items?.data?.[0];
  // The billed price is the truth: a plan switched by billing/change-plan or in the Stripe portal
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
  await syncTenantSubscription(sb, {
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
    trial_ends_at: subObj.status === "trialing" ? isoOrNull(subObj.trial_end) : null,
    first_paid_at: extra?.firstPaidAt ?? null,
  });
}

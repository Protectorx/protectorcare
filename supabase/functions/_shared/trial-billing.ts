// 30-day free trial → Stripe Checkout terms (owner decision 2026-09-29). Pure, so vitest can test it.
//
// The trial starts when the workspace is created (tenants.trial_ends_at = created + 30 days) and the
// billing cycle is anchored to the END of that trial, i.e. to the signup day + 30 days. Stripe does the
// timing natively — no custom timers:
//
//   ≥ 48 h of trial left  → subscription_data.trial_end = trial end. Stripe keeps the subscription
//                           'trialing', charges the card on file at trial end, and that becomes the
//                           billing-cycle anchor. (Checkout refuses a trial_end under 48 h out.)
//   < 48 h left (> 90 min) → billing_cycle_anchor = trial end with proration_behavior 'none': nothing is
//                           charged until the trial end, first full charge on it — same anchor.
//   trial already over    → billing_cycle_anchor = the next monthly (or yearly) anniversary of the trial
//                           end, with proration: today's charge covers up to that date, and the cycle
//                           stays on the signup-day anchor. If that anniversary is under 90 minutes away the
//                           cycle simply starts now (the anchor must still be in the future when the
//                           one-hour Checkout session is completed).

export type BillingInterval = "month" | "year";

export type CheckoutTrialTerms =
  | { kind: "trial"; trial_end: number }
  | { kind: "anchor_free"; billing_cycle_anchor: number; proration_behavior: "none" }
  | { kind: "anchor_prorated"; billing_cycle_anchor: number; proration_behavior: "create_prorations" }
  | { kind: "none" };

const HOUR = 3600_000;
export const STRIPE_MIN_TRIAL_MS = 48 * HOUR;
// Stripe checks trial_end against ITS clock when the session is created: keep a margin so a
// borderline trial is not refused outright.
const TRIAL_MARGIN_MS = 15 * 60_000;
/**
 * Sessions carrying a billing_cycle_anchor expire after this long (stripe-checkout sets expires_at;
 * Stripe's minimum is 30 minutes). The anchor must still be in the future when the customer
 * completes the session, so an anchor is only used when it is further out than this plus a margin.
 */
export const ANCHOR_SESSION_TTL_MS = HOUR;
const ANCHOR_MIN_LEAD_MS = ANCHOR_SESSION_TTL_MS + 30 * 60_000;

/** d + n months/years in UTC, clamped to the last day of a shorter month (as Stripe does). */
export function addInterval(d: Date, n: number, interval: BillingInterval): Date {
  const months = interval === "year" ? 12 * n : n;
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth() + months;
  const targetYear = y + Math.floor(m / 12);
  const targetMonth = ((m % 12) + 12) % 12;
  const lastDay = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  return new Date(Date.UTC(
    targetYear, targetMonth, Math.min(d.getUTCDate(), lastDay),
    d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds(),
  ));
}

const unix = (d: Date) => Math.floor(d.getTime() / 1000);

export function checkoutTrialTerms(trialEndsAt: string | null | undefined, now: Date, interval: BillingInterval): CheckoutTrialTerms {
  if (!trialEndsAt) return { kind: "none" };
  const end = new Date(trialEndsAt);
  if (Number.isNaN(end.getTime())) return { kind: "none" };
  const left = end.getTime() - now.getTime();

  if (left > STRIPE_MIN_TRIAL_MS + TRIAL_MARGIN_MS) return { kind: "trial", trial_end: unix(end) };
  if (left > ANCHOR_MIN_LEAD_MS) return { kind: "anchor_free", billing_cycle_anchor: unix(end), proration_behavior: "none" };

  // Trial over (or ending before a session could complete): next anniversary of the trial end that
  // is still in the future when the session expires.
  for (let k = 1; k <= 1200; k++) {
    const candidate = addInterval(end, k, interval);
    if (candidate.getTime() > now.getTime() + ANCHOR_MIN_LEAD_MS) {
      // Stripe allows the anchor at most one billing period out.
      if (candidate.getTime() > addInterval(now, 1, interval).getTime()) return { kind: "none" };
      return { kind: "anchor_prorated", billing_cycle_anchor: unix(candidate), proration_behavior: "create_prorations" };
    }
  }
  return { kind: "none" };
}

/** Checkout subscription_data fields for the terms (spread into stripe.checkout.sessions.create). */
export function subscriptionDataFor(terms: CheckoutTrialTerms): Record<string, unknown> {
  switch (terms.kind) {
    case "trial":
      return {
        trial_end: terms.trial_end,
        // Card removed during the trial → the subscription is cancelled at trial end instead of
        // turning into an unpaid invoice; the tenant then lands on "Activate your subscription".
        trial_settings: { end_behavior: { missing_payment_method: "cancel" } },
      };
    case "anchor_free":
    case "anchor_prorated":
      return { billing_cycle_anchor: terms.billing_cycle_anchor, proration_behavior: terms.proration_behavior };
    default:
      return {};
  }
}

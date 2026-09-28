// Pure billing-state rule shared by billing-sync (webhook + resync) and vitest.

// Mirrors public.billing_grace_period() (10 days: Stripe's day-7 retry + slack). expire_past_due()
// enforces the same cut-off hourly if no further webhook arrives.
export const GRACE_MS = 10 * 86400_000;

/**
 * Does this billing state keep the paid plan? active / trialing yes. past_due (or unpaid, while Stripe
 * still retries) for GRACE_MS from the first failure — the first charge after the trial and a renewal
 * alike (owner decision 2026-09-27: 10-day grace for every failed payment, then a lock until paid).
 * Mirrors public.billing_row_is_paid() (20260929090400). `firstPaidAt` no longer changes the answer;
 * it is kept in the signature for callers that report it.
 */
export function keepsPaidPlan(
  status: string, pastDueSince: string | null | undefined, _firstPaidAt?: string | null | undefined, now: number = Date.now(),
): boolean {
  if (status === "active" || status === "trialing") return true;
  if ((status !== "past_due" && status !== "unpaid") || !pastDueSince) return false;
  return now - new Date(pastDueSince).getTime() < GRACE_MS;
}

// Minimal Stripe shape so this module stays free of the npm import (vitest loads it).
interface PaidInvoiceLike { amount_paid?: number | null; created: number; status_transitions?: { paid_at?: number | null } | null }
interface InvoiceLister {
  invoices: { list(p: { subscription: string; status: "paid"; limit: number }): Promise<{ data: PaidInvoiceLike[] }> };
}

/** The earliest paid invoice with money in it, from a page of paid invoices (newest first). */
export function firstPaidAtFromInvoices(invoices: PaidInvoiceLike[]): string | null {
  const withMoney = invoices.filter((i) => (i.amount_paid ?? 0) > 0);
  const earliest = withMoney[withMoney.length - 1];
  return earliest ? new Date((earliest.status_transitions?.paid_at ?? earliest.created) * 1000).toISOString() : null;
}

/**
 * Has this subscription ever collected money, according to Stripe? Recovers first_paid_at when the
 * invoice.paid webhook was missed (or not yet subscribed to on the endpoint) — without it a paying
 * customer's first renewal failure would lock them out with no grace. Any paid invoice with money is
 * enough to know; the exact first date only matters for display.
 */
export async function firstPaidAtFromStripe(stripe: InvoiceLister, subscriptionId: string): Promise<string | null> {
  const page = await stripe.invoices.list({ subscription: subscriptionId, status: "paid", limit: 10 });
  return firstPaidAtFromInvoices(page.data);
}

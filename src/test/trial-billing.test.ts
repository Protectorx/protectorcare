import { describe, it, expect } from "vitest";
import { addInterval, checkoutTrialTerms, subscriptionDataFor, STRIPE_MIN_TRIAL_MS } from "../../supabase/functions/_shared/trial-billing";
import { firstPaidAtFromInvoices, firstPaidAtFromStripe, keepsPaidPlan } from "../../supabase/functions/_shared/billing-grace";

const NOW = new Date("2026-09-29T00:00:00Z");
const at = (ms: number) => new Date(NOW.getTime() + ms).toISOString();
const DAY = 86_400_000;
const unix = (iso: string) => Math.floor(new Date(iso).getTime() / 1000);

describe("30-day trial → Stripe Checkout terms", () => {
  it("≥48h of trial left: a native Stripe trial ending on the tenant's trial end", () => {
    const end = at(20 * DAY);
    const t = checkoutTrialTerms(end, NOW, "month");
    expect(t).toEqual({ kind: "trial", trial_end: unix(end) });
    expect(subscriptionDataFor(t)).toEqual({
      trial_end: unix(end),
      trial_settings: { end_behavior: { missing_payment_method: "cancel" } },
    });
  });

  it("under 48h left (Checkout refuses such a trial_end): free until trial end, anchored on it", () => {
    const end = at(STRIPE_MIN_TRIAL_MS - 60_000);
    const t = checkoutTrialTerms(end, NOW, "month");
    expect(t).toEqual({ kind: "anchor_free", billing_cycle_anchor: unix(end), proration_behavior: "none" });
    expect(subscriptionDataFor(t)).toEqual({ billing_cycle_anchor: unix(end), proration_behavior: "none" });
  });

  it("just over 48h left is still an anchor, not a trial Stripe might refuse on its own clock", () => {
    const end = at(STRIPE_MIN_TRIAL_MS + 5 * 60_000);
    expect(checkoutTrialTerms(end, NOW, "month").kind).toBe("anchor_free");
  });

  it("an hour of trial left: too close for an anchor the one-hour session could overrun → cycle starts now", () => {
    // The next anniversary would be more than one period out, which Stripe does not allow as an
    // anchor; the subscription simply starts on activation (an hour early, never twice).
    expect(checkoutTrialTerms(at(60 * 60_000), NOW, "month")).toEqual({ kind: "none" });
  });

  it("trial over: prorated today, cycle anchored on the next monthly anniversary of the trial end", () => {
    const end = "2026-09-10T03:00:00.000Z"; // trial ended 19 days ago
    const t = checkoutTrialTerms(end, NOW, "month");
    expect(t).toEqual({ kind: "anchor_prorated", billing_cycle_anchor: unix("2026-10-10T03:00:00.000Z"), proration_behavior: "create_prorations" });
  });

  it("trial long over: skips to the first anniversary still in the future", () => {
    const t = checkoutTrialTerms("2026-05-15T00:00:00.000Z", NOW, "month");
    expect(t).toMatchObject({ kind: "anchor_prorated", billing_cycle_anchor: unix("2026-10-15T00:00:00.000Z") });
  });

  it("annual plans anchor on the yearly anniversary", () => {
    const t = checkoutTrialTerms("2026-08-01T00:00:00.000Z", NOW, "year");
    expect(t).toMatchObject({ kind: "anchor_prorated", billing_cycle_anchor: unix("2027-08-01T00:00:00.000Z") });
  });

  it("an anniversary under an hour away: the cycle just starts now", () => {
    const t = checkoutTrialTerms("2026-08-29T00:30:00.000Z", NOW, "month"); // next = 2026-09-29T00:30Z, 30 min away
    expect(t).toEqual({ kind: "none" });
    expect(subscriptionDataFor(t)).toEqual({});
  });

  it("no trial clock (exempt tenants) or garbage → no special terms", () => {
    expect(checkoutTrialTerms(null, NOW, "month").kind).toBe("none");
    expect(checkoutTrialTerms("not a date", NOW, "month").kind).toBe("none");
  });

  it("month arithmetic clamps to the end of shorter months, like Stripe", () => {
    expect(addInterval(new Date("2026-01-31T05:00:00Z"), 1, "month").toISOString()).toBe("2026-02-28T05:00:00.000Z");
    expect(addInterval(new Date("2026-01-31T05:00:00Z"), 2, "month").toISOString()).toBe("2026-03-31T05:00:00.000Z");
    expect(addInterval(new Date("2028-02-29T00:00:00Z"), 1, "year").toISOString()).toBe("2029-02-28T00:00:00.000Z");
    expect(addInterval(new Date("2026-11-15T00:00:00Z"), 3, "month").toISOString()).toBe("2027-02-15T00:00:00.000Z");
  });
});

describe("keepsPaidPlan — 10-day grace for every failed payment (owner decision 2026-09-27)", () => {
  const now = NOW.getTime();
  it("active and trialing keep the plan", () => {
    expect(keepsPaidPlan("active", null, null, now)).toBe(true);
    expect(keepsPaidPlan("trialing", null, null, now)).toBe(true);
  });
  it("a failed renewal: grace for 10 days from the first failure", () => {
    expect(keepsPaidPlan("past_due", at(-3 * DAY), at(-40 * DAY), now)).toBe(true);
    expect(keepsPaidPlan("past_due", at(-11 * DAY), at(-40 * DAY), now)).toBe(false);
  });
  it("a failed FIRST charge after the trial gets the same 10-day grace", () => {
    expect(keepsPaidPlan("past_due", at(-1 * DAY), null, now)).toBe(true);
    expect(keepsPaidPlan("past_due", at(-9.9 * DAY), null, now)).toBe(true);
    expect(keepsPaidPlan("past_due", at(-10 * DAY - 1), null, now)).toBe(false);
  });
  it("unpaid continues the same episode (grace from the first failure)", () => {
    expect(keepsPaidPlan("unpaid", at(-4 * DAY), null, now)).toBe(true);
    expect(keepsPaidPlan("unpaid", at(-12 * DAY), null, now)).toBe(false);
    expect(keepsPaidPlan("unpaid", null, null, now)).toBe(false);
  });
  it("canceled / incomplete / paused never keep it", () => {
    for (const s of ["canceled", "incomplete", "incomplete_expired", "paused"]) {
      expect(keepsPaidPlan(s, at(-1 * DAY), at(-40 * DAY), now)).toBe(false);
    }
  });
});

describe("first_paid_at recovered from Stripe (missed invoice.paid)", () => {
  const inv = (amount: number, paidAt: number | null, created = 1_700_000_000) =>
    ({ amount_paid: amount, created, status_transitions: { paid_at: paidAt } });
  it("earliest paid invoice with money; $0 trial/anchor invoices do not count", () => {
    // newest first, as Stripe lists them
    const list = [inv(5000, 1_760_000_000), inv(5000, 1_750_000_000), inv(0, 1_740_000_000)];
    expect(firstPaidAtFromInvoices(list)).toBe(new Date(1_750_000_000 * 1000).toISOString());
    expect(firstPaidAtFromInvoices([inv(0, 1_740_000_000)])).toBeNull();
    expect(firstPaidAtFromInvoices([])).toBeNull();
    expect(firstPaidAtFromInvoices([inv(100, null, 1_730_000_000)])).toBe(new Date(1_730_000_000 * 1000).toISOString());
  });
  it("asks Stripe for this subscription's paid invoices", async () => {
    const calls: unknown[] = [];
    const stripe = { invoices: { list: async (p: { subscription: string; status: "paid"; limit: number }) => { calls.push(p); return { data: [inv(900, 1_750_000_000)] }; } } };
    expect(await firstPaidAtFromStripe(stripe, "sub_1")).toBe(new Date(1_750_000_000 * 1000).toISOString());
    expect(calls).toEqual([{ subscription: "sub_1", status: "paid", limit: 10 }]);
  });
});

// Subcontractor claim review (SPEC fix/subcontractor-claim-two-legs): one gate, two people, money once. The
// screen follows the server's next_leg_for_me, shows each model's amount, and never reports success for a
// result the server didn't confirm.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createElement as h, type ReactNode } from "react";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  amountChangeWarning, amountClearsOtherSignOff, asAmount, billingReasonText, claimAction, claimAmount, claimItem,
  feePreview, initialGross, isDraftInvoiceNumber, legChips, modelOf, parseGross, reviewArgs, reviewErrorText, reviewMode,
  reviewToast, round2, shiftAuthToast, signingLeg, type ReviewClaim, type ReviewResult,
} from "@/lib/subcontractor-claims";
import { rpcMessage } from "@/lib/admin-design";

// ── Page harness (the page tests are at the bottom; the pure-rule tests don't touch these mocks) ─────────────────
type Res = { data: unknown; error: { message: string } | null };
const rpc: Record<string, Res> = {};
let operator = false;
const chain = (): Record<string, unknown> => {
  const c: Record<string, unknown> = {};
  for (const m of ["select", "eq", "in", "maybeSingle"]) c[m] = () => c;
  c.then = (ok: (r: Res) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(ok, bad);
  return c;
};
const dbRpcMock = vi.fn(async (fn: string, _args?: Record<string, unknown>): Promise<Res> => rpc[fn] ?? { data: [], error: null });
vi.mock("@/integrations/supabase/db", () => ({ dbUntyped: { from: () => chain() }, dbRpc: (fn: string, args?: Record<string, unknown>) => dbRpcMock(fn, args) }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ tenant: { id: "t1", is_platform: true }, aal: { current: "aal1" } }) }));
vi.mock("@/hooks/use-prtcas-operator", () => ({ usePrtcasOperator: () => operator }));
vi.mock("@/components/admin/Tier2StepUp", () => ({
  Tier2StepUp: () => null, useTier2Policy: () => ({ data: { dual_factor: false }, isError: false, isLoading: false }),
}));
vi.mock("react-helmet-async", () => ({ Helmet: () => null }));
vi.mock("@/components/ModuleHeader", () => ({ ModuleHeader: ({ title }: { title: string }) => h("h1", null, title) }));
const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }));
vi.mock("sonner", () => ({ toast: toastMock }));

import SubcontractorClaims from "@/pages/SubcontractorClaims";

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const wrap = (children: ReactNode) => h(QueryClientProvider, { client: qc }, h(MemoryRouter, null, children));
  return render(wrap(h(SubcontractorClaims)));
}

const claim = (o: Partial<ReviewClaim> = {}): ReviewClaim => ({
  id: "c1", participant_id: "p1", entity_id: "e1", shift_date: "2026-10-20", hours: 2, service_type: null,
  status: "pending_review", created_at: "2026-10-20T10:00:00Z", participant_name: "Sam", is_complex: false,
  entity_legal_name: "Acme Care Pty Ltd", entity_trading_name: null,
  delivery_model: "mirror", est_amount: 200, shift_amount: null, approved_gross: null,
  coordinator_done: false, prtcas_done: false, signed_by_me: null, next_leg_for_me: "coordinator",
  approved_item: null, blocked_reason: null,
  ...o,
});

const result = (o: Partial<ReviewResult> = {}): ReviewResult => ({
  status: "leg_recorded", model: "mirror", leg: "coordinator", coordinator_done: true, prtcas_done: false,
  approved_gross: 200, approved_item: null, amount_reset: false, item_reset: false, remittance_id: null, invoice_id: null,
  invoice_number: null, billing: null, billing_reason: null, ...o,
});

// The server's own texts (get_subcontractor_review_claims.blocked_reason / _subcontractor_claim_leg_refusal).
const SIGNED_COORD = "You signed the coordinator leg: another person must sign the PRTCAS leg";
const VISIT_PROBLEM = "The visit is now cancelled, not completed: this claim can't be authorised. Reject it, or correct the visit first.";
const WAITING_BILLING = "Both sign-offs are in: the visit is waiting to be billed";
const ITEM = "01_011_0107_1_1";
const DRAFT = "DRAFT-1010c6af-80c4-4098-896c-0b09a26181d0";

describe("amount shown per model", () => {
  it("space: the shift's price, read-only", () => {
    expect(claimAmount(claim({ delivery_model: "space", shift_amount: 150, est_amount: 999 })))
      .toEqual({ value: 150, note: "From the shift's price" });
    expect(claimAmount(claim({ delivery_model: "space", shift_amount: null })).value).toBeNull();
    expect(claimAmount(claim({ delivery_model: "space", shift_amount: null })).note).toMatch(/no price/);
  });
  it("mirror: the approved amount once set, else the suggestion", () => {
    expect(claimAmount(claim({ approved_gross: 180, est_amount: 200 }))).toEqual({ value: 180, note: "Approved at the first sign-off" });
    expect(claimAmount(claim({ approved_gross: null, est_amount: 200 }))).toEqual({ value: 200, note: "Suggested — not approved yet" });
    expect(claimAmount(claim({ approved_gross: null, est_amount: null })).value).toBeNull();
  });
  it("reads numeric columns sent as strings, and an unknown model shows no amount", () => {
    expect(asAmount("123.45")).toBe(123.45);
    expect(asAmount("")).toBeNull();
    expect(asAmount("abc")).toBeNull();
    expect(claimAmount(claim({ approved_gross: "180.50" })).value).toBe(180.5);
    expect(modelOf(claim({ delivery_model: null }))).toBeNull();
    expect(claimAmount(claim({ delivery_model: null })).value).toBeNull();
  });
});

describe("leg chips", () => {
  it("show each leg as done or pending, and mark the caller's own", () => {
    expect(legChips(claim({ coordinator_done: true, signed_by_me: "coordinator" })).map((c) => c.label))
      .toEqual(["Coordinator ✓ (you)", "PRTCAS pending"]);
    expect(legChips(claim({ coordinator_done: true, prtcas_done: true })).map((c) => c.label))
      .toEqual(["Coordinator ✓", "PRTCAS ✓"]);
  });
});

describe("the action follows next_leg_for_me", () => {
  it("labels the sign button with the server's leg", () => {
    expect(claimAction(claim({ next_leg_for_me: "coordinator" }))).toEqual({ kind: "sign", leg: "coordinator", label: "Sign as coordinator" });
    expect(claimAction(claim({ next_leg_for_me: "prtcas" }))).toEqual({ kind: "sign", leg: "prtcas", label: "Sign as PRTCAS" });
  });
  it("without blocked_reason (an older server) still says why the caller can't sign", () => {
    const signedCoord = claimAction(claim({ next_leg_for_me: null, coordinator_done: true, signed_by_me: "coordinator" }));
    expect(signedCoord).toEqual({ kind: "blocked", canReject: true, reason: "You signed the coordinator leg — another person must sign the PRTCAS leg." });
    const signedPrtcas = claimAction(claim({ next_leg_for_me: null, prtcas_done: true, signed_by_me: "prtcas" }));
    expect(signedPrtcas.kind === "blocked" && signedPrtcas.reason).toBe("You signed the PRTCAS leg — another person must sign the coordinator leg.");
    const notOperator = claimAction(claim({ next_leg_for_me: null, coordinator_done: true }));
    expect(notOperator.kind === "blocked" && notOperator.reason).toBe("Only a PRTCAS operator can sign the PRTCAS leg.");
  });
  it("offers no sign-off once both legs are in (space, waiting for billing), and nothing at all if the row didn't load", () => {
    const both = claimAction(claim({ delivery_model: "space", next_leg_for_me: null, coordinator_done: true, prtcas_done: true }));
    // The server still lets the claim be rejected (billing then refuses the shift) until the shift is invoiced.
    expect(both).toEqual({ kind: "blocked", canReject: true, reason: "Both sign-offs are recorded, but the shift hasn't been billed yet." });
    const skew = claimAction(claim({ delivery_model: null, next_leg_for_me: "coordinator" }));
    expect(skew).toMatchObject({ kind: "blocked", canReject: false });
  });
  it("trusts the server over roles: a non-null next leg is always signable", () => {
    // e.g. a PRTCAS company_admin is offered the PRTCAS leg; the page never re-derives it from roles.
    expect(claimAction(claim({ next_leg_for_me: "prtcas", coordinator_done: true })).kind).toBe("sign");
  });
  it("shows the server's blocked_reason as a sentence, and keeps reject open", () => {
    expect(claimAction(claim({ next_leg_for_me: null, coordinator_done: true, signed_by_me: "coordinator", blocked_reason: SIGNED_COORD })))
      .toEqual({ kind: "blocked", canReject: true, reason: `${SIGNED_COORD}.` });
    // the visit re-check: reject it or correct the visit (the server's sentence already ends with a full stop)
    expect(claimAction(claim({ next_leg_for_me: null, blocked_reason: VISIT_PROBLEM })))
      .toEqual({ kind: "blocked", canReject: true, reason: VISIT_PROBLEM });
    expect(claimAction(claim({ delivery_model: "space", next_leg_for_me: null, coordinator_done: true, prtcas_done: true, blocked_reason: WAITING_BILLING })))
      .toEqual({ kind: "blocked", canReject: true, reason: "Both sign-offs are in: the visit is waiting to be billed." });
  });
  it("an auditor login gets plain words and neither sign nor reject", () => {
    expect(claimAction(claim({ next_leg_for_me: null, blocked_reason: "auditor_login_cannot_sign" })))
      .toEqual({ kind: "blocked", canReject: false, reason: "Auditor logins can't sign off deliveries." });
  });
  it("a blocked_reason wins over a next leg (the server would refuse the sign-off)", () => {
    expect(claimAction(claim({ next_leg_for_me: "coordinator", blocked_reason: "auditor_login_cannot_sign" })).kind).toBe("blocked");
    expect(claimAction(claim({ next_leg_for_me: "prtcas", blocked_reason: VISIT_PROBLEM })).kind).toBe("blocked");
    expect(claimAction(claim({ next_leg_for_me: "prtcas", blocked_reason: "  " })).kind).toBe("sign");
  });
});

describe("support item (mirror)", () => {
  it("shows the agreed item once a leg exists, the item the first sign-off would record before, or none", () => {
    expect(claimItem(claim({ approved_item: ITEM }))).toBe(`Item ${ITEM}`);
    expect(claimItem(claim({ approved_item: ITEM, coordinator_done: true }))).toBe(`Agreed item ${ITEM}`);
    expect(claimItem(claim({ approved_item: ITEM, prtcas_done: true }))).toBe(`Agreed item ${ITEM}`);
    expect(claimItem(claim({ approved_item: null }))).toBe("No NDIS support item");
    expect(claimItem(claim({ approved_item: " " }))).toBe("No NDIS support item");
    // space: the item is the shift's own; nothing extra to show
    expect(claimItem(claim({ delivery_model: "space", approved_item: ITEM }))).toBeNull();
  });
});

describe("review dialog", () => {
  it("space has no amount box; mirror's first leg prefills the suggestion; the second shows the approved amount", () => {
    expect(reviewMode(claim({ delivery_model: "space" }))).toEqual({ kind: "space" });
    expect(initialGross(claim({ delivery_model: "space", shift_amount: 150, est_amount: 150 }))).toBe("");
    expect(reviewMode(claim())).toEqual({ kind: "mirror_first" });
    expect(initialGross(claim({ est_amount: 200 }))).toBe("200.00");
    expect(initialGross(claim({ est_amount: null }))).toBe("");
    expect(reviewMode(claim({ approved_gross: 180, coordinator_done: true }))).toEqual({ kind: "mirror_second", approved: 180 });
    expect(initialGross(claim({ approved_gross: 180, est_amount: 200 }))).toBe("180.00");
  });
  it("warns only when the second leg's amount differs from the approved one", () => {
    const second = claim({ approved_gross: 180, coordinator_done: true, next_leg_for_me: "prtcas" });
    expect(amountClearsOtherSignOff(second, "180")).toBe(false);
    expect(amountClearsOtherSignOff(second, "180.001")).toBe(false);
    expect(amountClearsOtherSignOff(second, "181")).toBe(true);
    expect(amountClearsOtherSignOff(second, "")).toBe(false);
    expect(amountClearsOtherSignOff(claim(), "250")).toBe(false);
  });
  it("after an amount change the button names the leg the server will re-pick (both legs open again)", () => {
    // PRTCAS already signed at $180; a second PRTCAS operator is offered the coordinator leg ...
    const c = claim({ approved_gross: 180, prtcas_done: true, next_leg_for_me: "coordinator" });
    expect(signingLeg(c, "180", true)).toBe("coordinator");
    // ... but a different amount clears the PRTCAS sign-off, and an operator then records the PRTCAS leg.
    expect(signingLeg(c, "250", true)).toBe("prtcas");
    expect(signingLeg(c, "250", false)).toBe("coordinator");
    expect(signingLeg(claim({ next_leg_for_me: null, coordinator_done: true, signed_by_me: "coordinator" }), "1", true)).toBeNull();
    expect(amountChangeWarning("prtcas", 250)).toBe(
      "Changing the amount clears the other sign-off. You'll sign the PRTCAS leg at $250.00, and a coordinator must then sign at that amount.");
  });
  it("accepts only amounts that stay above zero once rounded to cents (RSC-9)", () => {
    expect(parseGross("300")).toBe(300);
    expect(parseGross(" 12.345 ")).toBe(12.35);
    expect(parseGross("0.004")).toBeNull();
    expect(parseGross("0")).toBeNull();
    expect(parseGross("-5")).toBeNull();
    expect(parseGross("abc")).toBeNull();
    expect(parseGross("")).toBeNull();
  });
  it("previews the fee and remittance rounded like the server", () => {
    expect(feePreview(300, 0.18)).toEqual({ gross: 300, fee: 54, remit: 246 });
    expect(feePreview(100.05, 0.18)).toEqual({ gross: 100.05, fee: 18.01, remit: 82.04 });
  });
  it("rounds half away from zero on the decimal digits, as numeric round(x, 2) does", () => {
    expect(round2(12.345)).toBe(12.35);
    expect(round2(1.005)).toBe(1.01);
    expect(round2(-1.005)).toBe(-1.01);
    expect(round2(0.125)).toBe(0.13);
    // Every gross from $0.01 to $500.00 at the flat 18%: the fee matches exact integer-cent arithmetic.
    const wrong: number[] = [];
    for (let cents = 1; cents <= 50_000; cents++) {
      const exactFeeCents = Math.floor((cents * 18 + 50) / 100);
      const p = feePreview(cents / 100, 0.18);
      if (Math.round(p.fee * 100) !== exactFeeCents || Math.round(p.remit * 100) !== cents - exactFeeCents) wrong.push(cents);
    }
    expect(wrong).toEqual([]);
  });
});

describe("review_subcontractor_claim arguments", () => {
  const o = { gross: 300, feePct: 18, feeTier: "direct", note: "  ok  " };
  it("space never sends an amount — it comes from the shift's price", () => {
    expect(reviewArgs(claim({ delivery_model: "space" }), "authorize", o))
      .toEqual({ _claim_id: "c1", _decision: "authorize", _note: "ok", _gross: null, _fee_pct: null, _fee_tier: null });
  });
  it("mirror sends the rounded amount and the fee; rejecting sends none", () => {
    expect(reviewArgs(claim(), "authorize", { ...o, gross: 300.004 }))
      .toEqual({ _claim_id: "c1", _decision: "authorize", _note: "ok", _gross: 300, _fee_pct: 18, _fee_tier: "direct" });
    expect(reviewArgs(claim(), "reject", { ...o, note: "" }))
      .toEqual({ _claim_id: "c1", _decision: "reject", _note: null, _gross: null, _fee_pct: null, _fee_tier: null });
  });
  it("refuses to send a mirror sign-off without an amount", () => {
    expect(() => reviewArgs(claim(), "authorize", { ...o, gross: null })).toThrow(/above \$0\.00/);
    expect(() => reviewArgs(claim(), "authorize", { ...o, gross: 0.001 })).toThrow(/above \$0\.00/);
  });
});

describe("review toasts", () => {
  it("leg recorded says who signs next", () => {
    expect(reviewToast(result())).toEqual({ tone: "success", message: "Coordinator sign-off recorded — PRTCAS must sign next." });
    expect(reviewToast(result({ leg: "prtcas", coordinator_done: false, prtcas_done: true })))
      .toEqual({ tone: "success", message: "PRTCAS sign-off recorded — a coordinator must sign next." });
  });
  it("an amount reset is a warning that names the cleared sign-off", () => {
    const t = reviewToast(result({ leg: "prtcas", prtcas_done: true, coordinator_done: false, amount_reset: true, approved_gross: 250 }));
    expect(t.tone).toBe("warning");
    expect(t.message).toBe("PRTCAS sign-off recorded at $250.00. The amount changed, so the earlier sign-off was cleared — a coordinator must sign at the new amount.");
  });
  it("an item reset is a warning like the amount reset, naming the new item", () => {
    expect(reviewToast(result({ item_reset: true, approved_item: ITEM, approved_gross: 200 }))).toEqual({
      tone: "warning",
      message: `Coordinator sign-off recorded at $200.00 for item ${ITEM}. The visit's support item changed, so the earlier sign-off was cleared — PRTCAS must sign for the new item.`,
    });
    expect(reviewToast(result({ leg: "prtcas", coordinator_done: false, prtcas_done: true, item_reset: true, approved_item: null })).message)
      .toBe("PRTCAS sign-off recorded at $200.00 with no support item. The visit's support item changed, so the earlier sign-off was cleared — a coordinator must sign for the new item.");
    expect(reviewToast(result({ amount_reset: true, item_reset: true, approved_item: ITEM, approved_gross: 250 })).message)
      .toBe(`Coordinator sign-off recorded at $250.00 for item ${ITEM}. The amount and the support item changed, so the earlier sign-off was cleared — PRTCAS must sign at the new amount and item.`);
  });
  it("billing retried (both sign-offs were already in) is a warning with the reason, never a success", () => {
    expect(reviewToast(result({ status: "billing_retried", model: "space", leg: null, coordinator_done: true, prtcas_done: true,
      billing: { billed: false, reason: "billing_failed" }, billing_reason: "billing_failed" }))).toEqual({
      tone: "warning",
      message: "Both sign-offs were already recorded. Billing was tried again, but the shift wasn't billed.",
      description: "Billing failed and a billing alert was raised for the shift.",
    });
    expect(reviewToast(result({ status: "billing_retried", model: "space", leg: null, billing_reason: "no_unit_price" })).description).toBe("No price.");
  });
  it("billing failed at the second sign-off is a warning (billing_reason 'billing_failed')", () => {
    expect(reviewToast(result({ model: "space", leg: "prtcas", coordinator_done: true, prtcas_done: true,
      billing: { billed: false, reason: "billing_failed" }, billing_reason: "billing_failed" }))).toEqual({
      tone: "warning",
      message: "Both sign-offs are recorded, but the shift wasn't billed.",
      description: "Billing failed and a billing alert was raised for the shift.",
    });
    // a billing reason never rides on a success toast
    expect(reviewToast(result({ billing_reason: "billing_failed" })).tone).toBe("warning");
  });
  it("space authorised shows the billed total (C2), and a weekly draft without its placeholder number (C6)", () => {
    const t = reviewToast(result({ status: "authorized", model: "space", leg: "prtcas", prtcas_done: true, approved_gross: null,
      remittance_id: "r1", invoice_number: DRAFT, billing: { billed: true, invoice_number: DRAFT, total: "150.00" } }));
    expect(t).toEqual({ tone: "success", message: "Authorised at $150.00 — remittance created, added to the week's draft invoice." });
    expect(t.message).not.toContain("DRAFT-");
    // the total is billing's own (attendance), not the claim's estimate or approved_gross
    expect(reviewToast(result({ status: "authorized", model: "space", prtcas_done: true, approved_gross: 999, remittance_id: "r1",
      billing: { billed: true, invoice_number: "NDIS-0007", total: 150 } })).message).toBe("Authorised at $150.00 — remittance created, invoice NDIS-0007.");
    expect(reviewToast(result({ status: "authorized", model: "mirror", prtcas_done: true, remittance_id: "r1", invoice_number: DRAFT })).message)
      .toBe("Authorised at $200.00 — remittance created, added to the week's draft invoice.");
  });
  it("authorised names the remittance and invoice", () => {
    expect(reviewToast(result({ status: "authorized", prtcas_done: true, remittance_id: "r1", invoice_number: "NDIS-0042" })))
      .toEqual({ tone: "success", message: "Authorised at $200.00 — remittance created, invoice NDIS-0042." });
    expect(reviewToast(result({ status: "authorized", model: "space", prtcas_done: true, remittance_id: "r1", approved_gross: null,
      billing: { billed: true, invoice_number: "NDIS-0007" } })))
      .toEqual({ tone: "success", message: "Authorised — remittance created, invoice NDIS-0007." });
  });
  it("space authorised but not billed is a warning with the reason, never a success", () => {
    const t = reviewToast(result({ status: "authorized", model: "space", prtcas_done: true, remittance_id: null,
      billing: { billed: false, reason: "no_unit_price" } }));
    expect(t).toEqual({ tone: "warning", message: "Authorised, but the shift wasn't billed.", description: "No price." });
  });
  it("both legs in without billing is a warning with billing_reason", () => {
    const t = reviewToast(result({ model: "space", leg: "prtcas", prtcas_done: true, billing_reason: "no_engagement_for_service_date",
      billing: { billed: false, reason: "no_engagement_for_service_date" } }));
    expect(t.tone).toBe("warning");
    expect(t.description).toBe("No care plan covers the shift date.");
  });
  it("authorised without a remittance id is not reported as paid out", () => {
    expect(reviewToast(result({ status: "authorized", prtcas_done: true, remittance_id: null })).tone).toBe("warning");
  });
  it("rejected, and anything unexpected", () => {
    // Not "the shift is marked rejected": a space shift already authorised keeps that status; billing refuses the claim.
    expect(reviewToast(result({ status: "rejected", model: "mirror" }))).toEqual({ tone: "success", message: "Claim rejected — this visit won't be billed." });
    expect(reviewToast(result({ status: "rejected", model: "space" })).message).toBe("Claim rejected — this visit won't be billed.");
    expect(reviewToast(null).tone).toBe("warning");
    expect(reviewToast(result({ status: "reject" })).tone).toBe("warning");
    expect(reviewToast(result({ leg: null, coordinator_done: false })).tone).toBe("warning");
  });
});

describe("billing reasons and errors", () => {
  it("phrases the claim reasons bill_completed_shift returns", () => {
    expect(billingReasonText("awaiting_claim_review")).toMatch(/needs both sign-offs/);
    expect(billingReasonText("claim_not_submitted")).toMatch(/hasn't submitted/);
    expect(billingReasonText("claim_rejected")).toMatch(/rejected/);
    expect(billingReasonText("billed_through_prtcas_claim")).toMatch(/billed through its subcontractor claim/);
    expect(billingReasonText("billing_failed")).toMatch(/billing alert was raised/);
    expect(billingReasonText("remittance_not_created")).toMatch(/didn't create the subcontractor's remittance/);
    expect(billingReasonText("zero_total")).toBe("zero total");
    expect(billingReasonText(null)).toBe("no reason was given");
  });
  it("passes the server's message through, in words where the code is known", () => {
    expect(reviewErrorText("the same person cannot provide both authorization legs")).toBe("the same person cannot provide both authorization legs");
    expect(reviewErrorText("not_authorised")).toBe("You don't have permission to do that.");
    expect(reviewErrorText("already_reviewed")).toMatch(/already been decided/);
    expect(reviewErrorText("")).toBe("Something went wrong.");
  });
  it("puts the auditor refusal and prtcas_only into plain words", () => {
    expect(reviewErrorText("auditor_login_cannot_sign")).toBe("Auditor logins can't sign off deliveries.");
    expect(reviewErrorText(" auditor_login_cannot_sign ")).toBe("Auditor logins can't sign off deliveries.");
    expect(rpcMessage("prtcas_only")).toBe("Only PRTCAS operators can do that.");
    expect(reviewErrorText("prtcas_only")).toBe("Only PRTCAS operators can do that.");
  });
  it("recognises the weekly draft's placeholder number", () => {
    expect(isDraftInvoiceNumber(DRAFT)).toBe(true);
    expect(isDraftInvoiceNumber("NDIS-0042")).toBe(false);
    expect(isDraftInvoiceNumber(null)).toBe(false);
  });
});

describe("shift authorisation toasts", () => {
  it("says who signs next, and warns when an authorised shift wasn't billed", () => {
    expect(shiftAuthToast({ status: "pending", coordinator_done: true, provider_done: false }, "coordinator").message)
      .toBe("Coordinator sign-off recorded — PRTCAS must sign next.");
    expect(shiftAuthToast({ status: "pending", coordinator_done: false, provider_done: true }, "provider").message)
      .toBe("PRTCAS sign-off recorded — a coordinator must sign next.");
    expect(shiftAuthToast({ status: "authorized", billing: { billed: true, invoice_number: "NDIS-0003" } }, "provider"))
      .toEqual({ tone: "success", message: "Shift authorised and billed (NDIS-0003)." });
    expect(shiftAuthToast({ status: "authorized", billing: { billed: false, reason: "no_hours" } }, "provider"))
      .toEqual({ tone: "warning", message: "Shift authorised, but it wasn't billed.", description: "No hours." });
    expect(shiftAuthToast({ status: "authorized", billing: null }, "provider").message).toMatch(/hasn't been billed yet/);
    expect(shiftAuthToast(null, "coordinator").tone).toBe("warning");
  });
  it("a billing failure is a warning, not the 'not billed yet' info (C5)", () => {
    expect(shiftAuthToast({ status: "authorized", billing: { billed: false, reason: "billing_failed" } }, "coordinator")).toEqual({
      tone: "warning", message: "Shift authorised, but it wasn't billed.", description: "Billing failed and a billing alert was raised for the shift.",
    });
  });
  it("a weekly draft is named as the week's draft invoice, never by its placeholder (C6), with the billed total", () => {
    expect(shiftAuthToast({ status: "authorized", billing: { billed: true, invoice_number: DRAFT, total: 150 } }, "provider"))
      .toEqual({ tone: "success", message: "Shift authorised — $150.00 added to the week's draft invoice." });
    expect(shiftAuthToast({ status: "authorized", billing: { billed: true, invoice_number: DRAFT } }, "provider"))
      .toEqual({ tone: "success", message: "Shift authorised and added to the week's draft invoice." });
    expect(shiftAuthToast({ status: "authorized", billing: { billed: true, invoice_number: "NDIS-0003", total: "150.00" } }, "provider"))
      .toEqual({ tone: "success", message: "Shift authorised and billed at $150.00 (NDIS-0003)." });
  });
});

// ── The page ─────────────────────────────────────────────────────────────────────────────────────────────────────
describe("SubcontractorClaims page", () => {
  beforeEach(() => {
    for (const k of Object.keys(rpc)) delete rpc[k];
    operator = false;
    dbRpcMock.mockClear();
    Object.values(toastMock).forEach((f) => f.mockClear());
  });

  it("shows a load failure as an error, never as an empty list", async () => {
    rpc.get_subcontractor_review_claims = { data: null, error: { message: "permission denied for function get_subcontractor_review_claims" } };
    renderPage();
    expect(await screen.findByText("Couldn't load subcontractor claims")).toBeInTheDocument();
    expect(screen.queryByText("No delivery claims awaiting review.")).not.toBeInTheDocument();
  });

  it("rows show the model, the amount, the leg chips and the server's next leg — or why not", async () => {
    rpc.get_subcontractor_review_claims = { data: [
      claim({ id: "a", participant_name: "Ana", delivery_model: "space", shift_amount: 150, next_leg_for_me: "prtcas" }),
      claim({ id: "b", participant_name: "Ben", est_amount: 200, next_leg_for_me: "coordinator" }),
      claim({ id: "c", participant_name: "Cal", approved_gross: 180, coordinator_done: true, signed_by_me: "coordinator", next_leg_for_me: null,
        approved_item: ITEM, blocked_reason: SIGNED_COORD }),
    ], error: null };
    renderPage();
    const ana = (await screen.findByText(/Ana ·/)).closest("tr")!;
    expect(within(ana).getByText("PRTCAS space")).toBeInTheDocument();
    expect(within(ana).getByText("$150.00")).toBeInTheDocument();
    expect(within(ana).getByText("From the shift's price")).toBeInTheDocument();
    expect(within(ana).getByRole("button", { name: "Sign as PRTCAS" })).toBeInTheDocument();
    const ben = screen.getByText(/Ben ·/).closest("tr")!;
    expect(within(ben).getByText("Own workspace")).toBeInTheDocument();
    expect(within(ben).getByText("Suggested — not approved yet")).toBeInTheDocument();
    expect(within(ben).getByRole("button", { name: "Sign as coordinator" })).toBeInTheDocument();
    const cal = screen.getByText(/Cal ·/).closest("tr")!;
    expect(within(cal).getByText("Coordinator ✓ (you)")).toBeInTheDocument();
    expect(within(cal).getByText("PRTCAS pending")).toBeInTheDocument();
    expect(within(cal).getByText(`${SIGNED_COORD}.`)).toBeInTheDocument();
    expect(within(cal).getByText(`Agreed item ${ITEM}`)).toBeInTheDocument();
    expect(within(cal).queryByRole("button", { name: /Sign as/ })).not.toBeInTheDocument();
    expect(within(cal).getByRole("button", { name: "Reject…" })).toBeInTheDocument();
    expect(within(ben).getByText("No NDIS support item")).toBeInTheDocument();
    expect(within(ana).queryByText(/support item/i)).not.toBeInTheDocument();
  });

  it("an auditor login is told why, and offered neither sign-off nor reject", async () => {
    rpc.get_subcontractor_review_claims = { data: [
      claim({ participant_name: "Ana", next_leg_for_me: null, blocked_reason: "auditor_login_cannot_sign" }),
    ], error: null };
    renderPage();
    const row = (await screen.findByText(/Ana ·/)).closest("tr")!;
    expect(within(row).getByText("Auditor logins can't sign off deliveries.")).toBeInTheDocument();
    expect(within(row).queryByRole("button")).not.toBeInTheDocument();
  });

  it("a claim whose visit changed shows the server's reason and can still be rejected", async () => {
    rpc.get_subcontractor_review_claims = { data: [claim({ delivery_model: "space", shift_amount: 150, next_leg_for_me: null, blocked_reason: VISIT_PROBLEM })], error: null };
    rpc.review_subcontractor_claim = { data: result({ status: "rejected", model: "space", leg: null }), error: null };
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Reject…" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(VISIT_PROBLEM)).toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: /Sign as/ })).not.toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Reject" }));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("Claim rejected — this visit won't be billed.", undefined));
    const call = dbRpcMock.mock.calls.find(([fn]) => fn === "review_subcontractor_claim")!;
    expect(call[1]).toMatchObject({ _decision: "reject", _gross: null });
  });

  it("mirror dialog shows the agreed support item; an item reset is a warning toast", async () => {
    operator = true;
    rpc.get_subcontractor_review_claims = { data: [claim({ approved_gross: 180, approved_item: ITEM, coordinator_done: true, next_leg_for_me: "prtcas" })], error: null };
    rpc.review_subcontractor_claim = { data: result({ leg: "prtcas", coordinator_done: false, prtcas_done: true, approved_gross: 180,
      item_reset: true, approved_item: "04_104_0125_6_1" }), error: null };
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Sign as PRTCAS" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(`${ITEM} (agreed at the coordinator sign-off)`)).toBeInTheDocument();
    expect(within(dialog).getByText(/support item has changed since then, signing clears the other sign-off/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Sign as PRTCAS" }));
    await waitFor(() => expect(toastMock.warning).toHaveBeenCalled());
    expect(toastMock.warning.mock.calls[0][0]).toBe(
      "PRTCAS sign-off recorded at $180.00 for item 04_104_0125_6_1. The visit's support item changed, so the earlier sign-off was cleared — a coordinator must sign for the new item.");
    expect(toastMock.success).not.toHaveBeenCalled();
  });

  it("mirror first leg with no current price-guide item says so in the dialog", async () => {
    rpc.get_subcontractor_review_claims = { data: [claim({ est_amount: 200, approved_item: null })], error: null };
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Sign as coordinator" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("None")).toBeInTheDocument();
    expect(within(dialog).getByText(/An NDIA-managed claim can't be billed without one/)).toBeInTheDocument();
  });

  it("space second sign-off: the success toast shows the billed total and no DRAFT- number", async () => {
    operator = true;
    rpc.get_subcontractor_review_claims = { data: [claim({ delivery_model: "space", shift_amount: 150, next_leg_for_me: "prtcas", coordinator_done: true })], error: null };
    rpc.review_subcontractor_claim = { data: result({ status: "authorized", model: "space", leg: "prtcas", prtcas_done: true, approved_gross: null,
      remittance_id: "r1", invoice_id: "i1", invoice_number: DRAFT, billing: { billed: true, invoice_number: DRAFT, total: 150 } }), error: null };
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Sign as PRTCAS" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Sign as PRTCAS" }));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("Authorised at $150.00 — remittance created, added to the week's draft invoice.", undefined));
  });

  it("billing_retried and billing_failed reach the reviewer as warnings", async () => {
    rpc.get_subcontractor_review_claims = { data: [claim({ delivery_model: "space", shift_amount: 150, next_leg_for_me: "coordinator", prtcas_done: true })], error: null };
    rpc.review_subcontractor_claim = { data: result({ status: "billing_retried", model: "space", leg: null, coordinator_done: true, prtcas_done: true,
      billing: { billed: false, reason: "billing_failed" }, billing_reason: "billing_failed" }), error: null };
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Sign as coordinator" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Sign as coordinator" }));
    await waitFor(() => expect(toastMock.warning).toHaveBeenCalledWith(
      "Both sign-offs were already recorded. Billing was tried again, but the shift wasn't billed.",
      { description: "Billing failed and a billing alert was raised for the shift." }));
    expect(toastMock.success).not.toHaveBeenCalled();
  });

  it("an auditor refusal from the server is shown in plain words", async () => {
    rpc.get_subcontractor_review_claims = { data: [claim({ est_amount: 200, next_leg_for_me: "coordinator" })], error: null };
    rpc.review_subcontractor_claim = { data: null, error: { message: "auditor_login_cannot_sign" } };
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Sign as coordinator" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Sign as coordinator" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("Auditor logins can't sign off deliveries."));
  });

  it("space: no amount box; signing sends no amount; authorised-but-unbilled is a warning", async () => {
    rpc.get_subcontractor_review_claims = { data: [claim({ delivery_model: "space", shift_amount: 150, next_leg_for_me: "prtcas", coordinator_done: true })], error: null };
    rpc.review_subcontractor_claim = { data: result({ status: "authorized", model: "space", leg: "prtcas", prtcas_done: true, approved_gross: null,
      billing: { billed: false, reason: "no_unit_price" } }), error: null };
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Sign as PRTCAS" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).queryByLabelText(/NDIS claimable amount/)).not.toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Sign as PRTCAS" }));
    await waitFor(() => expect(toastMock.warning).toHaveBeenCalledWith("Authorised, but the shift wasn't billed.", { description: "No price." }));
    expect(toastMock.success).not.toHaveBeenCalled();
    const call = dbRpcMock.mock.calls.find(([fn]) => fn === "review_subcontractor_claim")!;
    expect(call[1]).toMatchObject({ _claim_id: "c1", _decision: "authorize", _gross: null, _fee_pct: null, _fee_tier: null });
  });

  it("mirror second leg: shows the approved amount, warns that changing it clears the other sign-off", async () => {
    operator = true; // the server offers the PRTCAS leg only to a PRTCAS operator
    rpc.get_subcontractor_review_claims = { data: [claim({ approved_gross: 180, coordinator_done: true, next_leg_for_me: "prtcas" })], error: null };
    rpc.review_subcontractor_claim = { data: result({ leg: "prtcas", coordinator_done: false, prtcas_done: true, amount_reset: true, approved_gross: 250 }), error: null };
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Sign as PRTCAS" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/Approved at the coordinator sign-off/)).toBeInTheDocument();
    const input = within(dialog).getByLabelText(/NDIS claimable amount/) as HTMLInputElement;
    expect(input.value).toBe("180.00");
    expect(within(dialog).queryByText(/Changing the amount clears the other sign-off/)).not.toBeInTheDocument();
    fireEvent.change(input, { target: { value: "250" } });
    expect(within(dialog).getByText(/Changing the amount clears the other sign-off/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Sign as PRTCAS" }));
    await waitFor(() => expect(toastMock.warning).toHaveBeenCalled());
    expect(toastMock.warning.mock.calls[0][0]).toMatch(/earlier sign-off was cleared/);
    const call = dbRpcMock.mock.calls.find(([fn]) => fn === "review_subcontractor_claim")!;
    expect(call[1]).toMatchObject({ _decision: "authorize", _gross: 250, _fee_pct: 18 });
  });

  it("a PRTCAS operator who changes the amount is told they now sign the PRTCAS leg", async () => {
    operator = true;
    rpc.get_subcontractor_review_claims = { data: [claim({ approved_gross: 180, prtcas_done: true, next_leg_for_me: "coordinator" })], error: null };
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Sign as coordinator" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/Approved at the PRTCAS sign-off/)).toBeInTheDocument();
    fireEvent.change(within(dialog).getByLabelText(/NDIS claimable amount/), { target: { value: "250" } });
    expect(within(dialog).getByRole("button", { name: "Sign as PRTCAS" })).toBeInTheDocument();
    expect(within(dialog).getByText(/You'll sign the PRTCAS leg at \$250\.00, and a coordinator must then sign/)).toBeInTheDocument();
  });

  it("a server refusal is a toast.error with its message, not a success", async () => {
    rpc.get_subcontractor_review_claims = { data: [claim({ est_amount: 200, next_leg_for_me: "coordinator" })], error: null };
    rpc.review_subcontractor_claim = { data: null, error: { message: "the same person cannot provide both authorization legs" } };
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Sign as coordinator" }));
    const dialog = await screen.findByRole("dialog");
    expect((within(dialog).getByLabelText(/NDIS claimable amount/) as HTMLInputElement).value).toBe("200.00");
    fireEvent.click(within(dialog).getByRole("button", { name: "Sign as coordinator" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("the same person cannot provide both authorization legs"));
    expect(toastMock.success).not.toHaveBeenCalled();
  });

  it("shift card: the PRTCAS button follows the PRTCAS-operator check, and the copy says so", async () => {
    rpc.get_shifts_awaiting_authorization = { data: [{
      shift_id: "s1", shift_date: "2026-10-20", status: "completed", client_name: "Dee", employee_name: "Worker",
      provider_name: null, authorization_status: "pending", subcontractor_liability: false, coordinator_done: false, provider_done: false,
    }], error: null };
    const first = renderPage();
    expect(await screen.findByText(/Dee/)).toBeInTheDocument();
    expect(screen.getByText(/PRTCAS \(PRTCAS operator\)/)).toBeInTheDocument();
    expect(screen.getByText(/signed in the claims list above, not here/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Authorise (PRTCAS)" })).not.toBeInTheDocument();
    first.unmount();
    operator = true;
    renderPage();
    expect(await screen.findByRole("button", { name: "Authorise (PRTCAS)" })).toBeInTheDocument();
  });

  const authShift = {
    shift_id: "s1", shift_date: "2026-10-20", status: "completed", client_name: "Dee", employee_name: "Worker",
    provider_name: null, authorization_status: "pending", subcontractor_liability: false, coordinator_done: true, provider_done: false,
  };
  it("shift card: a billing failure is a warning; a weekly draft is named without its placeholder", async () => {
    operator = true;
    rpc.get_shifts_awaiting_authorization = { data: [authShift], error: null };
    rpc.authorize_shift = { data: { status: "authorized", coordinator_done: true, provider_done: true, billing: { billed: false, reason: "billing_failed" } }, error: null };
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Authorise (PRTCAS)" }));
    await waitFor(() => expect(toastMock.warning).toHaveBeenCalledWith("Shift authorised, but it wasn't billed.",
      { description: "Billing failed and a billing alert was raised for the shift." }));
    expect(toastMock.info).not.toHaveBeenCalled();
    rpc.authorize_shift = { data: { status: "authorized", coordinator_done: true, provider_done: true, billing: { billed: true, invoice_number: DRAFT, total: 150 } }, error: null };
    fireEvent.click(screen.getByRole("button", { name: "Authorise (PRTCAS)" }));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("Shift authorised — $150.00 added to the week's draft invoice.", undefined));
  });

  it("shift card: an auditor login's refusal is shown in plain words", async () => {
    rpc.get_shifts_awaiting_authorization = { data: [{ ...authShift, coordinator_done: false }], error: null };
    rpc.authorize_shift = { data: null, error: { message: "auditor_login_cannot_sign" } };
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Authorise (SC)" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("Auditor logins can't sign off deliveries."));
  });
});

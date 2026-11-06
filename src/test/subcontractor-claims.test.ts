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
  engagementProblemText, feePreview, initialGross, isDraftInvoiceNumber, itemChanged, itemChangeNotice, legChips, modelOf,
  parseGross, reviewArgs, reviewErrorText, reviewMode, reviewToast, round2, seenItem, shiftAuthToast, signingLeg,
  signOffsCleared, visitDateText, authorizeShiftArgs, authShiftAmount, authShiftItem, hoursText, rosterText, seenShiftItem, seenTotal,
  shiftAuthErrorToast, type AuthShift, type ReviewClaim, type ReviewResult,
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
const ITEM_B = "01_013_0107_1_1";
const DRAFT = "DRAFT-1010c6af-80c4-4098-896c-0b09a26181d0";

// Round 2, copied from the real server (rolled-back probe on the local DB with the migration applied,
// scratchpad rsc/fix2-ui/probe/ui_contract_probe.out). The money gate's engagement refusals: the claims list's
// blocked_reason and the review's error (23514) carry the same text.
const NO_PLAN = "No active plan of the participant covers 2026-10-16 (no_engagement_for_service_date): the claim can't be billed.";
const TWO_PLANS = "More than one active plan of the participant covers 2026-10-12 (ambiguous_engagement): the claim can't be billed.";
const NOT_CLAIMABLE = "The participant's engagement is not claimable on 2026-10-15 (classification_pending): the claim can't be billed.";
const NO_ROUTE = "The participant's engagement has no claim route on 2026-10-16: the claim can't be billed.";
const NDIA_NO_ITEM = "An NDIA-managed claim needs an NDIS support item on the visit: the claim can't be billed.";
// mc10: the coordinator signed at $200 on item A, then the subcontractor changed its visit to item B. The list row
// after a review call answered item_changed (the server cleared the sign-off; item_changed is false again), and
// the review's answer to that call.
const LIST_AFTER_ITEM_CHANGE: Partial<ReviewClaim> = {
  delivery_model: "mirror", est_amount: 200.0, shift_amount: null, approved_gross: 200.0, approved_item: ITEM_B,
  coordinator_done: false, prtcas_done: false, signed_by_me: null, next_leg_for_me: "prtcas", blocked_reason: null,
  item_changed: false,
};
const ITEM_CHANGED: ReviewResult = {
  leg: null, model: "mirror", status: "item_changed", billing: null, invoice_id: null, item_reset: true, prtcas_done: false,
  amount_reset: false, approved_item: ITEM_B, invoice_number: null, remittance_id: null, approved_gross: 200.0,
  billing_reason: null, coordinator_done: false,
};

// Round 3 (FIXES3 D4), copied from the real server: rolled-back probe on the local DB with migration 20261029120000
// as re-applied by the DB fixer (scratchpad rsc/fix3-ui/probe/d4_probe.out; ids and times dropped).
// A2: the list row for adm (a PRTCAS operator) after the item moved A → B — before any review call.
const LIST_ITEM_CHANGED: Partial<ReviewClaim> = {
  delivery_model: "mirror", est_amount: 200.0, shift_amount: null, approved_gross: 200.0, approved_item: ITEM_B,
  coordinator_done: false, prtcas_done: false, signed_by_me: null, next_leg_for_me: "prtcas", blocked_reason: null,
  item_changed: true, status: "pending_review",
};
// A3: adm sends _seen_item = ITEM_B and $220: the earlier sign-off is cleared and adm's leg is recorded on item B.
const ONE_CALL: ReviewResult = {
  leg: "prtcas", model: "mirror", status: "leg_recorded", billing: null, invoice_id: null, item_reset: true,
  prtcas_done: true, amount_reset: false, approved_item: ITEM_B, remittance_id: null, approved_gross: 220.0,
  billing_reason: null, invoice_number: null, coordinator_done: false,
};
// N1 / N2: the visit's item was removed after the coordinator's sign-off; the UI sends '' (no item).
const LIST_ITEM_REMOVED: Partial<ReviewClaim> = { ...LIST_ITEM_CHANGED, approved_item: null };
const ONE_CALL_NO_ITEM: ReviewResult = { ...ONE_CALL, approved_item: null, approved_gross: 200.0 };
// S3: the item moved again (B → C) between the list and the click: nothing recorded.
const ITEM_C = "01_012_0107_1_1";
const MOVED_AGAIN: ReviewResult = { ...ITEM_CHANGED, approved_item: ITEM_C };

describe("amount shown per model", () => {
  it("space: the shift's price, read-only", () => {
    expect(claimAmount(claim({ delivery_model: "space", shift_amount: 150, est_amount: 999 })))
      .toEqual({ value: 150, note: "From the shift's price" });
    expect(claimAmount(claim({ delivery_model: "space", shift_amount: null })).value).toBeNull();
    expect(claimAmount(claim({ delivery_model: "space", shift_amount: null })).note).toMatch(/no price/);
  });
  it("mirror: the approved amount once set, else the suggestion", () => {
    // (the server sends approved_gross with no sign-off counting only after an item change: see signOffsCleared)
    expect(claimAmount(claim({ approved_gross: 180, est_amount: 200, coordinator_done: true }))).toEqual({ value: 180, note: "Approved at the first sign-off" });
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
  it("the money gate's engagement refusals are put into plain words, and reject stays open (AZ1-F3)", () => {
    const blocked = (b: string) => claimAction(claim({ next_leg_for_me: null, blocked_reason: b }));
    expect(blocked(NO_PLAN)).toEqual({ kind: "blocked", canReject: true,
      reason: "No active plan of the participant covers the visit date (16 Oct 2026), so this claim can't be billed. Add or correct the participant's plan for that date, or reject the claim." });
    expect(blocked(TWO_PLANS)).toEqual({ kind: "blocked", canReject: true,
      reason: "More than one active plan of the participant covers the visit date (12 Oct 2026), so it isn't clear which plan to bill. Leave one active plan for that date, or reject the claim." });
    expect(blocked(NOT_CLAIMABLE)).toEqual({ kind: "blocked", canReject: true,
      reason: "The participant's plan can't be claimed on 15 Oct 2026: the care plan's NDIS plan management type isn't set. Fix the plan, or reject the claim." });
    expect(blocked(NO_ROUTE)).toEqual({ kind: "blocked", canReject: true,
      reason: "The participant's plan doesn't say how it is claimed on 16 Oct 2026, so this claim can't be billed. Set how the plan is claimed, or reject the claim." });
    expect(blocked(NDIA_NO_ITEM)).toEqual({ kind: "blocked", canReject: true,
      reason: "The participant's plan is NDIA-managed, so the claim needs an NDIS support item, and the visit has none that is in the price guide on its date. Ask the subcontractor to set the visit's support item, or reject the claim." });
    // no code or ISO date is ever shown
    for (const b of [NO_PLAN, TWO_PLANS, NOT_CLAIMABLE, NO_ROUTE, NDIA_NO_ITEM]) {
      const a = blocked(b);
      expect(a.kind === "blocked" && a.reason).not.toMatch(/_|\d{4}-\d{2}-\d{2}/);
    }
  });
  it("engagement texts: every classification reason has words; anything else is not an engagement refusal", () => {
    expect(engagementProblemText("The participant's engagement is not claimable on 2026-10-15 (classification_superseded): the claim can't be billed."))
      .toBe("The participant's plan can't be claimed on 15 Oct 2026: the plan classification for that date was replaced. Fix the plan, or reject the claim.");
    expect(engagementProblemText("The participant's engagement is not claimable on 2026-10-15 (no_classification): the claim can't be billed."))
      .toMatch(/: the care plan has no billing classification\. /);
    expect(engagementProblemText("The participant's engagement is not claimable on 2026-10-15 (config_missing): the claim can't be billed."))
      .toMatch(/: the plan's billing route is not configured\. /);
    // a reason with no words yet is still shown without underscores
    expect(engagementProblemText("The participant's engagement is not claimable on 2026-10-15 (classification_frozen): the claim can't be billed."))
      .toBe("The participant's plan can't be claimed on 15 Oct 2026: classification frozen. Fix the plan, or reject the claim.");
    expect(engagementProblemText(` ${NO_PLAN} `)).toMatch(/^No active plan of the participant covers the visit date \(16 Oct 2026\)/);
    expect(engagementProblemText(VISIT_PROBLEM)).toBeNull();
    expect(engagementProblemText(SIGNED_COORD)).toBeNull();
    expect(engagementProblemText(null)).toBeNull();
    // the visit-problem and leg texts are still shown as the server sends them
    expect(claimAction(claim({ next_leg_for_me: null, blocked_reason: VISIT_PROBLEM }))).toMatchObject({ reason: VISIT_PROBLEM });
    expect(visitDateText("2026-10-16")).toBe("16 Oct 2026");
    expect(visitDateText("2026-01-05")).toBe("5 Jan 2026");
    expect(visitDateText("2026-13-05")).toBe("2026-13-05");
    expect(visitDateText("soon")).toBe("soon");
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
  it("says the item changed before the click, and names the new item (D4)", () => {
    expect(claimItem(claim(LIST_ITEM_CHANGED))).toBe(`Item changed — now ${ITEM_B}`);
    expect(claimItem(claim(LIST_ITEM_REMOVED))).toBe("Item changed — now no NDIS support item");
    expect(claimItem(claim({ ...LIST_ITEM_CHANGED, approved_item: " " }))).toBe("Item changed — now no NDIS support item");
    // after the reset call (item_changed false again) it is an ordinary first sign-off on the item shown
    expect(claimItem(claim(LIST_AFTER_ITEM_CHANGE))).toBe(`Item ${ITEM_B}`);
  });
  it("item_changed counts only on a mirror claim, and only when the server says true", () => {
    expect(itemChanged(claim(LIST_ITEM_CHANGED))).toBe(true);
    expect(itemChanged(claim({ ...LIST_ITEM_CHANGED, item_changed: false }))).toBe(false);
    expect(itemChanged(claim({ ...LIST_ITEM_CHANGED, item_changed: null }))).toBe(false);
    expect(itemChanged(claim({ ...LIST_ITEM_CHANGED, item_changed: undefined }))).toBe(false);
    expect(itemChanged(claim({ ...LIST_ITEM_CHANGED, delivery_model: "space" }))).toBe(false);
    expect(itemChanged(claim({ ...LIST_ITEM_CHANGED, delivery_model: null }))).toBe(false);
  });
  it("the item the row displayed is what is sent back as _seen_item, '' for none", () => {
    expect(seenItem(claim(LIST_ITEM_CHANGED))).toBe(ITEM_B);
    expect(seenItem(claim({ approved_item: ` ${ITEM} ` }))).toBe(ITEM);
    expect(seenItem(claim({ approved_item: null }))).toBe("");
    expect(seenItem(claim({ approved_item: "  " }))).toBe("");
  });
});

describe("item change notice in the dialog (D4)", () => {
  it("an item_changed row: this sign-off starts over on the new item, at the amount entered", () => {
    expect(itemChangeNotice(claim(LIST_ITEM_CHANGED), true)).toBe(
      `The visit's support item changed after the earlier sign-off (it is now ${ITEM_B}). Your sign-off starts over on the new item: the earlier sign-off is cleared, yours is recorded at the amount below, and another person must then sign for item ${ITEM_B}.`);
    expect(itemChangeNotice(claim(LIST_ITEM_REMOVED), true)).toBe(
      "The visit's support item changed after the earlier sign-off (it now has no NDIS support item). Your sign-off starts over on the new item: the earlier sign-off is cleared, yours is recorded at the amount below, and another person must then sign it too.");
  });
  it("a dialog that can only reject doesn't promise a sign-off", () => {
    expect(itemChangeNotice(claim(LIST_ITEM_CHANGED), false)).toBe(
      `The visit's support item changed after the earlier sign-off (it is now ${ITEM_B}), so that sign-off no longer counts.`);
    expect(itemChangeNotice(claim(LIST_ITEM_REMOVED), false)).toBe(
      "The visit's support item changed after the earlier sign-off (it now has no NDIS support item), so that sign-off no longer counts.");
  });
  it("after the reset call it says two people must sign again; an ordinary claim has no notice", () => {
    const cleared = `The visit's support item changed after the earlier sign-off, so it no longer counts. Two people must sign again for item ${ITEM_B}.`;
    expect(itemChangeNotice(claim(LIST_AFTER_ITEM_CHANGE), true)).toBe(cleared);
    expect(itemChangeNotice(claim(LIST_AFTER_ITEM_CHANGE), false)).toBe(cleared);
    expect(itemChangeNotice(claim({ ...LIST_AFTER_ITEM_CHANGE, approved_item: null }), true))
      .toBe("The visit's support item changed after the earlier sign-off, so it no longer counts. Two people must sign again.");
    expect(itemChangeNotice(claim(), true)).toBeNull();
    expect(itemChangeNotice(claim({ approved_gross: 200, coordinator_done: true, approved_item: ITEM }), true)).toBeNull();
    expect(itemChangeNotice(claim({ delivery_model: "space", item_changed: true, approved_gross: 200 }), true)).toBeNull();
  });
  it("an item_changed row is a first sign-off: the amount box is required and prefilled with the earlier amount", () => {
    const c = claim(LIST_ITEM_CHANGED);
    expect(reviewMode(c)).toEqual({ kind: "mirror_first", earlier: 200 });
    expect(initialGross(c)).toBe("200.00");
    expect(amountClearsOtherSignOff(c, "250")).toBe(false);
    expect(claimAction(c)).toEqual({ kind: "sign", leg: "prtcas", label: "Sign as PRTCAS" });
    expect(claimAmount(c)).toEqual({ value: 200, note: "Approved before the item changed — sign again" });
    expect(legChips(c).map((l) => l.label)).toEqual(["Coordinator pending", "PRTCAS pending"]);
    // no amount: the one-call path can't be taken, so nothing is sent
    expect(() => reviewArgs(c, "authorize", { gross: null, feePct: 18, feeTier: "direct", note: "" })).toThrow(/above \$0\.00/);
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
  it("after the item changed (an agreed amount, no sign-off counting) it is a first sign-off again (AZ1-F2)", () => {
    const c = claim(LIST_AFTER_ITEM_CHANGE);
    expect(signOffsCleared(c)).toBe(true);
    expect(reviewMode(c)).toEqual({ kind: "mirror_first", earlier: 200 });
    // the earlier amount is only a suggestion: prefilled, and changing it clears nobody's sign-off
    expect(initialGross(c)).toBe("200.00");
    expect(amountClearsOtherSignOff(c, "250")).toBe(false);
    expect(signingLeg(c, "250", true)).toBe("prtcas");
    expect(claimAmount(c)).toEqual({ value: 200, note: "Approved before the item changed — sign again" });
    expect(claimItem(c)).toBe(`Item ${ITEM_B}`);
    expect(legChips(c).map((l) => l.label)).toEqual(["Coordinator pending", "PRTCAS pending"]);
    // not cleared: a leg counts, no amount yet, or a space claim
    expect(signOffsCleared(claim({ ...LIST_AFTER_ITEM_CHANGE, prtcas_done: true }))).toBe(false);
    expect(signOffsCleared(claim({ ...LIST_AFTER_ITEM_CHANGE, coordinator_done: true }))).toBe(false);
    expect(signOffsCleared(claim({ ...LIST_AFTER_ITEM_CHANGE, approved_gross: null }))).toBe(false);
    expect(signOffsCleared(claim({ ...LIST_AFTER_ITEM_CHANGE, delivery_model: "space", shift_amount: 200 }))).toBe(false);
    expect(reviewMode(claim({ approved_gross: null }))).toEqual({ kind: "mirror_first" });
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
      .toEqual({ _claim_id: "c1", _decision: "authorize", _note: "ok", _gross: null, _fee_pct: null, _fee_tier: null, _seen_item: "" });
  });
  it("mirror sends the rounded amount and the fee; rejecting sends none", () => {
    expect(reviewArgs(claim(), "authorize", { ...o, gross: 300.004 }))
      .toEqual({ _claim_id: "c1", _decision: "authorize", _note: "ok", _gross: 300, _fee_pct: 18, _fee_tier: "direct", _seen_item: "" });
    expect(reviewArgs(claim(), "reject", { ...o, note: "" }))
      .toEqual({ _claim_id: "c1", _decision: "reject", _note: null, _gross: null, _fee_pct: null, _fee_tier: null, _seen_item: "" });
  });
  it("always sends the support item the row displayed as _seen_item ('' for none) — D4", () => {
    expect(reviewArgs(claim(LIST_ITEM_CHANGED), "authorize", { ...o, gross: 220 }))
      .toEqual({ _claim_id: "c1", _decision: "authorize", _note: "ok", _gross: 220, _fee_pct: 18, _fee_tier: "direct", _seen_item: ITEM_B });
    expect(reviewArgs(claim(LIST_ITEM_REMOVED), "authorize", { ...o, gross: 200 })._seen_item).toBe("");
    expect(reviewArgs(claim({ approved_item: ITEM, coordinator_done: true, approved_gross: 200 }), "authorize", o)._seen_item).toBe(ITEM);
    expect(reviewArgs(claim(LIST_ITEM_CHANGED), "reject", o)._seen_item).toBe(ITEM_B);
    expect(reviewArgs(claim({ delivery_model: "space", approved_item: null }), "reject", o)._seen_item).toBe("");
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
  it("item_changed: a warning that nothing was recorded and both people must sign again for the new item", () => {
    expect(reviewToast(ITEM_CHANGED)).toEqual({
      tone: "warning",
      message: `The visit's support item changed after the earlier sign-off (it is now ${ITEM_B}), so the earlier sign-off was cleared. Your sign-off was not recorded.`,
      description: "Both people must sign again for the new item. Check the item and the amount, then sign.",
    });
    // a visit that now has no support item (allowed off the NDIA route)
    expect(reviewToast({ ...ITEM_CHANGED, approved_item: null }).message)
      .toBe("The visit's support item changed after the earlier sign-off (it now has no NDIS support item), so the earlier sign-off was cleared. Your sign-off was not recorded.");
    // never a success, whatever else the body says
    expect(reviewToast({ ...ITEM_CHANGED, coordinator_done: true, leg: "coordinator" }).tone).toBe("warning");
  });
  it("one call after an item change (leg_recorded, item_reset): recorded on the new item, the earlier sign-off cleared (D4)", () => {
    const desc = "The support item had changed, so the earlier sign-off was cleared and the claim started over on the new item.";
    expect(reviewToast(ONE_CALL)).toEqual({
      tone: "success", message: `PRTCAS sign-off recorded for item ${ITEM_B} at $220.00 — a coordinator must sign next.`, description: desc,
    });
    expect(reviewToast(ONE_CALL_NO_ITEM)).toEqual({
      tone: "success", message: "PRTCAS sign-off recorded with no NDIS support item at $200.00 — a coordinator must sign next.", description: desc,
    });
    expect(reviewToast({ ...ONE_CALL, leg: "coordinator", coordinator_done: true, prtcas_done: false, approved_gross: null }).message)
      .toBe(`Coordinator sign-off recorded for item ${ITEM_B} — PRTCAS must sign next.`);
    // without a leg the server's answer isn't a recorded sign-off
    expect(reviewToast({ ...ONE_CALL, leg: null }).tone).toBe("warning");
    // amount_reset still names the cleared sign-off (and stays a warning)
    expect(reviewToast(result({ amount_reset: true, approved_gross: 250 })).message)
      .toBe("Coordinator sign-off recorded at $250.00. The amount changed, so the earlier sign-off was cleared — PRTCAS must sign at the new amount.");
    expect(reviewToast(result({ item_reset: false, approved_item: ITEM_B }))).toEqual({ tone: "success", message: "Coordinator sign-off recorded — PRTCAS must sign next." });
  });
  it("the item moved again between the list and the click: the honest warning, nothing recorded", () => {
    expect(reviewToast(MOVED_AGAIN)).toEqual({
      tone: "warning",
      message: `The visit's support item changed after the earlier sign-off (it is now ${ITEM_C}), so the earlier sign-off was cleared. Your sign-off was not recorded.`,
      description: "Both people must sign again for the new item. Check the item and the amount, then sign.",
    });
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
  it("the headline follows billing.billed: a billed shift whose claim wasn't authorised is not called unbilled", () => {
    expect(reviewToast(result({ model: "space", leg: "prtcas", coordinator_done: true, prtcas_done: true,
      billing: { billed: true, existing: true, invoice_number: "NDIS-0007" }, billing_reason: "remittance_not_created" }))).toEqual({
      tone: "warning",
      message: "Both sign-offs are recorded and the shift was billed, but the claim wasn't authorised.",
      description: "Billing didn't create the subcontractor's remittance.",
    });
    expect(reviewToast(result({ status: "billing_retried", model: "space", leg: null, coordinator_done: true, prtcas_done: true,
      billing: { billed: true, existing: true }, billing_reason: "remittance_not_created" })).message)
      .toBe("Both sign-offs were already recorded. Billing was tried again: the shift is billed, but the claim wasn't authorised.");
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
  it("a visit awaiting re-authorisation has the same words as From Shifts (D10)", () => {
    expect(billingReasonText("awaiting_reauthorisation")).toBe(REAUTH);
  });
  it("passes the server's message through, in words where the code is known", () => {
    expect(reviewErrorText("the same person cannot provide both authorization legs")).toBe("the same person cannot provide both authorization legs");
    expect(reviewErrorText("not_authorised")).toBe("You don't have permission to do that.");
    expect(reviewErrorText("already_reviewed")).toMatch(/already been decided/);
    expect(reviewErrorText("")).toBe("Something went wrong.");
  });
  it("puts the review's engagement refusals and the missing-amount refusal into plain words", () => {
    expect(reviewErrorText(NO_PLAN)).toBe(engagementProblemText(NO_PLAN));
    expect(reviewErrorText(NDIA_NO_ITEM)).toMatch(/^The participant's plan is NDIA-managed/);
    expect(reviewErrorText(TWO_PLANS)).not.toContain("ambiguous_engagement");
    expect(reviewErrorText("a positive gross claim amount is required")).toBe("Enter an amount above $0.00 — this sign-off states the amount.");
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

// FIXES4 D10 / FIXES5 D12: the Shift authorisations card. Real bodies from the rolled-back round-5 probe on 54322
// (scratchpad rsc/fix5-ui/probe/d12_probe.sql -> d12_probe.out; vt/fixtures.py checks these copies are JSON-equal):
//   R6_QUEUE: the manager's list — u (never signed), r2 (completed at 2 h), r (pre-authorised at $200, the worker checked
//     out 20 min late: sign-offs cleared, $233 now), q_pre (not delivered: 2 h roster), q_np (no price), q_each (an item
//     billed per occurrence). R6_QUEUE_REREAD: r2's row after a manager raised it to 2.4 h.
//   R6_AMOUNT_CHANGED / R6_REJECT_AMOUNT_CHANGED: a sign-off / a rejection of r2 sent with the $200 the list had shown
//     (PostgREST's error body: code, message, details, hint). R6_AMOUNT_REQUIRED: a call with no amount.
//   R6_PENDING_240 / R6_AUTHORIZED_240: r2 signed twice at the $240 the re-read list showed (billed $240).
//   FRESH_1 / FRESH_2: r signed twice at the $233 the list showed (billed $233). R6_ALREADY: a click on r after that.
const REAUTH = "the sign-offs were cleared because the hours, price or support item changed — both people need to sign again (Subcontractor Claims → Shift authorisations)";
// Real round-6 bodies from the rolled-back probe on 54322 (scratchpad rsc/fix6-ui/probe/d17_probe.sql; vt/fixtures6.py
// checks these copies). The card sends what each row displayed: its total as a JSON number (0 for none) and its support
// item ('' for none) — R6_SENT is what the probe sent that way and the server accepted. u, r2, q_cents and r were
// delivered; the q_* rows not yet. After the list was read, r2 was raised to 2.4 h, q_race moved to a per-occurrence
// item at the same $100, q_set given an item and q_drop's item removed; q_clr's coordinator sign-off no longer covered
// what it bills when PRTCAS signed (a change no reset saw, simulated as the DB suite's IT6 does).
const R6_QUEUE = [{"unit": "H", "hours": 2.00, "total": 200.00, "status": "completed", "end_time": "11:00:00", "shift_id": "5694c1bd-44df-4887-968d-22355b1a3191", "shift_date": "2026-10-21", "start_time": "09:00:00", "unit_price": 100, "client_name": "RV Alice", "employee_name": "UI6 Sub Worker", "provider_done": false, "provider_name": "UI6 Subcontractor", "coordinator_done": false, "support_item_name": "Assistance With Self-Care Activities - Standard - Weekday Daytime", "support_item_number": "01_011_0107_1_1", "authorization_status": "pending", "subcontractor_liability": false}, {"unit": "H", "hours": 2.00, "total": 200.00, "status": "completed", "end_time": "11:00:00", "shift_id": "d2a1cbb8-cb61-4970-b902-5475c7a614ab", "shift_date": "2026-10-23", "start_time": "09:00:00", "unit_price": 100, "client_name": "RV Alice", "employee_name": "UI6 Sub Worker", "provider_done": false, "provider_name": "UI6 Subcontractor", "coordinator_done": false, "support_item_name": "Assistance With Self-Care Activities - Standard - Weekday Daytime", "support_item_number": "01_011_0107_1_1", "authorization_status": "pending", "subcontractor_liability": false}, {"unit": "H", "hours": 1.50, "total": 152.55, "status": "completed", "end_time": "08:30:00", "shift_id": "bc30b48a-9f29-4bcc-b758-eaca0fb00a67", "shift_date": "2026-10-25", "start_time": "07:00:00", "unit_price": 101.70, "client_name": "RV Alice", "employee_name": "UI6 Sub Worker", "provider_done": false, "provider_name": "UI6 Subcontractor", "coordinator_done": false, "support_item_name": "Assistance With Self-Care Activities - Standard - Weekday Daytime", "support_item_number": "01_011_0107_1_1", "authorization_status": "pending", "subcontractor_liability": false}, {"unit": "H", "hours": 2.33, "total": 233.00, "status": "completed", "end_time": "01:23:33.151092", "shift_id": "1bc86a2c-3c13-48f1-8633-8cc2f5190f3a", "shift_date": "2026-11-04", "start_time": "23:23:33.151092", "unit_price": 100, "client_name": "RV Alice", "employee_name": "UI6 Sub Worker", "provider_done": false, "provider_name": "UI6 Subcontractor", "coordinator_done": false, "support_item_name": "Assistance With Self-Care Activities - Standard - Weekday Daytime", "support_item_number": "01_011_0107_1_1", "authorization_status": "pending", "subcontractor_liability": false}, {"unit": "H", "hours": 2.00, "total": 200.00, "status": "scheduled", "end_time": "21:00:00", "shift_id": "e438d754-26a1-4b35-9e6a-3ab99dba076d", "shift_date": "2026-11-12", "start_time": "19:00:00", "unit_price": 100, "client_name": "RV Alice", "employee_name": "UI6 Sub Worker", "provider_done": false, "provider_name": "UI6 Subcontractor", "coordinator_done": false, "support_item_name": "Assistance With Self-Care Activities - Standard - Weekday Daytime", "support_item_number": "01_011_0107_1_1", "authorization_status": "pending", "subcontractor_liability": false}, {"unit": "H", "hours": 2.00, "total": null, "status": "scheduled", "end_time": "21:00:00", "shift_id": "3419c796-b624-427e-8b66-7df6f26bf57f", "shift_date": "2026-11-13", "start_time": "19:00:00", "unit_price": null, "client_name": "RV Alice", "employee_name": "UI6 Sub Worker", "provider_done": false, "provider_name": "UI6 Subcontractor", "coordinator_done": false, "support_item_name": "Assistance With Self-Care Activities - Standard - Weekday Daytime", "support_item_number": "01_011_0107_1_1", "authorization_status": "pending", "subcontractor_liability": false}, {"unit": "E", "hours": 2.00, "total": 100.00, "status": "scheduled", "end_time": "21:00:00", "shift_id": "4916b695-5505-44b3-98a8-8b4c195e4d8a", "shift_date": "2026-11-14", "start_time": "19:00:00", "unit_price": 100, "client_name": "RV Alice", "employee_name": "UI6 Sub Worker", "provider_done": false, "provider_name": "UI6 Subcontractor", "coordinator_done": false, "support_item_name": "UI6 per-occurrence item", "support_item_number": "UI6_EACH_ITEM", "authorization_status": "pending", "subcontractor_liability": false}, {"unit": "H", "hours": 2.00, "total": 200.00, "status": "scheduled", "end_time": "21:00:00", "shift_id": "f14193c4-7e57-4fe4-8180-1b6d75b149f2", "shift_date": "2026-11-15", "start_time": "19:00:00", "unit_price": 100, "client_name": "RV Alice", "employee_name": "UI6 Sub Worker", "provider_done": false, "provider_name": "UI6 Subcontractor", "coordinator_done": false, "support_item_name": null, "support_item_number": null, "authorization_status": "pending", "subcontractor_liability": false}, {"unit": "H", "hours": 2.00, "total": 200.00, "status": "scheduled", "end_time": "21:00:00", "shift_id": "191e2d4c-c879-4742-908d-bdb1a986d225", "shift_date": "2026-11-16", "start_time": "19:00:00", "unit_price": 100, "client_name": "RV Alice", "employee_name": "UI6 Sub Worker", "provider_done": false, "provider_name": "UI6 Subcontractor", "coordinator_done": false, "support_item_name": null, "support_item_number": "UI6 Free Text", "authorization_status": "pending", "subcontractor_liability": false}, {"unit": "H", "hours": 1.00, "total": 100.00, "status": "scheduled", "end_time": "20:00:00", "shift_id": "f161a992-40df-4a53-8a58-ab3d3cc02958", "shift_date": "2026-11-17", "start_time": "19:00:00", "unit_price": 100, "client_name": "RV Alice", "employee_name": "UI6 Sub Worker", "provider_done": false, "provider_name": "UI6 Subcontractor", "coordinator_done": false, "support_item_name": "Assistance With Self-Care Activities - Standard - Weekday Daytime", "support_item_number": "01_011_0107_1_1", "authorization_status": "pending", "subcontractor_liability": false}, {"unit": "H", "hours": 2.00, "total": 200.00, "status": "scheduled", "end_time": "21:00:00", "shift_id": "9fd7e857-02a6-47e4-b86d-00a15fec5e7b", "shift_date": "2026-11-18", "start_time": "19:00:00", "unit_price": 100, "client_name": "RV Alice", "employee_name": "UI6 Sub Worker", "provider_done": false, "provider_name": "UI6 Subcontractor", "coordinator_done": false, "support_item_name": null, "support_item_number": null, "authorization_status": "pending", "subcontractor_liability": false}, {"unit": "H", "hours": 2.00, "total": 200.00, "status": "scheduled", "end_time": "21:00:00", "shift_id": "4a34ba22-5fdf-4d30-9d79-6f5a338b5933", "shift_date": "2026-11-19", "start_time": "19:00:00", "unit_price": 100, "client_name": "RV Alice", "employee_name": "UI6 Sub Worker", "provider_done": false, "provider_name": "UI6 Subcontractor", "coordinator_done": false, "support_item_name": "Assistance With Self-Care Activities - Standard - Weekday Daytime", "support_item_number": "01_011_0107_1_1", "authorization_status": "pending", "subcontractor_liability": false}];
const R6_QUEUE_REREAD = [{"unit": "H", "hours": 2.40, "total": 240.00, "status": "completed", "end_time": "11:00:00", "shift_id": "d2a1cbb8-cb61-4970-b902-5475c7a614ab", "shift_date": "2026-10-23", "start_time": "09:00:00", "unit_price": 100, "client_name": "RV Alice", "employee_name": "UI6 Sub Worker", "provider_done": false, "provider_name": "UI6 Subcontractor", "coordinator_done": false, "support_item_name": "Assistance With Self-Care Activities - Standard - Weekday Daytime", "support_item_number": "01_011_0107_1_1", "authorization_status": "pending", "subcontractor_liability": false}];
const R6_AMOUNT_CHANGED = {"code": "23514", "hint": "Reload Subcontractor Claims → Shift authorisations and sign the amount it shows now.", "details": "The shift now bills 240.00; the amount shown was 200.", "message": "amount_changed"};
const R6_REJECT_AMOUNT_CHANGED = {"code": "23514", "hint": "Reload Subcontractor Claims → Shift authorisations and sign the amount it shows now.", "details": "The shift now bills 240.00; the amount shown was 200.", "message": "amount_changed"};
const R6_AMOUNT_REQUIRED = {"code": "22023", "hint": "Send the amount the shift was shown at (Subcontractor Claims → Shift authorisations), 0 when it has no price.", "details": null, "message": "amount_required"};
const R6_ITEM_REQUIRED = {"code": "22023", "hint": "Send the support item the shift was shown with (Subcontractor Claims → Shift authorisations), an empty text when it showed none.", "details": null, "message": "item_required"};
const R6_REJECT_ITEM_REQUIRED = {"code": "22023", "hint": "Send the support item the shift was shown with (Subcontractor Claims → Shift authorisations), an empty text when it showed none.", "details": null, "message": "item_required"};
const R6_PENDING_240 = {"status": "pending", "billing": null, "provider_done": false, "coordinator_done": true};
const R6_AUTHORIZED_240 = {"status": "authorized", "billing": {"unit": "H", "hours": 2.40, "total": 240.00, "billed": true, "fee_pct": 18.00, "quantity": 2.40, "config_key": "ndis.ndia_managed", "invoice_id": "23b157f2-83dc-4486-bd8d-967c5ee6f3a6", "week_start": "2026-10-19", "claim_route": "ndia_proda", "new_invoice": true, "week_closed": true, "line_item_id": "be93c173-beee-4a80-a6ae-47ee4d91701a", "budget_debited": true, "claim_on_issue": true, "invoice_number": "DRAFT-23b157f2-83dc-4486-bd8d-967c5ee6f3a6", "invoice_status": "draft", "ndis_claim_created": false, "remittance_created": true, "classification_version": "1"}, "provider_done": true, "coordinator_done": true};
const R6_NP_PENDING = {"status": "pending", "billing": null, "provider_done": false, "coordinator_done": true};
const R6_EACH_REJECTED = {"status": "rejected"};
const R6_NONE_PENDING = {"status": "pending", "billing": null, "provider_done": false, "coordinator_done": true};
const R6_FREE_PENDING = {"status": "pending", "billing": null, "provider_done": false, "coordinator_done": true};
const R6_CENTS_153 = {"code": "23514", "hint": "Reload Subcontractor Claims → Shift authorisations and sign the amount it shows now.", "details": "The shift now bills 152.55; the amount shown was 153.", "message": "amount_changed"};
const R6_CENTS_152_5 = {"code": "23514", "hint": "Reload Subcontractor Claims → Shift authorisations and sign the amount it shows now.", "details": "The shift now bills 152.55; the amount shown was 152.5.", "message": "amount_changed"};
const R6_CENTS_PENDING = {"status": "pending", "billing": null, "provider_done": false, "coordinator_done": true};
const R6_CENTS_QUEUE_ADM = [{"unit": "H", "hours": 1.50, "total": 152.55, "status": "completed", "end_time": "08:30:00", "shift_id": "bc30b48a-9f29-4bcc-b758-eaca0fb00a67", "shift_date": "2026-10-25", "start_time": "07:00:00", "unit_price": 101.70, "client_name": "RV Alice", "employee_name": "UI6 Sub Worker", "provider_done": false, "provider_name": "UI6 Subcontractor", "coordinator_done": true, "support_item_name": "Assistance With Self-Care Activities - Standard - Weekday Daytime", "support_item_number": "01_011_0107_1_1", "authorization_status": "pending", "subcontractor_liability": false}];
const R6_CENTS_AUTHORIZED = {"status": "authorized", "billing": {"unit": "H", "hours": 1.50, "total": 152.55, "billed": true, "fee_pct": 18.00, "quantity": 1.50, "config_key": "ndis.ndia_managed", "invoice_id": "23b157f2-83dc-4486-bd8d-967c5ee6f3a6", "week_start": "2026-10-19", "claim_route": "ndia_proda", "new_invoice": false, "week_closed": true, "line_item_id": "6b9d3c99-0fb8-45df-b443-5e99a90d1695", "budget_debited": true, "claim_on_issue": true, "invoice_number": "DRAFT-23b157f2-83dc-4486-bd8d-967c5ee6f3a6", "invoice_status": "draft", "ndis_claim_created": false, "remittance_created": true, "classification_version": "1"}, "provider_done": true, "coordinator_done": true};
const R6_ITEM_CHANGED = {"code": "23514", "hint": "Reload Subcontractor Claims → Shift authorisations and sign the support item it shows now.", "details": "The shift now bills on UI6_EACH_ITEM; the item shown was 01_011_0107_1_1.", "message": "item_changed"};
const R6_ITEM_SET = {"code": "23514", "hint": "Reload Subcontractor Claims → Shift authorisations and sign the support item it shows now.", "details": "The shift now bills on 01_011_0107_1_1; the item shown was no support item.", "message": "item_changed"};
const R6_ITEM_DROPPED = {"code": "23514", "hint": "Reload Subcontractor Claims → Shift authorisations and sign the support item it shows now.", "details": "The shift now bills on no support item; the item shown was 01_011_0107_1_1.", "message": "item_changed"};
const R6_ITEM_REREAD = [{"unit": "E", "hours": 1.00, "total": 100.00, "status": "scheduled", "end_time": "20:00:00", "shift_id": "f161a992-40df-4a53-8a58-ab3d3cc02958", "shift_date": "2026-11-17", "start_time": "19:00:00", "unit_price": 100, "client_name": "RV Alice", "employee_name": "UI6 Sub Worker", "provider_done": false, "provider_name": "UI6 Subcontractor", "coordinator_done": false, "support_item_name": "UI6 per-occurrence item", "support_item_number": "UI6_EACH_ITEM", "authorization_status": "pending", "subcontractor_liability": false}, {"unit": "H", "hours": 2.00, "total": 200.00, "status": "scheduled", "end_time": "21:00:00", "shift_id": "9fd7e857-02a6-47e4-b86d-00a15fec5e7b", "shift_date": "2026-11-18", "start_time": "19:00:00", "unit_price": 100, "client_name": "RV Alice", "employee_name": "UI6 Sub Worker", "provider_done": false, "provider_name": "UI6 Subcontractor", "coordinator_done": false, "support_item_name": "Assistance With Self-Care Activities - Standard - Weekday Daytime", "support_item_number": "01_011_0107_1_1", "authorization_status": "pending", "subcontractor_liability": false}, {"unit": "H", "hours": 2.00, "total": 200.00, "status": "scheduled", "end_time": "21:00:00", "shift_id": "4a34ba22-5fdf-4d30-9d79-6f5a338b5933", "shift_date": "2026-11-19", "start_time": "19:00:00", "unit_price": 100, "client_name": "RV Alice", "employee_name": "UI6 Sub Worker", "provider_done": false, "provider_name": "UI6 Subcontractor", "coordinator_done": false, "support_item_name": null, "support_item_number": null, "authorization_status": "pending", "subcontractor_liability": false}];
const R6_RACE_PENDING = {"status": "pending", "billing": null, "provider_done": false, "coordinator_done": true};
const R6_RACE_AUTHORIZED = {"status": "authorized", "billing": null, "provider_done": true, "coordinator_done": true};
const R6_CLR_QUEUE_ADM = [{"unit": "H", "hours": 2.00, "total": 200.00, "status": "scheduled", "end_time": "21:00:00", "shift_id": "81a20a06-c756-47a6-9f8c-12b729c2f350", "shift_date": "2026-11-20", "start_time": "19:00:00", "unit_price": 100, "client_name": "RV Alice", "employee_name": "UI6 Sub Worker", "provider_done": false, "provider_name": "UI6 Subcontractor", "coordinator_done": true, "support_item_name": "Assistance With Self-Care Activities - Standard - Weekday Daytime", "support_item_number": "01_011_0107_1_1", "authorization_status": "pending", "subcontractor_liability": false}];
const R6_CLR_CLEARED = {"status": "pending", "billing": null, "provider_done": true, "coordinator_done": false};
const R6_CLR_QUEUE_MGR = [{"unit": "H", "hours": 2.00, "total": 200.00, "status": "scheduled", "end_time": "21:00:00", "shift_id": "81a20a06-c756-47a6-9f8c-12b729c2f350", "shift_date": "2026-11-20", "start_time": "19:00:00", "unit_price": 100, "client_name": "RV Alice", "employee_name": "UI6 Sub Worker", "provider_done": true, "provider_name": "UI6 Subcontractor", "coordinator_done": false, "support_item_name": "Assistance With Self-Care Activities - Standard - Weekday Daytime", "support_item_number": "01_011_0107_1_1", "authorization_status": "pending", "subcontractor_liability": false}];
const R6_CLR_AUTHORIZED = {"status": "authorized", "billing": null, "provider_done": true, "coordinator_done": true};
const R6_ALREADY = {"status": "authorized", "already": true};
const FRESH_1 = {"status": "pending", "billing": null, "provider_done": false, "coordinator_done": true};
const FRESH_2 = {"status": "authorized", "billing": {"unit": "H", "hours": 2.33, "total": 233.00, "billed": true, "fee_pct": 18.00, "quantity": 2.33, "config_key": "ndis.ndia_managed", "invoice_id": "c8da0bd7-c858-4ff1-9492-4be0bdc0b8f7", "week_start": "2026-11-02", "claim_route": "ndia_proda", "new_invoice": true, "week_closed": false, "line_item_id": "11e04b79-c3a5-49e0-862d-3e0c8f9e5e63", "budget_debited": true, "claim_on_issue": true, "invoice_number": "DRAFT-c8da0bd7-c858-4ff1-9492-4be0bdc0b8f7", "invoice_status": "draft", "ndis_claim_created": false, "remittance_created": true, "classification_version": "1"}, "provider_done": true, "coordinator_done": true};
const R6_IDS = {"n": "18adf9a5-e4f1-4d17-93a5-d894729f4a76", "r": "1bc86a2c-3c13-48f1-8633-8cc2f5190f3a", "u": "5694c1bd-44df-4887-968d-22355b1a3191", "r2": "d2a1cbb8-cb61-4970-b902-5475c7a614ab", "r3": "86ce9fa3-f4d3-4c39-9398-aaedd3c6c1a8", "r4": "a43b2515-fd64-443f-98c1-4cd8a19a04a7", "s2": "290f760d-6509-466c-8d1b-0ac465d038ce", "q_np": "3419c796-b624-427e-8b66-7df6f26bf57f", "q_clr": "81a20a06-c756-47a6-9f8c-12b729c2f350", "q_pre": "e438d754-26a1-4b35-9e6a-3ab99dba076d", "q_set": "9fd7e857-02a6-47e4-b86d-00a15fec5e7b", "q_drop": "4a34ba22-5fdf-4d30-9d79-6f5a338b5933", "q_each": "4916b695-5505-44b3-98a8-8b4c195e4d8a", "q_free": "191e2d4c-c879-4742-908d-bdb1a986d225", "q_none": "f14193c4-7e57-4fe4-8180-1b6d75b149f2", "q_race": "f161a992-40df-4a53-8a58-ab3d3cc02958", "q_cents": "bc30b48a-9f29-4bcc-b758-eaca0fb00a67"};
const R6_SENT = {"q_np": [0, "01_011_0107_1_1"], "q_none": [200, ""], "q_free": [200, "UI6 Free Text"], "q_cents": [152.55, "01_011_0107_1_1"]};
const R_SHIFT = R6_IDS.r;
const R2_SHIFT = R6_IDS.r2;
const rowOf = (id: string) => R6_QUEUE.find((q) => q.shift_id === id)!;
/** A row as a server from before round 5 sent it: no hours, unit, total or support item. */
const ROW_NO_AMOUNT = (({ hours: _h, unit: _u, total: _t, support_item_number: _n, support_item_name: _m, ...rest }) => rest)(rowOf(R6_IDS.q_pre)) as unknown as AuthShift;
/** A row as a round-5 server sent it: the amount, but no support item. */
const ROW_NO_ITEM = (({ support_item_number: _n, support_item_name: _m, ...rest }) => rest)(rowOf(R6_IDS.q_pre)) as unknown as AuthShift;
/** A row whose amount didn't load but whose support item did. */
const ROW_ONLY_ITEM = (({ hours: _h, unit: _u, total: _t, ...rest }) => rest)(rowOf(R6_IDS.q_pre)) as unknown as AuthShift;

describe("re-authorisation after the sign-offs were cleared (D10)", () => {
  it("the first fresh sign-off says who signs next; the second bills the real amount", () => {
    expect(shiftAuthToast(FRESH_1, "coordinator")).toEqual({ tone: "success", message: "Coordinator sign-off recorded — PRTCAS must sign next." });
    expect(shiftAuthToast(FRESH_2, "provider")).toEqual({ tone: "success", message: "Shift authorised — $233.00 added to the week's draft invoice." });
  });
});

describe("the Shift authorisations card shows what is signed (D12, D17)", () => {
  it("the roster as hh:mm–hh:mm, whatever precision the times carry", () => {
    expect(rosterText(rowOf(R_SHIFT).start_time, rowOf(R_SHIFT).end_time)).toBe("23:23–01:23");
    expect(rosterText("09:00:00", "11:00:00")).toBe("09:00–11:00");
    expect(rosterText("9:05", "17:30")).toBe("09:05–17:30");
    expect(rosterText(null, "11:00:00")).toBeNull();
    expect(rosterText("09:00:00", "")).toBeNull();
  });
  it("hours as the list sends them (a number, or a numeric string)", () => {
    expect(hoursText(2.33)).toBe("2.33 h");
    expect(hoursText(2.0)).toBe("2 h");
    expect(hoursText("2.40")).toBe("2.4 h");
    expect(hoursText(null)).toBeNull();
  });
  it("every real row: the amount billing would bill now, and how it is made up (its unit included)", () => {
    expect(authShiftAmount(rowOf(R_SHIFT))).toEqual({ kind: "priced", total: 233, basis: "2.33 h × $100.00/h" });
    expect(authShiftAmount(rowOf(R6_IDS.u))).toEqual({ kind: "priced", total: 200, basis: "2 h × $100.00/h" });
    expect(authShiftAmount(rowOf(R6_IDS.q_pre))).toEqual({ kind: "priced", total: 200, basis: "2 h × $100.00/h" });
    expect(authShiftAmount(rowOf(R6_IDS.q_np))).toEqual({ kind: "unpriced", total: 0, basis: "No price set yet (per hour) · 2 h" });
    expect(authShiftAmount(rowOf(R6_IDS.q_each))).toEqual({ kind: "priced", total: 100, basis: "1 × $100.00 each · 2 h" });
    expect(authShiftAmount(rowOf(R6_IDS.q_cents))).toEqual({ kind: "priced", total: 152.55, basis: "1.5 h × $101.70/h" });
    expect(authShiftAmount(R6_QUEUE_REREAD[0])).toEqual({ kind: "priced", total: 240, basis: "2.4 h × $100.00/h" });
    expect(authShiftAmount(R6_ITEM_REREAD[0])).toEqual({ kind: "priced", total: 100, basis: "1 × $100.00 each · 1 h" });
  });
  it("numeric strings, other units, and a row with no amount at all", () => {
    expect(authShiftAmount({ hours: "1.50", unit: "H", total: "112.50", unit_price: "75" })).toEqual({ kind: "priced", total: 112.5, basis: "1.5 h × $75.00/h" });
    expect(authShiftAmount({ hours: 8, unit: "D", total: 300, unit_price: 300 }).basis).toBe("1 × $300.00 per day · 8 h");
    expect(authShiftAmount({ hours: 2, unit: "XX", total: 50, unit_price: 50 }).basis).toBe("1 × $50.00 per XX · 2 h");
    expect(authShiftAmount({ hours: 2, unit: null, total: 200, unit_price: 100 }).basis).toBe("2 h × $100.00/h");
    expect(authShiftAmount({ hours: 2, unit: "E", total: null, unit_price: null }).basis).toBe("No price set yet (each) · 2 h");
    expect(authShiftAmount({ hours: null, unit: "WK", total: null, unit_price: null }).basis).toBe("No price set yet (per week)");
    expect(authShiftAmount({ hours: 2, unit: "XX", total: null, unit_price: null }).basis).toBe("No price set yet (per XX) · 2 h");
    expect(authShiftAmount(ROW_NO_AMOUNT)).toEqual({ kind: "missing", basis: "The amount didn't load — reload the page before signing." });
    expect(authShiftAmount({ hours: 2, unit: "H", total: "n/a", unit_price: 100 }).kind).toBe("missing");
  });
  it("_seen_total is the amount the row displayed, cents included: 0 for no price, none when it showed none", () => {
    expect(R6_QUEUE.map((q) => seenTotal(q))).toEqual([200, 200, 152.55, 233, 200, 0, 100, 200, 200, 100, 200, 200]);
    expect(seenTotal(R6_QUEUE_REREAD[0])).toBe(240);
    expect(seenTotal(ROW_NO_AMOUNT)).toBeNull();
  });
  it("every real row: the support item it bills on, by number and name, or that it has none (D17)", () => {
    const papl = "01_011_0107_1_1";
    const paplName = "Assistance With Self-Care Activities - Standard - Weekday Daytime";
    expect(authShiftItem(rowOf(R_SHIFT))).toEqual({ kind: "item", number: papl, name: paplName, text: `Support item ${papl} · ${paplName}` });
    expect(authShiftItem(rowOf(R6_IDS.q_each))).toEqual({ kind: "item", number: "UI6_EACH_ITEM", name: "UI6 per-occurrence item", text: "Support item UI6_EACH_ITEM · UI6 per-occurrence item" });
    expect(authShiftItem(rowOf(R6_IDS.q_none))).toEqual({ kind: "none", number: "", text: "No NDIS support item" });
    expect(authShiftItem(rowOf(R6_IDS.q_free))).toEqual({ kind: "item", number: "UI6 Free Text", name: null, text: "Support item UI6 Free Text · no name found in the price guide" });
    expect(R6_ITEM_REREAD.map((q) => authShiftItem(q).text)).toEqual([
      "Support item UI6_EACH_ITEM · UI6 per-occurrence item", `Support item ${papl} · ${paplName}`, "No NDIS support item",
    ]);
  });
  it("padded or blank text, and a row whose item didn't load", () => {
    expect(authShiftItem({ support_item_number: "  X_1  ", support_item_name: "  " })).toEqual({ kind: "item", number: "X_1", name: null, text: "Support item X_1 · no name found in the price guide" });
    expect(authShiftItem({ support_item_number: " X_1 ", support_item_name: " Name " }).text).toBe("Support item X_1 · Name");
    expect(authShiftItem({ support_item_number: "   ", support_item_name: "Name" })).toEqual({ kind: "none", number: "", text: "No NDIS support item" });
    expect(authShiftItem(ROW_NO_ITEM)).toEqual({ kind: "missing", text: "The support item didn't load — reload the page before signing." });
    expect(authShiftItem({ support_item_number: 7 as unknown as string, support_item_name: null }).kind).toBe("missing");
  });
  it("_seen_item is the item number the row displayed: '' for none, none when it showed none", () => {
    expect(R6_QUEUE.map((q) => seenShiftItem(q))).toEqual([
      "01_011_0107_1_1", "01_011_0107_1_1", "01_011_0107_1_1", "01_011_0107_1_1", "01_011_0107_1_1", "01_011_0107_1_1",
      "UI6_EACH_ITEM", "", "UI6 Free Text", "01_011_0107_1_1", "", "01_011_0107_1_1",
    ]);
    expect(seenShiftItem({ support_item_number: "  X_1 ", support_item_name: null })).toBe("X_1");
    expect(seenShiftItem(ROW_NO_ITEM)).toBeNull();
  });
  it("what the card sends for a row is what the probe sent the server for it, and the server accepted", () => {
    for (const [k, sent] of Object.entries(R6_SENT)) {
      const row = rowOf(R6_IDS[k as keyof typeof R6_IDS]);
      expect([seenTotal(row), seenShiftItem(row)]).toEqual(sent);
    }
    for (const res of [R6_NP_PENDING, R6_NONE_PENDING, R6_FREE_PENDING, R6_CENTS_PENDING]) expect(res.status).toBe("pending");
  });
  it("authorize_shift's arguments carry that amount and that item, to sign and to reject", () => {
    expect(authorizeShiftArgs(rowOf(R_SHIFT), "coordinator", true))
      .toEqual({ _shift_id: R_SHIFT, _role: "coordinator", _approve: true, _note: null, _seen_total: 233, _seen_item: "01_011_0107_1_1" });
    expect(authorizeShiftArgs(rowOf(R6_IDS.q_each), "provider", false))
      .toEqual({ _shift_id: R6_IDS.q_each, _role: "provider", _approve: false, _note: null, _seen_total: 100, _seen_item: "UI6_EACH_ITEM" });
    expect(authorizeShiftArgs(rowOf(R6_IDS.q_np), "coordinator", true)._seen_total).toBe(0);
    expect(authorizeShiftArgs(rowOf(R6_IDS.q_none), "coordinator", true)._seen_item).toBe("");
    // exactly what the row displays: a padded number is shown and sent trimmed, an all-blank one as no item
    expect(authorizeShiftArgs({ ...rowOf(R6_IDS.q_free), support_item_number: "  UI6 Free Text  " }, "coordinator", true)._seen_item).toBe("UI6 Free Text");
    expect(authorizeShiftArgs({ ...rowOf(R6_IDS.q_free), support_item_number: "   " }, "coordinator", true)._seen_item).toBe("");
    expect(authorizeShiftArgs(rowOf(R6_IDS.q_cents), "coordinator", true)._seen_total).toBe(152.55);
    expect(() => authorizeShiftArgs(ROW_NO_AMOUNT, "coordinator", true)).toThrow("The amount for this shift didn't load — reload the page before signing.");
    expect(() => authorizeShiftArgs(ROW_NO_ITEM, "coordinator", false)).toThrow("The support item for this shift didn't load — reload the page before signing.");
  });
  it("amount_changed (real bodies) is an honest warning naming both amounts; so is a rejection refused the same way", () => {
    const want = {
      tone: "warning", message: "The amount changed since the list was loaded, so nothing was recorded.",
      description: "This shift now bills $240.00; you were shown $200.00. The list has been refreshed — check the new amount, then sign or reject again.",
    };
    expect(shiftAuthErrorToast(R6_AMOUNT_CHANGED)).toEqual(want);
    expect(shiftAuthErrorToast(R6_REJECT_AMOUNT_CHANGED)).toEqual(want);
    expect(shiftAuthErrorToast({ message: "amount_changed", details: null }))
      .toEqual({ ...want, description: "The list has been refreshed — check the new amount, then sign or reject again." });
  });
  it("amount_changed with cents (real bodies, D20): the detail the UI reads names the exact amounts", () => {
    expect(R6_CENTS_153.details).toBe("The shift now bills 152.55; the amount shown was 153.");
    expect(shiftAuthErrorToast(R6_CENTS_153).description)
      .toBe("This shift now bills $152.55; you were shown $153.00. The list has been refreshed — check the new amount, then sign or reject again.");
    expect(shiftAuthErrorToast(R6_CENTS_152_5).description)
      .toBe("This shift now bills $152.55; you were shown $152.50. The list has been refreshed — check the new amount, then sign or reject again.");
  });
  it("amount_required (real body) is a warning that nothing was recorded", () => {
    expect(shiftAuthErrorToast(R6_AMOUNT_REQUIRED)).toEqual({
      tone: "warning", message: "Nothing was recorded: the amount you were shown wasn't sent with your decision.",
      description: "Reload the page, check the amount, then sign or reject again.",
    });
  });
  it("item_changed (real bodies, D17) is an honest warning naming both items, 'no support item' included", () => {
    const tail = "The list has been refreshed — check the new support item, then sign or reject again.";
    const msg = "The support item changed since the list was loaded, so nothing was recorded.";
    expect(shiftAuthErrorToast(R6_ITEM_CHANGED)).toEqual({ tone: "warning", message: msg,
      description: `This shift now bills on item UI6_EACH_ITEM; you were shown item 01_011_0107_1_1. ${tail}` });
    expect(shiftAuthErrorToast(R6_ITEM_SET)).toEqual({ tone: "warning", message: msg,
      description: `This shift now bills on item 01_011_0107_1_1; you were shown no support item. ${tail}` });
    expect(shiftAuthErrorToast(R6_ITEM_DROPPED)).toEqual({ tone: "warning", message: msg,
      description: `This shift now bills on no support item; you were shown item 01_011_0107_1_1. ${tail}` });
    expect(shiftAuthErrorToast({ message: "item_changed", details: null })).toEqual({ tone: "warning", message: msg, description: tail });
    expect(shiftAuthErrorToast({ message: "item_changed", details: "The shift now bills on A.1.; the item shown was B; C." }).description)
      .toBe(`This shift now bills on item A.1.; you were shown item B; C. ${tail}`);
  });
  it("item_required (real bodies, sign and reject) is a warning that nothing was recorded", () => {
    const want = {
      tone: "warning", message: "Nothing was recorded: the support item you were shown wasn't sent with your decision.",
      description: "Reload the page, check the support item, then sign or reject again.",
    };
    expect(shiftAuthErrorToast(R6_ITEM_REQUIRED)).toEqual(want);
    expect(shiftAuthErrorToast(R6_REJECT_ITEM_REQUIRED)).toEqual(want);
  });
  it("other refusals stay errors, matched on the message (amount_changed and item_changed share their code with others)", () => {
    expect(shiftAuthErrorToast({ message: "auditor_login_cannot_sign", code: "42501" })).toEqual({ tone: "error", message: "Auditor logins can't sign off deliveries." });
    expect(shiftAuthErrorToast({ message: "billed_through_prtcas_claim", code: "23514", details: "The shift now bills 1.00; the amount shown was 2." }))
      .toEqual({ tone: "error", message: "This visit is billed through its subcontractor claim — sign it in the claims list." });
    expect(shiftAuthErrorToast({ message: "the same person cannot provide both authorization legs" }))
      .toEqual({ tone: "error", message: "the same person cannot provide both authorization legs" });
    expect(shiftAuthErrorToast(null)).toEqual({ tone: "error", message: "Something went wrong." });
  });
  it("the real success bodies at the shown amount and item give the existing toasts", () => {
    expect(shiftAuthToast(R6_PENDING_240, "coordinator")).toEqual({ tone: "success", message: "Coordinator sign-off recorded — PRTCAS must sign next." });
    expect(shiftAuthToast(R6_AUTHORIZED_240, "provider")).toEqual({ tone: "success", message: "Shift authorised — $240.00 added to the week's draft invoice." });
    expect(shiftAuthToast(R6_CENTS_AUTHORIZED, "provider", R6_CENTS_QUEUE_ADM[0])).toEqual({ tone: "success", message: "Shift authorised — $152.55 added to the week's draft invoice." });
    expect(shiftAuthToast(R6_NP_PENDING, "coordinator").message).toBe("Coordinator sign-off recorded — PRTCAS must sign next.");
    expect(shiftAuthToast(R6_EACH_REJECTED, "coordinator")).toEqual({ tone: "success", message: "Shift authorisation rejected." });
    expect(shiftAuthToast(R6_ALREADY, "coordinator")).toEqual({ tone: "info", message: "This shift was already authorised." });
    expect(shiftAuthToast(R6_RACE_AUTHORIZED, "provider")).toEqual({ tone: "info", message: "Shift authorised. It hasn't been billed yet." });
  });
  it("a second sign-off that cleared the first (real body, D18): a warning that the other person must sign again", () => {
    // PRTCAS's row showed the coordinator's sign-off; the result no longer has it
    expect(R6_CLR_QUEUE_ADM[0].coordinator_done).toBe(true);
    expect(shiftAuthToast(R6_CLR_CLEARED, "provider", R6_CLR_QUEUE_ADM[0])).toEqual({
      tone: "warning", message: "PRTCAS sign-off recorded, but the coordinator's earlier sign-off no longer counts.",
      description: "The shift changed after the coordinator signed, so a coordinator must sign again for what the list shows now.",
    });
    // the coordinator's fresh sign-off on the row that now shows PRTCAS's then authorises it
    expect(shiftAuthToast(R6_CLR_AUTHORIZED, "coordinator", R6_CLR_QUEUE_MGR[0])).toEqual({ tone: "info", message: "Shift authorised. It hasn't been billed yet." });
    // the same the other way round
    expect(shiftAuthToast({ status: "pending", coordinator_done: true, provider_done: false }, "coordinator", { coordinator_done: false, provider_done: true })).toEqual({
      tone: "warning", message: "Coordinator sign-off recorded, but PRTCAS's earlier sign-off no longer counts.",
      description: "The shift changed after PRTCAS signed, so PRTCAS must sign again for what the list shows now.",
    });
  });
  it("an ordinary first sign-off is not a cleared one: the row showed no other sign-off, or the server didn't say", () => {
    const first = { tone: "success", message: "PRTCAS sign-off recorded — a coordinator must sign next." };
    expect(shiftAuthToast(R6_CLR_CLEARED, "provider")).toEqual(first);
    expect(shiftAuthToast(R6_CLR_CLEARED, "provider", { coordinator_done: false, provider_done: false })).toEqual(first);
    expect(shiftAuthToast({ status: "pending", provider_done: true }, "provider", { coordinator_done: true, provider_done: false })).toEqual(first);
    // the coordinator's own row showing PRTCAS's sign-off is not about the coordinator's leg
    expect(shiftAuthToast(R6_PENDING_240, "coordinator", { coordinator_done: false, provider_done: false }).tone).toBe("success");
    expect(shiftAuthToast(R6_CLR_CLEARED, "coordinator", R6_CLR_QUEUE_ADM[0]).tone).toBe("success");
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

  it("mirror dialog shows the agreed support item; item_changed is a warning that nothing was recorded", async () => {
    operator = true;
    rpc.get_subcontractor_review_claims = { data: [claim({ approved_gross: 200, approved_item: ITEM, coordinator_done: true, next_leg_for_me: "prtcas" })], error: null };
    rpc.review_subcontractor_claim = { data: ITEM_CHANGED, error: null };
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Sign as PRTCAS" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(`${ITEM} (agreed at the coordinator sign-off)`)).toBeInTheDocument();
    expect(within(dialog).getByText("If the visit's support item changes before you sign, the earlier sign-off is cleared and yours isn't recorded.")).toBeInTheDocument();
    const listCalls = dbRpcMock.mock.calls.filter(([fn]) => fn === "get_subcontractor_review_claims").length;
    fireEvent.click(within(dialog).getByRole("button", { name: "Sign as PRTCAS" }));
    await waitFor(() => expect(toastMock.warning).toHaveBeenCalledWith(
      `The visit's support item changed after the earlier sign-off (it is now ${ITEM_B}), so the earlier sign-off was cleared. Your sign-off was not recorded.`,
      { description: "Both people must sign again for the new item. Check the item and the amount, then sign." }));
    expect(toastMock.success).not.toHaveBeenCalled();
    // the list is read again, so the next sign-off is offered on the new item
    await waitFor(() => expect(dbRpcMock.mock.calls.filter(([fn]) => fn === "get_subcontractor_review_claims").length).toBeGreaterThan(listCalls));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("after the item changed, the row and the dialog treat the claim as a first sign-off on the new item", async () => {
    operator = true;
    rpc.get_subcontractor_review_claims = { data: [claim({ participant_name: "Mo", ...LIST_AFTER_ITEM_CHANGE })], error: null };
    rpc.review_subcontractor_claim = { data: result({ leg: "prtcas", coordinator_done: false, prtcas_done: true, approved_gross: 250, approved_item: ITEM_B }), error: null };
    renderPage();
    const row = (await screen.findByText(/Mo ·/)).closest("tr")!;
    expect(within(row).getByText("Approved before the item changed — sign again")).toBeInTheDocument();
    expect(within(row).getByText(`Item ${ITEM_B}`)).toBeInTheDocument();
    expect(within(row).getByText("Coordinator pending")).toBeInTheDocument();
    expect(within(row).getByText("PRTCAS pending")).toBeInTheDocument();
    fireEvent.click(within(row).getByRole("button", { name: "Sign as PRTCAS" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(`The visit's support item changed after the earlier sign-off, so it no longer counts. Two people must sign again for item ${ITEM_B}.`)).toBeInTheDocument();
    expect(within(dialog).getByText(/Approved at the earlier sign-off, before the item changed: \$200\.00\. Check it before you sign\./)).toBeInTheDocument();
    // not the second sign-off's "Approved at the <leg> sign-off: $X" line
    expect(within(dialog).queryByText(/Approved at the (coordinator|PRTCAS|first) sign-off/)).not.toBeInTheDocument();
    const input = within(dialog).getByLabelText(/NDIS claimable amount/) as HTMLInputElement;
    expect(input.value).toBe("200.00");
    fireEvent.change(input, { target: { value: "250" } });
    // a first sign-off states the amount: nobody else's sign-off is cleared by changing it
    expect(within(dialog).queryByText(/Changing the amount clears the other sign-off/)).not.toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Sign as PRTCAS" }));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("PRTCAS sign-off recorded — a coordinator must sign next.", undefined));
    const call = dbRpcMock.mock.calls.find(([fn]) => fn === "review_subcontractor_claim")!;
    expect(call[1]).toMatchObject({ _decision: "authorize", _gross: 250, _fee_pct: 18, _seen_item: ITEM_B });
  });

  it("an item_changed row says so before the click; one sign-off on the new item records it in one call (D4)", async () => {
    operator = true;
    rpc.get_subcontractor_review_claims = { data: [claim({ participant_name: "Mo", ...LIST_ITEM_CHANGED })], error: null };
    rpc.review_subcontractor_claim = { data: ONE_CALL, error: null };
    renderPage();
    const row = (await screen.findByText(/Mo ·/)).closest("tr")!;
    expect(within(row).getByText(`Item changed — now ${ITEM_B}`)).toBeInTheDocument();
    expect(within(row).getByText("Approved before the item changed — sign again")).toBeInTheDocument();
    expect(within(row).getByText("Coordinator pending")).toBeInTheDocument();
    fireEvent.click(within(row).getByRole("button", { name: "Sign as PRTCAS" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(`${ITEM_B} (changed since the earlier sign-off)`)).toBeInTheDocument();
    expect(within(dialog).getByText(`The visit's support item changed after the earlier sign-off (it is now ${ITEM_B}). Your sign-off starts over on the new item: the earlier sign-off is cleared, yours is recorded at the amount below, and another person must then sign for item ${ITEM_B}.`)).toBeInTheDocument();
    // not the round-2 "two people must sign again" wording for a claim already reset
    expect(within(dialog).queryByText(/Two people must sign again/)).not.toBeInTheDocument();
    expect(within(dialog).getByText(/Approved at the earlier sign-off, before the item changed: \$200\.00\./)).toBeInTheDocument();
    // the amount box is required: empty, the sign button is off
    const input = within(dialog).getByLabelText(/NDIS claimable amount/) as HTMLInputElement;
    expect(input.value).toBe("200.00");
    const sign = within(dialog).getByRole("button", { name: "Sign as PRTCAS" });
    fireEvent.change(input, { target: { value: "" } });
    expect(sign).toBeDisabled();
    fireEvent.change(input, { target: { value: "220" } });
    expect(sign).toBeEnabled();
    expect(within(dialog).queryByText(/Changing the amount clears the other sign-off/)).not.toBeInTheDocument();
    const listCalls = dbRpcMock.mock.calls.filter(([fn]) => fn === "get_subcontractor_review_claims").length;
    fireEvent.click(sign);
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith(
      `PRTCAS sign-off recorded for item ${ITEM_B} at $220.00 — a coordinator must sign next.`,
      { description: "The support item had changed, so the earlier sign-off was cleared and the claim started over on the new item." }));
    const calls = dbRpcMock.mock.calls.filter(([fn]) => fn === "review_subcontractor_claim");
    expect(calls).toHaveLength(1);
    expect(calls[0][1]).toEqual({ _claim_id: "c1", _decision: "authorize", _gross: 220, _fee_pct: 18, _fee_tier: "direct", _note: null, _seen_item: ITEM_B });
    expect(toastMock.warning).not.toHaveBeenCalled();
    await waitFor(() => expect(dbRpcMock.mock.calls.filter(([fn]) => fn === "get_subcontractor_review_claims").length).toBeGreaterThan(listCalls));
  });

  it("the item moved again between the list and the click: a warning that nothing was recorded, then the list is re-read", async () => {
    operator = true;
    rpc.get_subcontractor_review_claims = { data: [claim({ participant_name: "Mo", ...LIST_ITEM_CHANGED })], error: null };
    rpc.review_subcontractor_claim = { data: MOVED_AGAIN, error: null };
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Sign as PRTCAS" }));
    const dialog = await screen.findByRole("dialog");
    const listCalls = dbRpcMock.mock.calls.filter(([fn]) => fn === "get_subcontractor_review_claims").length;
    fireEvent.click(within(dialog).getByRole("button", { name: "Sign as PRTCAS" }));
    await waitFor(() => expect(toastMock.warning).toHaveBeenCalledWith(
      `The visit's support item changed after the earlier sign-off (it is now ${ITEM_C}), so the earlier sign-off was cleared. Your sign-off was not recorded.`,
      { description: "Both people must sign again for the new item. Check the item and the amount, then sign." }));
    expect(toastMock.success).not.toHaveBeenCalled();
    expect(dbRpcMock.mock.calls.find(([fn]) => fn === "review_subcontractor_claim")![1]).toMatchObject({ _seen_item: ITEM_B, _gross: 200 });
    await waitFor(() => expect(dbRpcMock.mock.calls.filter(([fn]) => fn === "get_subcontractor_review_claims").length).toBeGreaterThan(listCalls));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("a visit whose item was removed after a sign-off: the row says so and the sign-off sends '' as the item shown", async () => {
    rpc.get_subcontractor_review_claims = { data: [claim({ participant_name: "Mo", ...LIST_ITEM_REMOVED, next_leg_for_me: "coordinator" })], error: null };
    rpc.review_subcontractor_claim = { data: { ...ONE_CALL_NO_ITEM, leg: "coordinator", coordinator_done: true, prtcas_done: false }, error: null };
    renderPage();
    const row = (await screen.findByText(/Mo ·/)).closest("tr")!;
    expect(within(row).getByText("Item changed — now no NDIS support item")).toBeInTheDocument();
    fireEvent.click(within(row).getByRole("button", { name: "Sign as coordinator" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("None (changed since the earlier sign-off)")).toBeInTheDocument();
    expect(within(dialog).getByText(/it now has no NDIS support item\)\. Your sign-off starts over on the new item/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Sign as coordinator" }));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith(
      "Coordinator sign-off recorded with no NDIS support item at $200.00 — PRTCAS must sign next.",
      { description: "The support item had changed, so the earlier sign-off was cleared and the claim started over on the new item." }));
    expect(dbRpcMock.mock.calls.find(([fn]) => fn === "review_subcontractor_claim")![1]).toMatchObject({ _seen_item: "", _gross: 200 });
  });

  it("an item_changed claim the caller can only reject doesn't promise a sign-off", async () => {
    rpc.get_subcontractor_review_claims = { data: [claim({ participant_name: "Mo", ...LIST_ITEM_REMOVED, next_leg_for_me: null, blocked_reason: NDIA_NO_ITEM })], error: null };
    renderPage();
    const row = (await screen.findByText(/Mo ·/)).closest("tr")!;
    expect(within(row).queryByRole("button", { name: /Sign as/ })).not.toBeInTheDocument();
    fireEvent.click(within(row).getByRole("button", { name: "Reject…" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("The visit's support item changed after the earlier sign-off (it now has no NDIS support item), so that sign-off no longer counts.")).toBeInTheDocument();
    expect(within(dialog).queryByText(/Your sign-off starts over/)).not.toBeInTheDocument();
    expect(within(dialog).queryByLabelText(/NDIS claimable amount/)).not.toBeInTheDocument();
  });

  it("every sign-off sends the item the row displayed (an ordinary first and second sign-off)", async () => {
    rpc.get_subcontractor_review_claims = { data: [
      claim({ id: "a", participant_name: "Ana", approved_item: ITEM, next_leg_for_me: "coordinator" }),
    ], error: null };
    rpc.review_subcontractor_claim = { data: result({ approved_item: ITEM }), error: null };
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Sign as coordinator" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Sign as coordinator" }));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalled());
    expect(dbRpcMock.mock.calls.find(([fn]) => fn === "review_subcontractor_claim")![1]).toMatchObject({ _claim_id: "a", _seen_item: ITEM });
  });

  it("an engagement-blocked mirror claim says why in plain words, offers no sign-off, and can be rejected", async () => {
    rpc.get_subcontractor_review_claims = { data: [claim({ participant_name: "Pip", next_leg_for_me: null, blocked_reason: NO_PLAN })], error: null };
    rpc.review_subcontractor_claim = { data: result({ status: "rejected", leg: null, coordinator_done: false }), error: null };
    renderPage();
    const row = (await screen.findByText(/Pip ·/)).closest("tr")!;
    const words = "No active plan of the participant covers the visit date (16 Oct 2026), so this claim can't be billed. Add or correct the participant's plan for that date, or reject the claim.";
    expect(within(row).getByText(words)).toBeInTheDocument();
    expect(within(row).queryByText(/no_engagement_for_service_date/)).not.toBeInTheDocument();
    expect(within(row).queryByRole("button", { name: /Sign as/ })).not.toBeInTheDocument();
    fireEvent.click(within(row).getByRole("button", { name: "Reject…" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(words)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Reject" }));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("Claim rejected — this visit won't be billed.", undefined));
    expect(dbRpcMock.mock.calls.find(([fn]) => fn === "review_subcontractor_claim")![1]).toMatchObject({ _decision: "reject", _gross: null });
  });

  it("an engagement refusal from the review is a toast.error in plain words, never a success", async () => {
    rpc.get_subcontractor_review_claims = { data: [claim({ est_amount: 200, next_leg_for_me: "coordinator" })], error: null };
    rpc.review_subcontractor_claim = { data: null, error: { message: NOT_CLAIMABLE } };
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Sign as coordinator" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Sign as coordinator" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(
      "The participant's plan can't be claimed on 15 Oct 2026: the care plan's NDIS plan management type isn't set. Fix the plan, or reject the claim."));
    expect(toastMock.success).not.toHaveBeenCalled();
    expect(toastMock.warning).not.toHaveBeenCalled();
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

  // A synthetic card row (shaped like the real ones above), for the tests that aren't about the amount or the item.
  const authShift: AuthShift = {
    shift_id: "s1", shift_date: "2026-10-20", start_time: "09:00:00", end_time: "11:00:00", status: "completed",
    client_name: "Dee", employee_name: "Worker", provider_name: null, authorization_status: "pending",
    subcontractor_liability: false, coordinator_done: true, provider_done: false, unit_price: 75, hours: 2, unit: "H", total: 150,
    support_item_number: "01_011_0107_1_1", support_item_name: "Assistance With Self-Care Activities - Standard - Weekday Daytime",
  };
  const PAPL = "Support item 01_011_0107_1_1 · Assistance With Self-Care Activities - Standard - Weekday Daytime";
  const cardRows = async () => { await screen.findByText(/Shift authorisations \(/); return screen.findAllByTestId("auth-shift"); };
  const cardRow = async (date: string) => (await cardRows()).find((r) => r.textContent!.includes(date))!;
  const authCalls = () => dbRpcMock.mock.calls.filter(([fn]) => fn === "authorize_shift").map(([, a]) => a);
  const listCalls = () => dbRpcMock.mock.calls.filter(([fn]) => fn === "get_shifts_awaiting_authorization").length;
  const sent = (id: string, role: "coordinator" | "provider", approve: boolean, total: number, item: string) =>
    ({ _shift_id: id, _role: role, _approve: approve, _note: null, _seen_total: total, _seen_item: item });

  it("shift card: the PRTCAS button follows the PRTCAS-operator check, and the copy says so", async () => {
    rpc.get_shifts_awaiting_authorization = { data: [{ ...authShift, coordinator_done: false }], error: null };
    const first = renderPage();
    expect(await screen.findByText(/Dee/)).toBeInTheDocument();
    expect(screen.getByText(/PRTCAS \(PRTCAS operator\)/)).toBeInTheDocument();
    expect(screen.getByText(/signed in the claims list above, not here/)).toBeInTheDocument();
    expect(screen.getByText(/the NDIS support item, the hours and the amount the shift bills now: you sign for that item and amount, and if either changes before you click, nothing is recorded and the list is refreshed/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Authorise (PRTCAS)" })).not.toBeInTheDocument();
    first.unmount();
    operator = true;
    renderPage();
    expect(await screen.findByRole("button", { name: "Authorise (PRTCAS)" })).toBeInTheDocument();
  });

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

  it("shift card (D12, D17): every real row shows its roster times, amount, unit, hours and support item", async () => {
    rpc.get_shifts_awaiting_authorization = { data: R6_QUEUE, error: null };
    renderPage();
    const rows = await cardRows();
    const W = "RV Alice · UI6 Sub Worker";
    const B = "Authorise (SC)Reject";
    expect(rows.map((r) => r.textContent)).toEqual([
      `${W}21 Oct 2026 · rostered 09:00–11:00 · completed$200.00 · 2 h × $100.00/h${PAPL}${B}`,
      `${W}23 Oct 2026 · rostered 09:00–11:00 · completed$200.00 · 2 h × $100.00/h${PAPL}${B}`,
      `${W}25 Oct 2026 · rostered 07:00–08:30 · completed$152.55 · 1.5 h × $101.70/h${PAPL}${B}`,
      `${W}4 Nov 2026 · rostered 23:23–01:23 · completed$233.00 · 2.33 h × $100.00/h${PAPL}${B}`,
      `${W}12 Nov 2026 · rostered 19:00–21:00 · scheduled$200.00 · 2 h × $100.00/h${PAPL}${B}`,
      `${W}13 Nov 2026 · rostered 19:00–21:00 · scheduled$0.00 · No price set yet (per hour) · 2 h${PAPL}${B}`,
      `${W}14 Nov 2026 · rostered 19:00–21:00 · scheduled$100.00 · 1 × $100.00 each · 2 hSupport item UI6_EACH_ITEM · UI6 per-occurrence item${B}`,
      `${W}15 Nov 2026 · rostered 19:00–21:00 · scheduled$200.00 · 2 h × $100.00/hNo NDIS support item${B}`,
      `${W}16 Nov 2026 · rostered 19:00–21:00 · scheduled$200.00 · 2 h × $100.00/hSupport item UI6 Free Text · no name found in the price guide${B}`,
      `${W}17 Nov 2026 · rostered 19:00–20:00 · scheduled$100.00 · 1 h × $100.00/h${PAPL}${B}`,
      `${W}18 Nov 2026 · rostered 19:00–21:00 · scheduled$200.00 · 2 h × $100.00/hNo NDIS support item${B}`,
      `${W}19 Nov 2026 · rostered 19:00–21:00 · scheduled$200.00 · 2 h × $100.00/h${PAPL}${B}`,
    ]);
    // the item is its own line on every row
    expect(rows.map((r) => within(r).getByTestId("auth-shift-item").textContent)).toEqual(R6_QUEUE.map((q) => authShiftItem(q).text));
    // the cleared visit has no sign-off and no liability; every button can be used
    expect(within(rows[3]).queryByText(/SC ✓|PRTCAS ✓/)).toBeNull();
    expect(within(rows[3]).queryByText("Liability")).toBeNull();
    for (const r of rows) for (const b of within(r).getAllByRole("button")) expect(b).toBeEnabled();
  });

  it("shift card (D17): every sign-off sends exactly the amount and item its row shows ('' for none)", async () => {
    rpc.get_shifts_awaiting_authorization = { data: R6_QUEUE, error: null };
    rpc.authorize_shift = { data: R6_NONE_PENDING, error: null };
    renderPage();
    for (const date of ["14 Nov 2026", "15 Nov 2026", "16 Nov 2026", "13 Nov 2026"]) {
      fireEvent.click(within(await cardRow(date)).getByRole("button", { name: "Authorise (SC)" }));
      await waitFor(() => expect(authCalls().length).toBeGreaterThan(0));
      await waitFor(() => expect(screen.getAllByRole("button", { name: "Authorise (SC)" })[0]).toBeEnabled());
    }
    expect(authCalls()).toEqual([
      sent(R6_IDS.q_each, "coordinator", true, 100, "UI6_EACH_ITEM"),
      sent(R6_IDS.q_none, "coordinator", true, 200, ""),
      sent(R6_IDS.q_free, "coordinator", true, 200, "UI6 Free Text"),
      sent(R6_IDS.q_np, "coordinator", true, 0, "01_011_0107_1_1"),
    ]);
    // the same pairs the probe sent and the server accepted
    expect(authCalls().slice(1).map((a) => [a!._seen_total, a!._seen_item])).toEqual([R6_SENT.q_none, R6_SENT.q_free, R6_SENT.q_np]);
  });

  it("shift card (D10/D12): the cleared visit is signed twice at the $233 it shows, and bills it", async () => {
    operator = true;
    rpc.get_shifts_awaiting_authorization = { data: R6_QUEUE, error: null };
    rpc.authorize_shift = { data: FRESH_1, error: null };
    renderPage();
    fireEvent.click(within(await cardRow("4 Nov 2026")).getByRole("button", { name: "Authorise (SC)" }));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("Coordinator sign-off recorded — PRTCAS must sign next.", undefined));
    expect(authCalls()).toEqual([sent(R_SHIFT, "coordinator", true, 233, "01_011_0107_1_1")]);
    rpc.authorize_shift = { data: FRESH_2, error: null };
    fireEvent.click(within(await cardRow("4 Nov 2026")).getByRole("button", { name: "Authorise (PRTCAS)" }));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("Shift authorised — $233.00 added to the week's draft invoice.", undefined));
    expect(authCalls()[1]).toEqual(sent(R_SHIFT, "provider", true, 233, "01_011_0107_1_1"));
    expect(toastMock.warning).not.toHaveBeenCalled();
    expect(toastMock.error).not.toHaveBeenCalled();
  });

  it("shift card (D20): a visit with cents is shown, signed twice and billed at exactly $152.55", async () => {
    rpc.get_shifts_awaiting_authorization = { data: R6_QUEUE, error: null };
    rpc.authorize_shift = { data: R6_CENTS_PENDING, error: null };
    const first = renderPage();
    const row = await cardRow("25 Oct 2026");
    expect(row.textContent).toContain("$152.55 · 1.5 h × $101.70/h");
    fireEvent.click(within(row).getByRole("button", { name: "Authorise (SC)" }));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("Coordinator sign-off recorded — PRTCAS must sign next.", undefined));
    expect(authCalls()).toEqual([sent(R6_IDS.q_cents, "coordinator", true, 152.55, "01_011_0107_1_1")]);
    first.unmount();
    // PRTCAS's list shows the coordinator's sign-off, at the same $152.55
    operator = true;
    rpc.get_shifts_awaiting_authorization = { data: R6_CENTS_QUEUE_ADM, error: null };
    rpc.authorize_shift = { data: R6_CENTS_AUTHORIZED, error: null };
    renderPage();
    const [adm] = await cardRows();
    expect(adm.textContent).toContain("· SC ✓");
    expect(adm.textContent).toContain("$152.55 · 1.5 h × $101.70/h");
    fireEvent.click(within(adm).getByRole("button", { name: "Authorise (PRTCAS)" }));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("Shift authorised — $152.55 added to the week's draft invoice.", undefined));
    expect(authCalls()[1]).toEqual(sent(R6_IDS.q_cents, "provider", true, 152.55, "01_011_0107_1_1"));
    expect(toastMock.warning).not.toHaveBeenCalled();
  });

  it("shift card (D12): amount_changed is an honest warning, nothing is claimed, and the list is re-read with the new amount", async () => {
    rpc.get_shifts_awaiting_authorization = { data: R6_QUEUE, error: null };
    rpc.authorize_shift = { data: null, error: R6_AMOUNT_CHANGED };
    renderPage();
    const shown = await cardRow("23 Oct 2026");
    expect(shown.textContent).toContain("$200.00 · 2 h × $100.00/h");
    const before = listCalls();
    // meanwhile a manager raised r2 to 2.4 h: the server now has $240, and so will the re-read list
    rpc.get_shifts_awaiting_authorization = { data: R6_QUEUE_REREAD, error: null };
    fireEvent.click(within(shown).getByRole("button", { name: "Authorise (SC)" }));
    await waitFor(() => expect(toastMock.warning).toHaveBeenCalledWith("The amount changed since the list was loaded, so nothing was recorded.",
      { description: "This shift now bills $240.00; you were shown $200.00. The list has been refreshed — check the new amount, then sign or reject again." }));
    expect(authCalls()).toEqual([sent(R2_SHIFT, "coordinator", true, 200, "01_011_0107_1_1")]);
    expect(toastMock.success).not.toHaveBeenCalled();
    expect(toastMock.error).not.toHaveBeenCalled();
    await waitFor(() => expect(listCalls()).toBeGreaterThan(before));
    await waitFor(async () => expect((await cardRows()).map((r) => r.textContent)).toEqual([
      `RV Alice · UI6 Sub Worker23 Oct 2026 · rostered 09:00–11:00 · completed$240.00 · 2.4 h × $100.00/h${PAPL}Authorise (SC)Reject`,
    ]));
    // signing again sends the new amount the row now shows
    rpc.authorize_shift = { data: R6_PENDING_240, error: null };
    fireEvent.click(within(await cardRow("23 Oct 2026")).getByRole("button", { name: "Authorise (SC)" }));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("Coordinator sign-off recorded — PRTCAS must sign next.", undefined));
    expect(authCalls()[1]).toEqual(sent(R2_SHIFT, "coordinator", true, 240, "01_011_0107_1_1"));
  });

  it("shift card (D17): item_changed is an honest warning, nothing is claimed, and the list is re-read with the new item", async () => {
    operator = true;
    rpc.get_shifts_awaiting_authorization = { data: R6_QUEUE, error: null };
    rpc.authorize_shift = { data: null, error: R6_ITEM_CHANGED };
    renderPage();
    const shown = await cardRow("17 Nov 2026");
    expect(shown.textContent).toContain(`$100.00 · 1 h × $100.00/h${PAPL}`);
    const before = listCalls();
    // meanwhile another manager moved q_race to a per-occurrence item at the same $100
    rpc.get_shifts_awaiting_authorization = { data: R6_ITEM_REREAD, error: null };
    fireEvent.click(within(shown).getByRole("button", { name: "Authorise (SC)" }));
    await waitFor(() => expect(toastMock.warning).toHaveBeenCalledWith("The support item changed since the list was loaded, so nothing was recorded.",
      { description: "This shift now bills on item UI6_EACH_ITEM; you were shown item 01_011_0107_1_1. The list has been refreshed — check the new support item, then sign or reject again." }));
    expect(authCalls()).toEqual([sent(R6_IDS.q_race, "coordinator", true, 100, "01_011_0107_1_1")]);
    expect(toastMock.success).not.toHaveBeenCalled();
    expect(toastMock.error).not.toHaveBeenCalled();
    await waitFor(() => expect(listCalls()).toBeGreaterThan(before));
    const W = "RV Alice · UI6 Sub Worker";
    const B = "Authorise (SC)Authorise (PRTCAS)Reject";
    await waitFor(async () => expect((await cardRows()).map((r) => r.textContent)).toEqual([
      `${W}17 Nov 2026 · rostered 19:00–20:00 · scheduled$100.00 · 1 × $100.00 each · 1 hSupport item UI6_EACH_ITEM · UI6 per-occurrence item${B}`,
      `${W}18 Nov 2026 · rostered 19:00–21:00 · scheduled$200.00 · 2 h × $100.00/h${PAPL}${B}`,
      `${W}19 Nov 2026 · rostered 19:00–21:00 · scheduled$200.00 · 2 h × $100.00/hNo NDIS support item${B}`,
    ]));
    // signing again sends the item the row now shows; so does a rejection of the row that lost its item
    rpc.authorize_shift = { data: R6_RACE_PENDING, error: null };
    fireEvent.click(within(await cardRow("17 Nov 2026")).getByRole("button", { name: "Authorise (SC)" }));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("Coordinator sign-off recorded — PRTCAS must sign next.", undefined));
    expect(authCalls()[1]).toEqual(sent(R6_IDS.q_race, "coordinator", true, 100, "UI6_EACH_ITEM"));
    rpc.authorize_shift = { data: R6_EACH_REJECTED, error: null };
    fireEvent.click(within(await cardRow("19 Nov 2026")).getByRole("button", { name: "Reject" }));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("Shift authorisation rejected.", undefined));
    expect(authCalls()[2]).toEqual(sent(R6_IDS.q_drop, "provider", false, 200, ""));
  });

  it("shift card (D17): an item given or removed after the list was read is the same warning, naming 'no support item'", async () => {
    rpc.get_shifts_awaiting_authorization = { data: R6_QUEUE, error: null };
    rpc.authorize_shift = { data: null, error: R6_ITEM_SET };
    renderPage();
    const row = await cardRow("18 Nov 2026");
    expect(row.textContent).toContain("No NDIS support item");
    fireEvent.click(within(row).getByRole("button", { name: "Authorise (SC)" }));
    await waitFor(() => expect(toastMock.warning).toHaveBeenCalledWith("The support item changed since the list was loaded, so nothing was recorded.",
      { description: "This shift now bills on item 01_011_0107_1_1; you were shown no support item. The list has been refreshed — check the new support item, then sign or reject again." }));
    expect(authCalls()).toEqual([sent(R6_IDS.q_set, "coordinator", true, 200, "")]);
    rpc.authorize_shift = { data: null, error: R6_ITEM_DROPPED };
    fireEvent.click(within(await cardRow("19 Nov 2026")).getByRole("button", { name: "Reject" }));
    await waitFor(() => expect(toastMock.warning).toHaveBeenCalledWith("The support item changed since the list was loaded, so nothing was recorded.",
      { description: "This shift now bills on no support item; you were shown item 01_011_0107_1_1. The list has been refreshed — check the new support item, then sign or reject again." }));
    expect(authCalls()[1]).toEqual(sent(R6_IDS.q_drop, "coordinator", false, 200, "01_011_0107_1_1"));
    expect(toastMock.error).not.toHaveBeenCalled();
    expect(toastMock.success).not.toHaveBeenCalled();
  });

  it("shift card (D12): a rejection sends the shown amount and item too, and its amount_changed is the same warning", async () => {
    operator = true;
    rpc.get_shifts_awaiting_authorization = { data: R6_QUEUE, error: null };
    rpc.authorize_shift = { data: null, error: R6_REJECT_AMOUNT_CHANGED };
    renderPage();
    fireEvent.click(within(await cardRow("23 Oct 2026")).getByRole("button", { name: "Reject" }));
    await waitFor(() => expect(toastMock.warning).toHaveBeenCalledWith("The amount changed since the list was loaded, so nothing was recorded.",
      { description: "This shift now bills $240.00; you were shown $200.00. The list has been refreshed — check the new amount, then sign or reject again." }));
    expect(authCalls()).toEqual([sent(R2_SHIFT, "provider", false, 200, "01_011_0107_1_1")]);
    rpc.authorize_shift = { data: R6_EACH_REJECTED, error: null };
    fireEvent.click(within(await cardRow("14 Nov 2026")).getByRole("button", { name: "Reject" }));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("Shift authorisation rejected.", undefined));
    expect(authCalls()[1]).toEqual(sent(R6_IDS.q_each, "provider", false, 100, "UI6_EACH_ITEM"));
  });

  it("shift card (D12): a visit with no price is shown and signed at $0.00, on its item", async () => {
    rpc.get_shifts_awaiting_authorization = { data: R6_QUEUE, error: null };
    rpc.authorize_shift = { data: R6_NP_PENDING, error: null };
    renderPage();
    fireEvent.click(within(await cardRow("13 Nov 2026")).getByRole("button", { name: "Authorise (SC)" }));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("Coordinator sign-off recorded — PRTCAS must sign next.", undefined));
    expect(authCalls()).toEqual([sent(R6_IDS.q_np, "coordinator", true, 0, "01_011_0107_1_1")]);
  });

  it("shift card (D12, D17): amount_required and item_required are warnings, and the list is re-read", async () => {
    rpc.get_shifts_awaiting_authorization = { data: R6_QUEUE, error: null };
    rpc.authorize_shift = { data: null, error: R6_AMOUNT_REQUIRED };
    renderPage();
    const row = await cardRow("12 Nov 2026");
    let before = listCalls();
    fireEvent.click(within(row).getByRole("button", { name: "Authorise (SC)" }));
    await waitFor(() => expect(toastMock.warning).toHaveBeenCalledWith("Nothing was recorded: the amount you were shown wasn't sent with your decision.",
      { description: "Reload the page, check the amount, then sign or reject again." }));
    await waitFor(() => expect(listCalls()).toBeGreaterThan(before));
    rpc.authorize_shift = { data: null, error: R6_ITEM_REQUIRED };
    before = listCalls();
    fireEvent.click(within(await cardRow("12 Nov 2026")).getByRole("button", { name: "Authorise (SC)" }));
    await waitFor(() => expect(toastMock.warning).toHaveBeenCalledWith("Nothing was recorded: the support item you were shown wasn't sent with your decision.",
      { description: "Reload the page, check the support item, then sign or reject again." }));
    await waitFor(() => expect(listCalls()).toBeGreaterThan(before));
    expect(toastMock.error).not.toHaveBeenCalled();
    expect(toastMock.success).not.toHaveBeenCalled();
  });

  it("shift card (D18): a sign-off that cleared the earlier one says the other person must sign again, and the list is re-read", async () => {
    operator = true;
    rpc.get_shifts_awaiting_authorization = { data: R6_CLR_QUEUE_ADM, error: null };
    rpc.authorize_shift = { data: R6_CLR_CLEARED, error: null };
    renderPage();
    const [row] = await cardRows();
    expect(row.textContent).toContain("· SC ✓");
    expect(within(row).queryByRole("button", { name: "Authorise (SC)" })).toBeNull();
    const before = listCalls();
    rpc.get_shifts_awaiting_authorization = { data: R6_CLR_QUEUE_MGR, error: null };
    fireEvent.click(within(row).getByRole("button", { name: "Authorise (PRTCAS)" }));
    await waitFor(() => expect(toastMock.warning).toHaveBeenCalledWith("PRTCAS sign-off recorded, but the coordinator's earlier sign-off no longer counts.",
      { description: "The shift changed after the coordinator signed, so a coordinator must sign again for what the list shows now." }));
    expect(toastMock.success).not.toHaveBeenCalled();
    expect(authCalls()).toEqual([sent(R6_IDS.q_clr, "provider", true, 200, "01_011_0107_1_1")]);
    await waitFor(() => expect(listCalls()).toBeGreaterThan(before));
    // the re-read row: PRTCAS's sign-off given, the coordinator's to give again
    await waitFor(async () => expect((await cardRows())[0].textContent).toContain("· PRTCAS ✓"));
    const [now] = await cardRows();
    expect(now.textContent).not.toContain("SC ✓");
    expect(within(now).getByRole("button", { name: "Authorise (SC)" })).toBeEnabled();
  });

  it("shift card (D12, D17): a row whose amount or item didn't load can't be signed or rejected", async () => {
    operator = true;
    rpc.get_shifts_awaiting_authorization = { data: [ROW_NO_AMOUNT, { ...ROW_NO_ITEM, shift_id: "no-item", shift_date: "2026-11-21" },
      { ...ROW_ONLY_ITEM, shift_id: "only-item", shift_date: "2026-11-22" }], error: null };
    renderPage();
    const [noAmount, noItem, onlyItem] = await cardRows();
    expect(onlyItem.textContent).toContain(`— · The amount didn't load — reload the page before signing.${PAPL}`);
    expect(noAmount.textContent).toContain("— · The amount didn't load — reload the page before signing.");
    expect(noItem.textContent).toContain("$200.00 · 2 h × $100.00/hThe support item didn't load — reload the page before signing.");
    expect(within(noItem).getByTestId("auth-shift-item")).toHaveClass("text-destructive");
    expect(within(noAmount).getByTestId("auth-shift-item").textContent).toBe("The support item didn't load — reload the page before signing.");
    for (const row of [noAmount, noItem, onlyItem]) {
      const buttons = within(row).getAllByRole("button");
      expect(buttons.map((b) => b.textContent)).toEqual(["Authorise (SC)", "Authorise (PRTCAS)", "Reject"]);
      for (const b of buttons) { expect(b).toBeDisabled(); fireEvent.click(b); }
    }
    expect(authCalls()).toEqual([]);
  });

  it("shift card: an auditor login's refusal is shown in plain words", async () => {
    rpc.get_shifts_awaiting_authorization = { data: [{ ...authShift, coordinator_done: false }], error: null };
    rpc.authorize_shift = { data: null, error: { message: "auditor_login_cannot_sign" } };
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Authorise (SC)" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("Auditor logins can't sign off deliveries."));
    expect(toastMock.warning).not.toHaveBeenCalled();
    expect(authCalls()).toEqual([{ _shift_id: "s1", _role: "coordinator", _approve: true, _note: null, _seen_total: 150, _seen_item: "01_011_0107_1_1" }]);
  });
});

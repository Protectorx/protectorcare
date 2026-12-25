import { describe, expect, it, vi, beforeEach } from "vitest";

const calls: Array<{ table: string; filters: Array<[string, unknown]> }> = [];
let linkRows: unknown[] = [];
let legacyRows: unknown[] = [];
let linkError: { message: string } | null = null;

vi.mock("@/integrations/supabase/db", () => {
  const builder = (table: string) => {
    const rec = { table, filters: [] as Array<[string, unknown]> };
    calls.push(rec);
    const b: Record<string, unknown> = {};
    for (const m of ["select", "eq", "is", "in", "order", "limit"]) {
      b[m] = (...args: unknown[]) => { rec.filters.push([m, args]); return b; };
    }
    b.then = (resolve: (v: unknown) => unknown) =>
      resolve(table === "invoice_shift_links" ? { data: linkRows, error: linkError } : { data: legacyRows, error: null });
    return b;
  };
  return { dbUntyped: { from: builder }, dbRpc: vi.fn() };
});

import {
  billBatchErrorText, billingFailedText, billingWeekEnd, billingWeekLabel, billingWeekStart, completionBillingToast,
  fetchShiftInvoiceMap, invoiceDisplayNumber, isBillingFailure, isOpenWeeklyDraft, groupRefusals, issueReasonText, payerLabel,
  refusalText, summariseBillResults, visitDateText, visitLabel, type BillResult,
} from "@/lib/billing-week";

describe("billing week (Monday–Sunday)", () => {
  it("maps every day of a week to its Monday", () => {
    // 2026-09-21 is a Monday; 2026-09-27 is the Sunday that closes that week
    for (const d of ["2026-09-21", "2026-09-23", "2026-09-26", "2026-09-27"]) {
      expect(billingWeekStart(d)).toBe("2026-09-21");
    }
    expect(billingWeekStart("2026-09-28")).toBe("2026-09-28");
    expect(billingWeekStart("2026-09-20")).toBe("2026-09-14");
  });
  it("crosses month and year boundaries", () => {
    expect(billingWeekStart("2027-01-01")).toBe("2026-12-28");
    expect(billingWeekEnd("2026-12-28")).toBe("2027-01-03");
    expect(billingWeekLabel("2026-09-21")).toBe("21–27 Sep");
    expect(billingWeekLabel("2026-09-28")).toBe("28 Sep – 4 Oct");
  });
});

describe("weekly invoice display", () => {
  it("never shows the placeholder number of an open weekly draft", () => {
    const open = { invoice_number: "DRAFT-5f0c", status: "draft", source_type: "participant_week", billing_week_start: "2026-09-21" };
    expect(isOpenWeeklyDraft(open)).toBe(true);
    expect(invoiceDisplayNumber(open)).toBe("Draft · week of 21–27 Sep");
    expect(invoiceDisplayNumber({ ...open, status: "approved", invoice_number: "NDIS-0042" })).toBe("NDIS-0042");
    expect(invoiceDisplayNumber({ invoice_number: "INV-7", status: "draft", source_type: "manual" })).toBe("INV-7");
  });
  it("names the payer from the server payer key", () => {
    expect(payerLabel("ndis.plan_managed:plan:partner")).toBe("Plan-managed");
    expect(payerLabel("aged_care.sah:plan:none")).toBe("Support at Home");
    expect(payerLabel("ndis.ndia_managed:p:none")).toBe("NDIA-managed");
    expect(payerLabel(null)).toBe("Payer");
  });
  it("explains why an invoice was not issued", () => {
    expect(issueReasonText("week_open")).toBe("the week hasn't closed yet");
    expect(issueReasonText("care_plan_cancelled")).toMatch(/care plan was cancelled/);
    expect(issueReasonText("something_new")).toBe("something new");
    expect(issueReasonText(undefined)).toBe("refused");
  });
});

describe("summariseBillResults", () => {
  it("groups added shifts by the weekly invoice they landed on", () => {
    const s = summariseBillResults([
      { shift_id: "a", billed: true, invoice_id: "i1", new_invoice: true, week_start: "2026-09-14", week_closed: true },
      { shift_id: "b", billed: true, invoice_id: "i1", new_invoice: false, week_start: "2026-09-14", week_closed: true },
      { shift_id: "c", billed: true, invoice_id: "i2", new_invoice: true, week_start: "2026-09-21", week_closed: false },
      { shift_id: "d", billed: true, existing: true, invoice_id: "i0" },
      { shift_id: "e", billed: false, reason: "no_unit_price" },
    ]);
    expect(s.added.map((r) => r.shift_id)).toEqual(["a", "b", "c"]);
    expect(s.already).toHaveLength(1);
    expect(s.refused).toHaveLength(1);
    expect(s.invoices).toHaveLength(2);
    expect(s.invoices.find((i) => i.invoiceId === "i1")).toMatchObject({ shifts: 2, isNew: true, weekClosed: true });
  });
});

describe("fetchShiftInvoiceMap", () => {
  beforeEach(() => { calls.length = 0; linkRows = []; legacyRows = []; linkError = null; });

  it("resolves weekly line links and legacy per-shift invoices, ignoring deleted invoices", async () => {
    linkRows = [
      { shift_id: "s1", invoice_id: "w1", invoices: { id: "w1", invoice_number: "DRAFT-w1", status: "draft", total: 300, source_type: "participant_week", billing_week_start: "2026-09-21", deleted_at: null } },
      { shift_id: "s2", invoice_id: "w1", invoices: { id: "w1", invoice_number: "DRAFT-w1", status: "draft", total: 300, source_type: "participant_week", billing_week_start: "2026-09-21", deleted_at: null } },
      { shift_id: "s4", invoice_id: "w9", invoices: { id: "w9", invoice_number: "NDIS-1", status: "approved", total: 1, source_type: "participant_week", billing_week_start: "2026-09-14", deleted_at: "2026-09-25T00:00:00Z" } },
    ];
    legacyRows = [{ id: "l1", invoice_number: "NDIS-0001", status: "approved", total: 120, source_id: "s3", source_type: "client_shift" }];
    const m = await fetchShiftInvoiceMap("t1", ["s1", "s2", "s3", "s4", "s5"]);
    expect(m.get("s1")?.invoice_id).toBe("w1");
    expect(m.get("s2")?.invoice_id).toBe("w1");
    expect(m.get("s3")).toMatchObject({ invoice_id: "l1", source_type: "client_shift" });
    expect(m.has("s4")).toBe(false);
    expect(m.has("s5")).toBe(false);
    const links = calls.find((c) => c.table === "invoice_shift_links");
    expect(links?.filters).toContainEqual(["is", ["released_at", null]]);
    expect(links?.filters).toContainEqual(["eq", ["tenant_id", "t1"]]);
  });

  it("throws on a query error instead of reporting shifts as unbilled", async () => {
    linkError = { message: "permission denied" };
    await expect(fetchShiftInvoiceMap("t1", ["s1"])).rejects.toThrow("permission denied");
  });

  it("does not query for no shifts", async () => {
    const m = await fetchShiftInvoiceMap("t1", []);
    expect(m.size).toBe(0);
    expect(calls).toHaveLength(0);
  });
});

describe("issueReasonText", () => {
  it("shows the database error for an invoice that failed to issue, never a bare 'refused'", () => {
    expect(issueReasonText("error", "Price cap exceeded")).toBe("failed: Price cap exceeded");
    expect(issueReasonText("error")).toBe("failed");
    expect(issueReasonText("week_open")).toMatch(/hasn't closed/);
  });
});

// E2E #14: a refused shift says what to fix — the server's blocker sentence when it sent one.
describe("refused shifts", () => {
  it("prefers the server's blocker over the short reason", () => {
    expect(refusalText({ reason: "classification_pending", blocker: "Set the NDIS plan management type on Sam's care plan." }))
      .toBe("Set the NDIS plan management type on Sam's care plan.");
    expect(refusalText({ reason: "classification_pending" })).toMatch(/management type/);
    // Q40: a plan that isn't live on the shift's date says why, and what to do.
    expect(refusalText({ reason: "no_live_engagement_for_service_date" })).toMatch(/cancelled, expired, under review or not yet approved/);
    expect(refusalText({ reason: "care_plan_cancelled" })).toMatch(/was cancelled \(choose the plan that replaces it/);
    expect(refusalText({ reason: "care_plan_not_live" })).toMatch(/had stopped, or is not yet approved/);
    expect(refusalText({ reason: "no_unit_price" })).toBe("no price");
    expect(refusalText({ reason: "something_new" })).toBe("something new");
    expect(refusalText({})).toBe("refused");
  });

  it("groups shifts that share a blocker and lists bare reasons per shift", () => {
    const labels: Record<string, string> = { a: "Sam 2026-10-01", b: "Sam 2026-10-02", c: "Pat 2026-10-03" };
    const g = groupRefusals([
      { shift_id: "a", billed: false, reason: "classification_pending", blocker: "Fix Sam's plan.", care_plan_id: "p1" },
      { shift_id: "b", billed: false, reason: "classification_pending", blocker: "Fix Sam's plan.", care_plan_id: "p1" },
      { shift_id: "c", billed: false, reason: "no_hours" },
    ], (id) => labels[id]);
    expect(g).toHaveLength(2);
    expect(g[0]).toMatchObject({ text: "Fix Sam's plan.", blocker: true, care_plan_id: "p1" });
    expect(g[0].shifts.map((s) => s.label)).toEqual(["Sam 2026-10-01", "Sam 2026-10-02"]);
    expect(g[1]).toMatchObject({ text: "Pat 2026-10-03: no hours", blocker: false });
  });
});

// FIXES3 D3/D6: bill_selected_shifts bills each visit on its own. A visit whose billing raised comes back as
// {shift_id, billed:false, reason:'billing_failed', error}: rolled back alone, alerted, the others still billed.
// B1 is the real body from the rolled-back probe on the local DB (scratchpad rsc/fix3-ui/probe/d6_probe.out):
// an in-house visit (billed), a staged visit whose remittance insert failed, and a staged visit awaiting sign-offs.
const B1_RESULTS = [
  { unit: "H", hours: 2.00, total: 200.00, billed: true, fee_pct: null, quantity: 2.00, shift_id: "05d11200-907c-4cca-a9f7-3547d03d89c9",
    config_key: "ndis.ndia_managed", invoice_id: "9d895358-b381-4f7d-a8b2-0547b8b73d55", week_start: "2026-10-19", claim_route: "ndia_proda",
    new_invoice: true, week_closed: true, line_item_id: "aa5fe98c-38f8-4985-905f-0e2a4eafdfe2", budget_debited: true, claim_on_issue: true,
    invoice_number: "DRAFT-9d895358-b381-4f7d-a8b2-0547b8b73d55", invoice_status: "draft", ndis_claim_created: false,
    remittance_created: false, classification_version: "1" },
  { error: "The subcontractor's remittance could not be recorded, so the visit was not billed: injected remittance fault",
    billed: false, reason: "billing_failed", shift_id: "a9a94656-0e1f-4bed-afdb-c0a597ce7171" },
  { billed: false, reason: "awaiting_claim_review", shift_id: "f7478bb6-4c54-475f-8107-b223cd9dcbf4" },
] as unknown as BillResult[];
const LABELS: Record<string, string> = {
  "05d11200-907c-4cca-a9f7-3547d03d89c9": visitLabel("RV Alice", "2026-10-20"),
  "a9a94656-0e1f-4bed-afdb-c0a597ce7171": visitLabel("RV Alice", "2026-10-19"),
  "f7478bb6-4c54-475f-8107-b223cd9dcbf4": visitLabel("RV Alice", "2026-10-22"),
};
const FAILED_TEXT = "Couldn't invoice RV Alice on 19 Oct 2026 — billing failed; nothing was charged for this visit. The team has been alerted.";

describe("a visit whose billing failed (D6)", () => {
  it("names a visit by its participant and date", () => {
    expect(visitLabel("RV Alice", "2026-10-19")).toBe("RV Alice on 19 Oct 2026");
    expect(visitLabel("  ", "2026-10-19")).toBe("Participant on 19 Oct 2026");
    expect(visitLabel(null, null)).toBe("Participant");
    expect(visitDateText("2026-01-05")).toBe("5 Jan 2026");
    expect(visitDateText("2026-13-05")).toBe("2026-13-05");
    expect(visitDateText("not a date")).toBe("not a date");
  });

  it("says, in plain words, that nothing was charged and the team was alerted", () => {
    expect(billingFailedText("RV Alice on 19 Oct 2026")).toBe(FAILED_TEXT);
    expect(isBillingFailure({ reason: "billing_failed" })).toBe(true);
    expect(isBillingFailure({ reason: "awaiting_claim_review" })).toBe(false);
    expect(isBillingFailure({})).toBe(false);
  });

  it("the real batch body: the failed visit is not invoiced and never counted as added", () => {
    const s = summariseBillResults(B1_RESULTS);
    expect(s.added.map((r) => r.shift_id)).toEqual(["05d11200-907c-4cca-a9f7-3547d03d89c9"]);
    expect(s.already).toEqual([]);
    expect(s.refused.map((r) => r.reason)).toEqual(["billing_failed", "awaiting_claim_review"]);
    expect(s.failed.map((r) => r.shift_id)).toEqual(["a9a94656-0e1f-4bed-afdb-c0a597ce7171"]);
    expect(s.invoices).toEqual([{ invoiceId: "9d895358-b381-4f7d-a8b2-0547b8b73d55", weekStart: "2026-10-19", weekClosed: true, shifts: 1, isNew: true }]);
  });

  it("a body that says billed but billing_failed is still a failure, never added or put on an invoice", () => {
    const odd = [{ shift_id: "x", billed: true, reason: "billing_failed", invoice_id: "i9", error: "boom" },
                 { shift_id: "y", billed: true, existing: true, reason: "billing_failed", invoice_id: "i9" }] as BillResult[];
    const s = summariseBillResults(odd);
    expect(s.added).toEqual([]);
    expect(s.already).toEqual([]);
    expect(s.refused.map((r) => r.shift_id)).toEqual(["x", "y"]);
    expect(s.failed.map((r) => r.shift_id)).toEqual(["x", "y"]);
    expect(s.invoices).toEqual([]);
    // and anything short of billed: true is not billed
    expect(summariseBillResults([{ shift_id: "z", billed: "true" as unknown as boolean, invoice_id: "i1" }]).added).toEqual([]);
  });

  it("each failure is listed on its own with its own words and the error, next to the other refusals", () => {
    const g = groupRefusals(summariseBillResults(B1_RESULTS).refused, (id) => LABELS[id]);
    expect(g).toEqual([
      { text: FAILED_TEXT, blocker: false, failed: true,
        shifts: [{ shift_id: "a9a94656-0e1f-4bed-afdb-c0a597ce7171", label: "RV Alice on 19 Oct 2026" }],
        detail: "The subcontractor's remittance could not be recorded, so the visit was not billed: injected remittance fault" },
      { text: "RV Alice on 22 Oct 2026: its subcontractor claim still needs both sign-offs (Subcontractor claims)", blocker: false,
        shifts: [{ shift_id: "f7478bb6-4c54-475f-8107-b223cd9dcbf4", label: "RV Alice on 22 Oct 2026" }], care_plan_id: undefined },
    ]);
    // two failures are two lines, even for the same participant and day; a missing error adds no detail
    const two = groupRefusals([
      { shift_id: "a", billed: false, reason: "billing_failed", error: "  " },
      { shift_id: "b", billed: false, reason: "billing_failed" },
    ], () => "Sam on 1 Oct 2026");
    expect(two).toHaveLength(2);
    expect(two.map((x) => x.shifts[0].shift_id)).toEqual(["a", "b"]);
    expect(two.every((x) => x.failed && x.detail === undefined && !("detail" in x))).toBe(true);
    // a failure never borrows a blocker sentence
    expect(groupRefusals([{ shift_id: "c", billed: false, reason: "billing_failed", blocker: "Fix Sam's plan." }], () => "Sam on 1 Oct 2026")[0])
      .toMatchObject({ text: billingFailedText("Sam on 1 Oct 2026"), blocker: false, failed: true });
  });

  it("names the subcontractor-claim refusals in plain words", () => {
    expect(refusalText({ reason: "awaiting_claim_review" })).toBe("its subcontractor claim still needs both sign-offs (Subcontractor claims)");
    expect(refusalText({ reason: "claim_not_submitted" })).toBe("the subcontractor hasn't submitted this visit on an invoice yet");
    expect(refusalText({ reason: "claim_rejected" })).toBe("its subcontractor claim was rejected");
    expect(refusalText({ reason: "billed_through_prtcas_claim" })).toBe("it is billed through its subcontractor claim (Subcontractor claims)");
  });
});

// FIXES4 D8/D10: a subcontractor's visit whose two sign-offs were cleared after both were given, because what it bills
// changed, is awaiting re-authorisation: {shift_id, billed:false, reason:'awaiting_reauthorisation'}. Nothing was billed
// and no liability was recorded; two fresh sign-offs bill it. The bodies are the real ones from the rolled-back probe on
// the local DB (scratchpad rsc/fix4-ui/probe/d10_probe.out). r: pre-authorised, the worker checked out 20 min late on
// the app. r2: pre-authorised, a manager then raised the hours. s2: a staged space visit with no sign-off. n: an
// in-house visit. u: a subcontractor delivery nobody signed.
const D10 = {
  r: "35155553-cecc-49d9-914b-d2f21e519c59", r2: "540271ea-c4fc-4fb7-85ab-8d323008caee", s2: "75e72f89-1c58-4481-9e50-82970148789d",
  n: "c2113f70-2aa1-4987-a7c7-fc57d81e3024", u: "c3cc5ec2-adea-4a5e-8199-bb85fb85ce97",
};
const D10_BATCH = {"billed": 1, "results": [{"billed": false, "reason": "awaiting_reauthorisation", "shift_id": "35155553-cecc-49d9-914b-d2f21e519c59"}, {"billed": false, "reason": "awaiting_reauthorisation", "shift_id": "540271ea-c4fc-4fb7-85ab-8d323008caee"}, {"billed": false, "reason": "awaiting_claim_review", "shift_id": "75e72f89-1c58-4481-9e50-82970148789d"}, {"unit": "H", "hours": 2.00, "total": 200.00, "billed": true, "fee_pct": null, "quantity": 2.00, "shift_id": "c2113f70-2aa1-4987-a7c7-fc57d81e3024", "config_key": "ndis.ndia_managed", "invoice_id": "8ffa1b1a-2e20-4cc4-9344-4e5ed12ea55d", "week_start": "2026-10-19", "claim_route": "ndia_proda", "new_invoice": true, "week_closed": true, "line_item_id": "085271f2-209a-49cf-a6a1-406d97a9b81b", "budget_debited": true, "claim_on_issue": true, "invoice_number": "DRAFT-8ffa1b1a-2e20-4cc4-9344-4e5ed12ea55d", "invoice_status": "draft", "ndis_claim_created": false, "remittance_created": false, "classification_version": "1"}, {"billed": false, "reason": "unauthorized_subcontractor", "shift_id": "c3cc5ec2-adea-4a5e-8199-bb85fb85ce97"}], "not_billed": 4};
const D10_ONLY_R = {"billed": 0, "results": [{"billed": false, "reason": "awaiting_reauthorisation", "shift_id": "35155553-cecc-49d9-914b-d2f21e519c59"}], "not_billed": 1};
// From Shifts again, after the two fresh sign-offs on r billed it at $233
const D10_AGAIN = {"billed": 0, "results": [{"billed": true, "existing": true, "shift_id": "35155553-cecc-49d9-914b-d2f21e519c59", "invoice_id": "8c48c1f7-a2da-4fe4-9189-2e7aa04cd2cf", "invoice_number": "DRAFT-8c48c1f7-a2da-4fe4-9189-2e7aa04cd2cf"}], "not_billed": 1};
const D10_DATES: Record<string, string> = { r: "2026-11-04", r2: "2026-10-23", s2: "2026-10-22", n: "2026-10-20", u: "2026-10-21" };
const d10Label = (id: string) => {
  const k = Object.entries(D10).find(([, v]) => v === id)?.[0];
  return k ? visitLabel("RV Alice", D10_DATES[k]) : "a selected shift";
};
const REAUTH = "the sign-offs were cleared because the hours, price or support item changed — both people need to sign again (Subcontractor Claims → Shift authorisations)";
const results = (b: { results: unknown[] }) => b.results as unknown as BillResult[];

describe("a visit whose sign-offs were cleared: awaiting re-authorisation (D10)", () => {
  it("says in plain words that the sign-offs were cleared and both people sign again; it is not a billing failure", () => {
    expect(refusalText({ reason: "awaiting_reauthorisation" })).toBe(REAUTH);
    expect(isBillingFailure({ reason: "awaiting_reauthorisation" })).toBe(false);
  });

  it("the real batch: only the in-house visit is added; the cleared visits are refused, never failed or invoiced", () => {
    const s = summariseBillResults(results(D10_BATCH));
    expect(s.added.map((r) => r.shift_id)).toEqual([D10.n]);
    expect(s.already).toEqual([]);
    expect(s.refused.map((r) => [r.shift_id, r.reason])).toEqual([
      [D10.r, "awaiting_reauthorisation"], [D10.r2, "awaiting_reauthorisation"], [D10.s2, "awaiting_claim_review"], [D10.u, "unauthorized_subcontractor"],
    ]);
    expect(s.failed).toEqual([]);
    expect(s.invoices).toEqual([{ invoiceId: "8ffa1b1a-2e20-4cc4-9344-4e5ed12ea55d", weekStart: "2026-10-19", weekClosed: true, shifts: 1, isNew: true }]);
  });

  it("each cleared visit is its own line: '<participant> on <date>: the sign-offs were cleared …', next to the other refusals", () => {
    const line = (id: string, text: string) => ({ text, blocker: false, shifts: [{ shift_id: id, label: d10Label(id) }], care_plan_id: undefined });
    expect(groupRefusals(summariseBillResults(results(D10_BATCH)).refused, d10Label)).toEqual([
      line(D10.r, `RV Alice on 4 Nov 2026: ${REAUTH}`),
      line(D10.r2, `RV Alice on 23 Oct 2026: ${REAUTH}`),
      line(D10.s2, "RV Alice on 22 Oct 2026: its subcontractor claim still needs both sign-offs (Subcontractor claims)"),
      line(D10.u, "RV Alice on 21 Oct 2026: subcontractor delivery not authorised"),
    ]);
  });

  it("only the cleared visit: one line, nothing added", () => {
    const s = summariseBillResults(results(D10_ONLY_R));
    expect([s.added, s.already, s.failed, s.invoices]).toEqual([[], [], [], []]);
    expect(groupRefusals(s.refused, d10Label).map((g) => g.text)).toEqual([`RV Alice on 4 Nov 2026: ${REAUTH}`]);
  });

  it("after two fresh sign-offs the visit is billed: From Shifts finds it already invoiced", () => {
    const s = summariseBillResults(results(D10_AGAIN));
    expect(s.already.map((r) => r.shift_id)).toEqual([D10.r]);
    expect([s.added, s.refused, s.failed]).toEqual([[], [], []]);
  });
});

// FIXES5 D15: the completion wizard (ShiftCompletionWizard) bills through bill_my_completed_shift and shows a visit that
// wasn't billed in the same words as From Shifts' "Not invoiced" panel. Real bodies from the rolled-back round-5 probe on
// 54322 (scratchpad rsc/fix5-ui/probe/d12_probe.sql; vt/fixtures.py checks these copies): W_R3 and W_U are the worker's own
// call (r3 pre-authorised at $200, then raised to 2.4 h: sign-offs cleared; u delivered and never signed); W_N, W_N_AGAIN,
// W_S2 and W_Q_PRE the manager's (in-house n billed, then again; s2 a staged space visit; q_pre not delivered yet).
const W_R3 = {"billed": false, "reason": "awaiting_reauthorisation"};
const W_U = {"billed": false, "reason": "unauthorized_subcontractor"};
// FIXES6 D17, round-6 probe (scratchpad rsc/fix6-ui/probe/d17_probe.sql; vt/fixtures6.py checks this copy and that the
// round-5 copies around it are unchanged but for generated ids): r4 was signed by both at $200 on 01_011_0107_1_1,
// delivered on time, then a manager moved it to another support item (the shift's scope trigger cleared the sign-offs,
// marker "support item"); the worker's own bill_my_completed_shift.
const W_R4 = {"billed": false, "reason": "awaiting_reauthorisation"};
const W_N = {"unit": "H", "hours": 2.00, "total": 200.00, "billed": true, "fee_pct": null, "quantity": 2.00, "config_key": "ndis.ndia_managed", "invoice_id": "c3349843-7fbf-4098-9fab-e015fa354ae1", "week_start": "2026-10-19", "claim_route": "ndia_proda", "new_invoice": false, "week_closed": true, "line_item_id": "004ff257-2c03-4023-879d-19cb6b5f1205", "budget_debited": true, "claim_on_issue": true, "invoice_number": "DRAFT-c3349843-7fbf-4098-9fab-e015fa354ae1", "invoice_status": "draft", "ndis_claim_created": false, "remittance_created": false, "classification_version": "1"};
const W_N_AGAIN = {"billed": true, "existing": true, "invoice_id": "c3349843-7fbf-4098-9fab-e015fa354ae1", "invoice_number": "DRAFT-c3349843-7fbf-4098-9fab-e015fa354ae1"};
const W_S2 = {"billed": false, "reason": "awaiting_claim_review"};
const W_Q_PRE = {"billed": false, "reason": "not_completed"};
const OFFICE = "Your office will need to review it before it can be invoiced.";
const NOT_BILLED = "Shift completed, but it wasn't billed automatically.";

describe("the completion wizard's billing toast (D15)", () => {
  it("a visit awaiting re-authorisation: From Shifts' words, then who reviews it", () => {
    expect(completionBillingToast(W_R3, "RV Alice")).toEqual({
      tone: "warning", message: NOT_BILLED,
      description: `The sign-offs were cleared because the hours, price or support item changed — both people need to sign again (Subcontractor Claims → Shift authorisations). ${OFFICE}`,
    });
  });
  it("a visit whose support item was edited after both sign-offs (D17): the same words, which name the item", () => {
    const t = completionBillingToast(W_R4, "RV Alice")!;
    expect(t).toEqual(completionBillingToast(W_R3, "RV Alice"));
    expect(t.description).toContain("because the hours, price or support item changed");
  });
  it("every other real refusal also uses refusalText, never the raw code", () => {
    for (const [bill, words] of [
      [W_U, "Subcontractor delivery not authorised."],
      [W_S2, "Its subcontractor claim still needs both sign-offs (Subcontractor claims)."],
      [W_Q_PRE, "Not completed."],
    ] as const) {
      const t = completionBillingToast(bill, "RV Alice")!;
      expect(t).toEqual({ tone: "warning", message: NOT_BILLED, description: `${words} ${OFFICE}` });
      expect(t.description).toBe(`${refusalText(bill).charAt(0).toUpperCase()}${refusalText(bill).slice(1)}. ${OFFICE}`);
      expect(t.description).not.toContain(bill.reason);
      expect(t.description).not.toContain("_");
    }
  });
  it("a server blocker sentence is used as it is; no body or no reason says the server didn't say", () => {
    expect(completionBillingToast({ billed: false, reason: "no_engagement_for_service_date", blocker: "No care plan covers RV Alice on 21 Oct 2026." }, "RV Alice")!.description)
      .toBe(`No care plan covers RV Alice on 21 Oct 2026. ${OFFICE}`);
    expect(completionBillingToast(null, "RV Alice")!.description).toBe(`The server didn't say why. ${OFFICE}`);
    expect(completionBillingToast({ billed: false }, "RV Alice")!.description).toBe(`The server didn't say why. ${OFFICE}`);
    expect(completionBillingToast({ billed: false, reason: "some_new_reason" }, "RV Alice")!.description).toBe(`Some new reason. ${OFFICE}`);
  });
  it("a billing failure is never reported as billed", () => {
    expect(completionBillingToast({ billed: true, reason: "billing_failed", week_start: "2026-10-19" }, "RV Alice")!.tone).toBe("warning");
  });
  it("billed: names the participant's week; already on an invoice: nothing to say", () => {
    expect(completionBillingToast(W_N, "RV Alice")).toEqual({ tone: "success", message: "Added to RV Alice's invoice for the week of 19–25 Oct." });
    expect(completionBillingToast(W_N, null)).toEqual({ tone: "success", message: "Added to the participant's invoice for the week of 19–25 Oct." });
    expect(completionBillingToast(W_N_AGAIN, "RV Alice")).toBeNull();
    expect(completionBillingToast({ billed: true }, "RV Alice")).toBeNull();
  });
});

// The batch-level refusals stay batch-level (nothing invoiced). Texts from the same probe (B3, B3b, B3c).
describe("bill_selected_shifts batch refusals", () => {
  it("are put into plain words", () => {
    expect(billBatchErrorText("UNPRICED_SHIFTS: these shifts have no price set, so nothing was invoiced: RV Alice on 2026-10-21"))
      .toBe("These shifts have no price set, so nothing was invoiced: RV Alice on 2026-10-21. Set the support item / price on each shift, then invoice again.");
    expect(billBatchErrorText("Some selected shifts were not found in your organisation"))
      .toBe("Some selected shifts no longer exist in your organisation, so nothing was invoiced. Reload the list and try again.");
    expect(billBatchErrorText("Select at least one shift")).toBe("Select at least one shift.");
    expect(billBatchErrorText("unauthenticated")).toBe("Your session has ended — sign in again. Nothing was invoiced.");
    expect(billBatchErrorText("Only managers and admins can invoice shifts")).toBe("Only managers and admins can invoice shifts. Nothing was invoiced.");
  });
  it("pass anything else through, and never return an empty message", () => {
    expect(billBatchErrorText("Failed to fetch")).toBe("Failed to fetch");
    expect(billBatchErrorText("")).toBe("Invoicing failed.");
    expect(billBatchErrorText(null)).toBe("Invoicing failed.");
    expect(billBatchErrorText("UNPRICED_SHIFTS: done.")).toBe("Done. Set the support item / price on each shift, then invoice again.");
  });
});

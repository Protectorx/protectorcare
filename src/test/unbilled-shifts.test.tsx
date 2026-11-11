// Finance → From Shifts lists the completed shifts not yet on an invoice (E2E #12 follow-up).
// The list filtered on compliance_status = 'completed', which only the web completion wizard sets —
// the worker app's clock-out never does — so every app-completed shift the server had not billed was
// hidden and the tab said "Every completed shift is on an invoice" while Billing Ops listed the same
// shifts as "Delivered, not yet billed". The list now follows the server's billing rule, scans past
// already-billed shifts instead of a fixed 200-row window, and never claims "all invoiced" unchecked.
import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

type Call = { table: string; ops: Array<[string, unknown[]]> };
const calls: Call[] = [];
let shiftRows: Array<Record<string, unknown>> = [];
let shiftError: { message: string } | null = null;
let linkedShiftIds = new Set<string>();
let legacyShiftIds = new Set<string>();
// RPC answers by function name (weekly_invoice_drafts etc. answer [] by default).
const rpcRes: Record<string, { data: unknown; error: { message: string } | null }> = {};
const rpcCalls: Array<[string, unknown]> = [];

vi.mock("@/integrations/supabase/db", () => {
  const builder = (table: string) => {
    const rec: Call = { table, ops: [] };
    calls.push(rec);
    const b: Record<string, unknown> = {};
    for (const m of ["select", "eq", "is", "in", "lte", "order", "limit", "range"]) {
      b[m] = (...args: unknown[]) => { rec.ops.push([m, args]); return b; };
    }
    b.then = (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) => {
      const ids = (rec.ops.find(([m, a]) => m === "in" && (a[0] === "shift_id" || a[0] === "source_id"))?.[1][1] ?? []) as string[];
      let res: unknown;
      if (table === "client_shifts") {
        // Apply the equality filters like PostgREST would, so a stray filter (compliance_status) bites.
        const matching = shiftRows.filter((r) => rec.ops.every(([m, a]) => m !== "eq" || r[a[0] as string] === a[1]));
        const range = rec.ops.find(([m]) => m === "range")?.[1] as [number, number] | undefined;
        res = shiftError ? { data: null, error: shiftError }
          : { data: range ? matching.slice(range[0], range[1] + 1) : matching, error: null };
      } else if (table === "invoice_shift_links") {
        res = { data: ids.filter((id) => linkedShiftIds.has(id)).map((id) => ({
          shift_id: id, invoice_id: `inv-${id}`,
          invoices: { id: `inv-${id}`, invoice_number: "INV-1", status: "draft", total: 1, source_type: "participant_week", billing_week_start: null, deleted_at: null },
        })), error: null };
      } else if (table === "invoices") {
        res = { data: ids.filter((id) => legacyShiftIds.has(id)).map((id) => ({
          id: `legacy-${id}`, invoice_number: "INV-0", status: "sent", total: 1, source_id: id, source_type: "client_shift",
        })), error: null };
      } else {
        res = { data: [], error: null };
      }
      return Promise.resolve(res).then(resolve, reject);
    };
    return b;
  };
  return {
    dbUntyped: { from: builder },
    dbRpc: vi.fn(async (fn: string, args?: unknown) => {
      rpcCalls.push([fn, args]);
      return rpcRes[fn] ?? { data: [], error: null };
    }),
  };
});
vi.mock("@/integrations/supabase/client", async () => ({ supabase: (await import("@/integrations/supabase/db")).dbUntyped }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ tenant: { id: "t1", name: "Harbour Care" }, user: { id: "u1" } }) }));
vi.mock("@/hooks/use-tenant-settings", () => ({ useTenantSettings: () => ({ formatCurrency: (n: number) => `$${Number(n).toFixed(2)}` }) }));
vi.mock("@/lib/workflow-trigger", () => ({ triggerWorkflow: vi.fn() }));
const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }));
vi.mock("sonner", () => ({ toast: toastMock }));

import { fetchUnbilledCompletedShifts } from "@/lib/unbilled-shifts";
import ShiftInvoiceGenerator from "@/components/finance/ShiftInvoiceGenerator";

// A completed shift as the worker app leaves it: status completed, compliance_status still 'pending'.
function shift(id: string, date: string, extra: Record<string, unknown> = {}) {
  return {
    id, tenant_id: "t1", shift_date: date, status: "completed", compliance_status: "pending", start_time: "09:00", end_time: "11:00",
    unit_price: 67.56, client_id: "c1", clients: { name: "E2E Pat Participant", email: null }, employees: { full_name: "E2E Worker" },
    ...extra,
  };
}

beforeEach(() => {
  calls.length = 0;
  shiftRows = [];
  shiftError = null;
  linkedShiftIds = new Set();
  legacyShiftIds = new Set();
  for (const k of Object.keys(rpcRes)) delete rpcRes[k];
  rpcCalls.length = 0;
  Object.values(toastMock).forEach((f) => f.mockClear());
});

describe("fetchUnbilledCompletedShifts", () => {
  it("asks for the tenant's completed, delivered shifts — never filtered on compliance_status", async () => {
    shiftRows = [shift("s1", "2026-10-17")];
    await fetchUnbilledCompletedShifts("t1", "2026-10-22");
    const q = calls.find((c) => c.table === "client_shifts")!;
    const eqs = q.ops.filter(([m]) => m === "eq").map(([, a]) => a);
    expect(eqs).toContainEqual(["tenant_id", "t1"]);
    expect(eqs).toContainEqual(["status", "completed"]);
    expect(eqs.some((a) => a[0] === "compliance_status")).toBe(false);
    expect(q.ops).toContainEqual(["lte", ["shift_date", "2026-10-22"]]);
  });

  it("keeps compliance-pending shifts and drops those on a weekly or legacy invoice", async () => {
    shiftRows = [shift("s1", "2026-10-17"), shift("s2", "2026-10-16"), shift("s3", "2026-10-15"), shift("s4", "2026-09-15")];
    linkedShiftIds = new Set(["s2"]);
    legacyShiftIds = new Set(["s3"]);
    const r = await fetchUnbilledCompletedShifts("t1", "2026-10-22");
    expect(r.shifts.map((s) => s.id)).toEqual(["s1", "s4"]);
    expect(r.complete).toBe(true);
    expect(r.scanned).toBe(4);
  });

  it("pages past already-billed shifts, so an older unbilled one is still found", async () => {
    // 7 newer shifts all billed, then the unbilled one — beyond a first page of 3.
    shiftRows = [...Array.from({ length: 7 }, (_, i) => shift(`b${i}`, "2026-10-20")), shift("old", "2026-08-01")];
    linkedShiftIds = new Set(Array.from({ length: 7 }, (_, i) => `b${i}`));
    const r = await fetchUnbilledCompletedShifts("t1", "2026-10-22", { pageSize: 3, maxScan: 100 });
    expect(r.shifts.map((s) => s.id)).toEqual(["old"]);
    expect(r.complete).toBe(true);
    const ranges = calls.filter((c) => c.table === "client_shifts").map((c) => c.ops.find(([m]) => m === "range")![1]);
    expect(ranges).toEqual([[0, 2], [3, 5], [6, 8]]);
    // A stable total order: shift_date, then id.
    const order = calls.find((c) => c.table === "client_shifts")!.ops.filter(([m]) => m === "order").map(([, a]) => a[0]);
    expect(order).toEqual(["shift_date", "id"]);
  });

  it("says the scan is incomplete when it stops at the cap with shifts left unchecked", async () => {
    shiftRows = Array.from({ length: 10 }, (_, i) => shift(`b${i}`, "2026-10-20"));
    linkedShiftIds = new Set(shiftRows.map((s) => s.id as string));
    const r = await fetchUnbilledCompletedShifts("t1", "2026-10-22", { pageSize: 3, maxScan: 6 });
    expect(r).toEqual({ shifts: [], complete: false, scanned: 6 });
  });

  it("throws on a failed read instead of returning no shifts", async () => {
    shiftError = { message: "permission denied for table client_shifts" };
    await expect(fetchUnbilledCompletedShifts("t1", "2026-10-22")).rejects.toThrow("permission denied for table client_shifts");
  });
});

function renderGenerator() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}><ShiftInvoiceGenerator /></QueryClientProvider>);
}

describe("From Shifts tab", () => {
  it("lists the worker-app shifts Billing Ops counts as unbilled, not 'Every completed shift is on an invoice'", async () => {
    shiftRows = [shift("s1", "2026-10-17"), shift("s2", "2026-10-16"), shift("s3", "2026-09-15")];
    renderGenerator();
    expect(await screen.findByText("Completed Shifts Ready to Invoice")).toBeInTheDocument();
    expect(screen.queryByText("Every completed shift is on an invoice")).toBeNull();
    const rows = screen.getAllByRole("row").filter((r) => within(r).queryByText("E2E Pat Participant"));
    expect(rows).toHaveLength(3);
    expect(screen.getByText(/3 completed shift\(s\) not yet on an invoice — 3 priced\./)).toBeInTheDocument();
    expect(screen.queryByText(/full compliance/)).toBeNull();
  });

  it("shows 'Every completed shift is on an invoice' only when every completed shift really is", async () => {
    shiftRows = [shift("s1", "2026-10-17")];
    linkedShiftIds = new Set(["s1"]);
    renderGenerator();
    expect(await screen.findByText("Every completed shift is on an invoice")).toBeInTheDocument();
  });

  it("a failed read is an error, never the empty state", async () => {
    shiftError = { message: "boom" };
    renderGenerator();
    expect(await screen.findByText("Couldn't load completed shifts")).toBeInTheDocument();
    expect(screen.queryByText("Every completed shift is on an invoice")).toBeNull();
  });
});

// FIXES3 D6: one visit's billing failure in a manual batch. bill_selected_shifts bills each visit on its own; the
// failed one comes back as {shift_id, billed:false, reason:'billing_failed', error} (rolled back alone, alerted).
// The batch body is the real one from the rolled-back probe (scratchpad rsc/fix3-ui/probe/d6_probe.out, B1/B2).
const N = "05d11200-907c-4cca-a9f7-3547d03d89c9"; // in-house, billed
const S = "a9a94656-0e1f-4bed-afdb-c0a597ce7171"; // staged, its remittance insert failed
const S2 = "f7478bb6-4c54-475f-8107-b223cd9dcbf4"; // staged, awaiting both sign-offs
const FAULT = "The subcontractor's remittance could not be recorded, so the visit was not billed: injected remittance fault";
const BILLED_N = {
  unit: "H", hours: 2.00, total: 200.00, billed: true, fee_pct: null, quantity: 2.00, shift_id: N, config_key: "ndis.ndia_managed",
  invoice_id: "9d895358-b381-4f7d-a8b2-0547b8b73d55", week_start: "2026-10-19", claim_route: "ndia_proda", new_invoice: true,
  week_closed: true, line_item_id: "aa5fe98c-38f8-4985-905f-0e2a4eafdfe2", budget_debited: true, claim_on_issue: true,
  invoice_number: "DRAFT-9d895358-b381-4f7d-a8b2-0547b8b73d55", invoice_status: "draft", ndis_claim_created: false,
  remittance_created: false, classification_version: "1",
};
const FAILED_S = { error: FAULT, billed: false, reason: "billing_failed", shift_id: S };
const B1 = { billed: 1, results: [BILLED_N, FAILED_S, { billed: false, reason: "awaiting_claim_review", shift_id: S2 }], not_billed: 2 };
const B2 = { billed: 0, results: [FAILED_S], not_billed: 1 };
const FAILED_TEXT = "Couldn't invoice RV Alice on 19 Oct 2026 — billing failed; nothing was charged for this visit. The team has been alerted.";
const alice = { clients: { name: "RV Alice", email: null } };

async function runBatch(n: number) {
  renderGenerator();
  expect(await screen.findByText("Completed Shifts Ready to Invoice")).toBeInTheDocument();
  fireEvent.click(screen.getAllByRole("checkbox")[0]); // select all
  fireEvent.click(screen.getByRole("button", { name: `Add to weekly invoices (${n})` }));
  fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Add to invoices" }));
}

describe("From Shifts: a visit whose billing failed (D6)", () => {
  it("is shown as a failure for that visit, next to the visit that did bill — never counted as invoiced", async () => {
    shiftRows = [shift(S, "2026-10-19", alice), shift(N, "2026-10-20", alice), shift(S2, "2026-10-22", alice)];
    rpcRes.bill_selected_shifts = { data: B1, error: null };
    await runBatch(3);
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledTimes(1));
    // only the one billed visit is reported as added
    expect(toastMock.success.mock.calls[0][0]).toBe("1 shift(s) added to 1 weekly invoice(s)");
    expect(toastMock.error).toHaveBeenCalledWith("2 shift(s) were NOT invoiced", {
      description: "See \"Not invoiced\" above the shift list for what to fix.", duration: 12000,
    });
    expect(rpcCalls.find(([fn]) => fn === "bill_selected_shifts")![1]).toEqual({ _shift_ids: expect.arrayContaining([N, S, S2]) });
    const panel = await screen.findByRole("alert");
    expect(within(panel).getByText(/Not invoiced — 2 shift\(s\)/)).toBeInTheDocument();
    expect(within(panel).getByText(FAILED_TEXT)).toBeInTheDocument();
    // the raw database error stays in the team alert; managers see plain words only
    expect(panel.textContent).not.toContain(FAULT);
    expect(within(panel).getByText("RV Alice on 22 Oct 2026: its subcontractor claim still needs both sign-offs (Subcontractor claims)")).toBeInTheDocument();
    expect(within(panel).getByText("The other 1 shift(s) from this run were added to weekly invoices.")).toBeInTheDocument();
    // the failed visit is still in the list, marked, after the list is read again
    const failedRow = screen.getAllByRole("row").find((r) => within(r).queryByText("2026-10-19"))!;
    expect(within(failedRow).getByText("Billing failed — not invoiced")).toBeInTheDocument();
    const otherRow = screen.getAllByRole("row").find((r) => within(r).queryByText("2026-10-22"))!;
    expect(within(otherRow).queryByText("Billing failed — not invoiced")).toBeNull();
  });

  it("when every selected visit failed: an error, no success toast, and the failure in its own words", async () => {
    shiftRows = [shift(S, "2026-10-19", alice)];
    rpcRes.bill_selected_shifts = { data: B2, error: null };
    await runBatch(1);
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("1 shift(s) were NOT invoiced", { description: FAILED_TEXT, duration: 12000 }));
    expect(toastMock.success).not.toHaveBeenCalled();
    expect(toastMock.info).not.toHaveBeenCalled();
    const panel = await screen.findByRole("alert");
    expect(within(panel).getByText(FAILED_TEXT)).toBeInTheDocument();
    expect(within(panel).queryByText(/were added to weekly invoices/)).toBeNull();
  });

  it("the failure stays on screen even if the list then has nothing left to invoice", async () => {
    shiftRows = [shift(S, "2026-10-19", alice)];
    rpcRes.bill_selected_shifts = { data: B2, error: null };
    renderGenerator();
    expect(await screen.findByText("Completed Shifts Ready to Invoice")).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole("checkbox")[0]);
    fireEvent.click(screen.getByRole("button", { name: "Add to weekly invoices (1)" }));
    linkedShiftIds = new Set([S]); // the next read finds nothing left to invoice
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Add to invoices" }));
    expect(await screen.findByText("Every completed shift is on an invoice")).toBeInTheDocument();
    expect(within(screen.getByRole("alert")).getByText(FAILED_TEXT)).toBeInTheDocument();
    fireEvent.click(within(screen.getByRole("alert")).getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("a batch-level refusal is an error in plain words; a body without results is never reported as invoiced", async () => {
    shiftRows = [shift(N, "2026-10-20", alice)];
    rpcRes.bill_selected_shifts = { data: null, error: { message: "Some selected shifts were not found in your organisation" } };
    await runBatch(1);
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(
      "Some selected shifts no longer exist in your organisation, so nothing was invoiced. Reload the list and try again.", { duration: 12000 }));
    expect(toastMock.success).not.toHaveBeenCalled();

    toastMock.error.mockClear();
    rpcRes.bill_selected_shifts = { data: { billed: 1, not_billed: 0 }, error: null };
    fireEvent.click(screen.getByRole("button", { name: "Add to invoices" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(
      "The server didn't confirm what was invoiced — reload the list to check before invoicing again.", { duration: 12000 }));
    expect(toastMock.success).not.toHaveBeenCalled();
  });
});

// FIXES4 D8/D10: a subcontractor's visit whose two sign-offs were cleared after both were given (what it bills changed)
// comes back as {shift_id, billed:false, reason:'awaiting_reauthorisation'}: nothing billed, no liability, two fresh
// sign-offs bill it. The bodies are the real ones from the rolled-back probe (scratchpad rsc/fix4-ui/probe/d10_probe.out):
// r (the worker checked out 20 min late), r2 (a manager raised the hours), s2 (staged, no sign-off), n (in-house, billed),
// u (a subcontractor delivery nobody signed).
const R = "35155553-cecc-49d9-914b-d2f21e519c59";
const R2 = "540271ea-c4fc-4fb7-85ab-8d323008caee";
const S2_D10 = "75e72f89-1c58-4481-9e50-82970148789d";
const N_D10 = "c2113f70-2aa1-4987-a7c7-fc57d81e3024";
const U = "c3cc5ec2-adea-4a5e-8199-bb85fb85ce97";
const D10_BATCH = {"billed": 1, "results": [{"billed": false, "reason": "awaiting_reauthorisation", "shift_id": "35155553-cecc-49d9-914b-d2f21e519c59"}, {"billed": false, "reason": "awaiting_reauthorisation", "shift_id": "540271ea-c4fc-4fb7-85ab-8d323008caee"}, {"billed": false, "reason": "awaiting_claim_review", "shift_id": "75e72f89-1c58-4481-9e50-82970148789d"}, {"unit": "H", "hours": 2.00, "total": 200.00, "billed": true, "fee_pct": null, "quantity": 2.00, "shift_id": "c2113f70-2aa1-4987-a7c7-fc57d81e3024", "config_key": "ndis.ndia_managed", "invoice_id": "8ffa1b1a-2e20-4cc4-9344-4e5ed12ea55d", "week_start": "2026-10-19", "claim_route": "ndia_proda", "new_invoice": true, "week_closed": true, "line_item_id": "085271f2-209a-49cf-a6a1-406d97a9b81b", "budget_debited": true, "claim_on_issue": true, "invoice_number": "DRAFT-8ffa1b1a-2e20-4cc4-9344-4e5ed12ea55d", "invoice_status": "draft", "ndis_claim_created": false, "remittance_created": false, "classification_version": "1"}, {"billed": false, "reason": "unauthorized_subcontractor", "shift_id": "c3cc5ec2-adea-4a5e-8199-bb85fb85ce97"}], "not_billed": 4};
const D10_ONLY_R = {"billed": 0, "results": [{"billed": false, "reason": "awaiting_reauthorisation", "shift_id": "35155553-cecc-49d9-914b-d2f21e519c59"}], "not_billed": 1};
const REAUTH = "the sign-offs were cleared because the hours, price or support item changed — both people need to sign again (Subcontractor Claims → Shift authorisations)";
const R_TEXT = `RV Alice on 4 Nov 2026: ${REAUTH}`;
const R2_TEXT = `RV Alice on 23 Oct 2026: ${REAUTH}`;

describe("From Shifts: a visit whose sign-offs were cleared (D10)", () => {
  it("says, per visit, that the sign-offs were cleared and both people sign again — next to the visit that did bill", async () => {
    shiftRows = [shift(N_D10, "2026-10-20", alice), shift(U, "2026-10-21", alice), shift(S2_D10, "2026-10-22", alice),
                 shift(R2, "2026-10-23", alice), shift(R, "2026-11-04", alice)];
    rpcRes.bill_selected_shifts = { data: D10_BATCH, error: null };
    await runBatch(5);
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledTimes(1));
    expect(toastMock.success.mock.calls[0][0]).toBe("1 shift(s) added to 1 weekly invoice(s)");
    expect(toastMock.error).toHaveBeenCalledWith("4 shift(s) were NOT invoiced", {
      description: "See \"Not invoiced\" above the shift list for what to fix.", duration: 12000,
    });
    const panel = await screen.findByRole("alert");
    expect(within(panel).getByText(/Not invoiced — 4 shift\(s\)/)).toBeInTheDocument();
    expect(within(panel).getByText(R_TEXT)).toBeInTheDocument();
    expect(within(panel).getByText(R2_TEXT)).toBeInTheDocument();
    expect(within(panel).getByText("RV Alice on 22 Oct 2026: its subcontractor claim still needs both sign-offs (Subcontractor claims)")).toBeInTheDocument();
    expect(within(panel).getByText("RV Alice on 21 Oct 2026: subcontractor delivery not authorised")).toBeInTheDocument();
    expect(within(panel).getByText("The other 1 shift(s) from this run were added to weekly invoices.")).toBeInTheDocument();
    // plain words only: never the server's code, and never a billing failure
    expect(panel.textContent).not.toMatch(/awaiting.reauthorisation/);
    expect(within(panel).queryByText(/billing failed/)).toBeNull();
    expect(screen.queryByText("Billing failed — not invoiced")).toBeNull();
  });

  it("when it is the only visit: an error naming it in those words, and no success", async () => {
    shiftRows = [shift(R, "2026-11-04", alice)];
    rpcRes.bill_selected_shifts = { data: D10_ONLY_R, error: null };
    await runBatch(1);
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("1 shift(s) were NOT invoiced", { description: R_TEXT, duration: 12000 }));
    expect(toastMock.success).not.toHaveBeenCalled();
    expect(toastMock.info).not.toHaveBeenCalled();
    const panel = await screen.findByRole("alert");
    expect(within(panel).getByText(R_TEXT)).toBeInTheDocument();
    expect(within(panel).queryByText(/were added to weekly invoices/)).toBeNull();
    const row = screen.getAllByRole("row").find((r) => within(r).queryByText("2026-11-04"))!;
    expect(within(row).queryByText("Billing failed — not invoiced")).toBeNull();
  });
});

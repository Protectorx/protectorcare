// Finance → From Shifts lists the completed shifts not yet on an invoice (E2E #12 follow-up).
// The list filtered on compliance_status = 'completed', which only the web completion wizard sets —
// the worker app's clock-out never does — so every app-completed shift the server had not billed was
// hidden and the tab said "Every completed shift is on an invoice" while Billing Ops listed the same
// shifts as "Delivered, not yet billed". The list now follows the server's billing rule, scans past
// already-billed shifts instead of a fixed 200-row window, and never claims "all invoiced" unchecked.
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

type Call = { table: string; ops: Array<[string, unknown[]]> };
const calls: Call[] = [];
let shiftRows: Array<Record<string, unknown>> = [];
let shiftError: { message: string } | null = null;
let linkedShiftIds = new Set<string>();
let legacyShiftIds = new Set<string>();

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
    dbRpc: vi.fn(async () => ({ data: [], error: null })),
  };
});
vi.mock("@/integrations/supabase/client", async () => ({ supabase: (await import("@/integrations/supabase/db")).dbUntyped }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ tenant: { id: "t1", name: "Harbour Care" }, user: { id: "u1" } }) }));
vi.mock("@/hooks/use-tenant-settings", () => ({ useTenantSettings: () => ({ formatCurrency: (n: number) => `$${Number(n).toFixed(2)}` }) }));
vi.mock("@/lib/workflow-trigger", () => ({ triggerWorkflow: vi.fn() }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));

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

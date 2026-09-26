import { describe, it, expect, vi, beforeEach } from "vitest";

// Audit batch 1: money actions must only report success (and trigger side effects such as bill
// booking or payslip emails) when the database change really happened. A write refused by RLS
// returns no error and no rows, so every transition is row-counted.

const state = vi.hoisted(() => ({
  results: [] as Array<{ data: unknown; error: unknown }>,
  calls: [] as string[],
  invoke: vi.fn(async () => ({ data: { ok: true }, error: null })),
}));

vi.mock("@/integrations/supabase/client", () => {
  const builder = (table: string) => {
    const b: Record<string, unknown> = {};
    for (const m of ["select", "update", "insert", "eq", "in", "is", "order", "limit", "single", "maybeSingle"]) {
      b[m] = (..._a: unknown[]) => { state.calls.push(`${table}.${m}`); return b; };
    }
    b.then = (resolve: (v: unknown) => unknown) => resolve(state.results.shift() ?? { data: [], error: null });
    return b;
  };
  return {
    supabase: {
      from: (t: string) => builder(t), rpc: vi.fn(), functions: { invoke: state.invoke },
      auth: { onAuthStateChange: vi.fn(), getUser: vi.fn(async () => ({ data: { user: null } })), getSession: vi.fn(async () => ({ data: { session: null } })) },
    },
  };
});
vi.mock("@/lib/event-bus", () => ({ emitEvent: vi.fn(async () => undefined) }));
vi.mock("@/lib/audit-log", () => ({ logAuditAction: vi.fn() }));
vi.mock("@/lib/workflow-trigger", () => ({ triggerWorkflow: vi.fn() }));

beforeEach(() => {
  state.results = [];
  state.calls = [];
  state.invoke.mockClear();
});

describe("payroll status transitions", () => {
  it("does not book bills when the approve update changed no row", async () => {
    const { emitEvent } = await import("@/lib/event-bus");
    const { approvePayrollRun } = await import("@/lib/payroll-engine");
    state.results.push({ data: [], error: null });   // RLS-refused / not a draft
    await expect(approvePayrollRun("t", "u", "run")).rejects.toThrow(/not approved/i);
    expect(emitEvent).not.toHaveBeenCalled();
  });

  it("does not email payslips when the paid update changed no row", async () => {
    const { processPayrollRun } = await import("@/lib/payroll-engine");
    state.results.push({ data: [], error: null });
    await expect(processPayrollRun("t", "u", "run")).rejects.toThrow(/not marked paid/i);
    expect(state.invoke).not.toHaveBeenCalled();
  });

  it("reports a payslip delivery failure instead of swallowing it", async () => {
    const { processPayrollRun } = await import("@/lib/payroll-engine");
    state.results.push({ data: [{ id: "run" }], error: null });
    state.invoke.mockResolvedValueOnce({ data: null, error: { message: "Admin/manager only" } } as never);
    const res = await processPayrollRun("t", "u", "run");
    expect(res.payslipDeliveryError).toMatch(/Admin\/manager only/);
  });
});

describe("timesheet invoicing", () => {
  it("refuses to invoice without an explicit rate (no invented default)", async () => {
    const { generateInvoicesFromTimesheets } = await import("@/lib/automations/timesheets-finance");
    await expect(generateInvoicesFromTimesheets("t", "u", ["e1"], Number.NaN)).rejects.toThrow(/hourly rate/i);
    await expect(generateInvoicesFromTimesheets("t", "u", ["e1"], 0)).rejects.toThrow(/hourly rate/i);
    expect(state.calls).toHaveLength(0);
  });
});

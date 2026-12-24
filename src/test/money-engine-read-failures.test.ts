import { describe, it, expect, vi, beforeEach } from "vitest";

// Phase 2 of the 2026-10-28 audit (H5): a failed database read in the payroll, SCHADS or allocation
// engine must stop the work, never read as "no rows". supabase-js resolves a failed query as
// { data: null, error } without throwing, so `data ?? []` had turned an outage into dropped sleepover
// allowances, a subcontractor's worker in the PRTCAS pay run, or an excluded worker offered a shift.
//
// The fake client answers per table (a queue each); a table with nothing queued answers "no rows".

type Res = { data: unknown; error: { message: string } | null };

const state = vi.hoisted(() => ({
  byTable: {} as Record<string, Res[]>,
  calls: [] as string[],
}));

vi.mock("@/integrations/supabase/client", () => {
  const builder = (table: string) => {
    let single = false;
    const p: unknown = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") {
          return (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
            Promise.resolve(state.byTable[table]?.shift() ?? { data: single ? null : [], error: null }).then(resolve, reject);
        }
        return (..._args: unknown[]) => {
          state.calls.push(`${table}.${String(prop)}`);
          if (prop === "single" || prop === "maybeSingle") single = true;
          return p;
        };
      },
    });
    return p;
  };
  return {
    supabase: {
      from: (t: string) => builder(t),
      rpc: vi.fn(async () => ({ data: [], error: null })),
      functions: { invoke: vi.fn() },
      auth: { onAuthStateChange: vi.fn(), getUser: vi.fn(async () => ({ data: { user: null } })), getSession: vi.fn(async () => ({ data: { session: null } })) },
    },
  };
});
vi.mock("@/lib/event-bus", () => ({ emitEvent: vi.fn(async () => undefined) }));
vi.mock("@/lib/audit-log", () => ({ logAuditAction: vi.fn() }));
vi.mock("@/lib/workflow-trigger", () => ({ triggerWorkflow: vi.fn() }));

const fail = (message = "upstream timeout"): Res => ({ data: null, error: { message } });
const ok = (data: unknown): Res => ({ data, error: null });
const queue = (table: string, ...results: Res[]) => { (state.byTable[table] ??= []).push(...results); };

beforeEach(() => {
  state.byTable = {};
  state.calls = [];
});

describe("orThrow / writeOrThrow", () => {
  it("returns the data, including a successful empty answer", async () => {
    const { orThrow } = await import("@/lib/db-result");
    expect(orThrow(ok([1, 2]), "rows")).toEqual([1, 2]);
    expect(orThrow(ok(null), "a row")).toBeNull();
  });
  it("throws with what failed and why", async () => {
    const { orThrow, writeOrThrow } = await import("@/lib/db-result");
    expect(() => orThrow(fail("permission denied"), "the leave")).toThrow("Couldn't load the leave: permission denied");
    expect(() => writeOrThrow(fail("permission denied"), "mark it paid")).toThrow("Couldn't mark it paid: permission denied");
  });
});

describe("payroll run", () => {
  const careRow = {
    employee_id: "emp-1", shift_id: "shift-1", check_in: "2026-10-20T11:00:00Z", check_out: "2026-10-20T19:00:00Z",
    worked_hours: 8, client_shifts: { is_sleepover: true, is_broken_shift: false },
    employees: { full_name: "Ann Worker", schads_level: 2, schads_pay_point: 1, schads_employment_type: "full_time_part_time" },
  };

  it("stops when the sleepover active periods can't be read", async () => {
    const { generateSchadsPayrollRun } = await import("@/lib/payroll-engine");
    queue("client_attendance", ok([careRow]));
    queue("sleepover_periods", fail());
    await expect(generateSchadsPayrollRun("t", "u", "2026-10-20", "2026-10-26", { allowLegacyRates: true }))
      .rejects.toThrow(/sleepover active periods/);
    expect(state.calls.some((c) => c.startsWith("payroll_runs.insert"))).toBe(false);
  });

  it("stops when it can't tell which workers their subcontractor pays", async () => {
    const { generateSchadsPayrollRun } = await import("@/lib/payroll-engine");
    queue("client_attendance", ok([{ ...careRow, client_shifts: { is_sleepover: false, is_broken_shift: false } }]));
    queue("employees", fail());
    await expect(generateSchadsPayrollRun("t", "u", "2026-10-20", "2026-10-26", { allowLegacyRates: true }))
      .rejects.toThrow(/paid by their subcontractor/);
    expect(state.calls.some((c) => c.startsWith("payroll_runs.insert"))).toBe(false);
  });

  it("stops when the organisation's timezone can't be read", async () => {
    const { generateSchadsPayrollRun } = await import("@/lib/payroll-engine");
    queue("client_attendance", ok([{ ...careRow, client_shifts: { is_sleepover: false, is_broken_shift: false } }]));
    queue("tenants", fail());
    await expect(generateSchadsPayrollRun("t", "u", "2026-10-20", "2026-10-26", { allowLegacyRates: true }))
      .rejects.toThrow(/timezone/);
  });
});

describe("travel reimbursements", () => {
  it("does not hand back a total it couldn't link to the run (it would be paid twice)", async () => {
    const { addKmToPayroll } = await import("@/lib/km-reimbursement");
    queue("km_reimbursements", ok([{ id: "k1", total_amount: 40 }, { id: "k2", total_amount: 12.5 }]), fail());
    await expect(addKmToPayroll("t", "run-1", "emp-1")).rejects.toThrow(/link the travel reimbursements/);
  });

  it("returns the total once the claims are linked", async () => {
    const { addKmToPayroll } = await import("@/lib/km-reimbursement");
    queue("km_reimbursements", ok([{ id: "k1", total_amount: 40 }, { id: "k2", total_amount: 12.5 }]), ok(null));
    await expect(addKmToPayroll("t", "run-1", "emp-1")).resolves.toBe(52.5);
  });
});

describe("SCHADS award resolution", () => {
  it("does not fall back to the employee record when the confirmed mapping can't be read", async () => {
    const { resolveEmployeeAwardProfile } = await import("@/lib/schads-engine");
    queue("schads_worker_mapping", fail());
    await expect(resolveEmployeeAwardProfile("t", "emp-1")).rejects.toThrow(/confirmed award classification/);
    expect(state.calls.some((c) => c.startsWith("employees."))).toBe(false);
  });

  it("does not report a failed rate lookup as 'no rate'", async () => {
    const { getSchadsRate } = await import("@/lib/schads-engine");
    queue("schads_pay_rates", fail());
    await expect(getSchadsRate("t", 2, 1, { stream: "sacs" })).rejects.toThrow(/SCHADS pay rate/);
  });
});

describe("worker allocation", () => {
  const criteria = { tenantId: "t", clientId: "c", shiftDate: "2026-10-21", startTime: "09:00", endTime: "13:00" };

  it("never ranks workers without the client's exclusion list", async () => {
    const { rankCandidates } = await import("@/lib/worker-allocation-engine");
    queue("employees", ok([{ id: "emp-1", full_name: "Ann Worker", schads_level: 2, provider_id: null }]));
    queue("worker_exclusions", fail());
    await expect(rankCandidates(criteria)).rejects.toThrow(/excluded workers/);
  });

  it("never ranks workers without their screening documents", async () => {
    const { rankCandidates } = await import("@/lib/worker-allocation-engine");
    queue("employees", ok([{ id: "emp-1", full_name: "Ann Worker", schads_level: 2, provider_id: null }]));
    queue("document_compliance", fail());
    await expect(rankCandidates(criteria)).rejects.toThrow(/screening documents/);
  });

  it("does not re-offer a sick call outside the worker's provider when the provider can't be read", async () => {
    const { triggerSickLeaveReplacement } = await import("@/lib/worker-allocation-engine");
    queue("client_shifts", ok({ client_id: "c", shift_date: "2026-10-21", start_time: "09:00", end_time: "13:00", schads_level: 2 }));
    queue("clients", ok({ latitude: null, longitude: null }));
    queue("employees", fail());
    await expect(triggerSickLeaveReplacement("t", "shift-1", "emp-sick")).rejects.toThrow(/sick worker's provider/);
    expect(state.calls.some((c) => c.startsWith("shift_bids.") || c.endsWith(".insert") || c.endsWith(".update"))).toBe(false);
  });
});

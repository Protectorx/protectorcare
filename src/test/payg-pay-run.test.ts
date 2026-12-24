// PAYG1, review rounds 1 and 2: the pay run works the pay frequency out from the period, applies the tables by the
// period's end, reads a working holiday maker's earlier payments (approved, processed and paid runs; a draft is flagged
// unless a counted run overlaps it), records which tables were applied, and notes out-of-date tables for the run.
import { beforeEach, describe, expect, it, vi } from "vitest";

type Call = { prop: string; args: unknown[] };
const st = vi.hoisted(() => ({
  decl: [] as Record<string, unknown>[],
  prior: [] as Record<string, unknown>[],
  hours: 7.6,
  checkIn: "2026-07-07T00:00:00.000Z",
  calls: {} as Record<string, Call[][]>,
}));

vi.mock("@/integrations/supabase/client", () => {
  const respond = (table: string, calls: Call[], single: boolean) => {
    const rate = {
      id: "l21", classification_level: 2, pay_point: 1, description: "SACS L2.1", stream: "sacs", employment_type: "full_time_part_time",
      base_hourly_rate: 36.22, saturday_multiplier: 1.5, sunday_multiplier: 2, public_holiday_multiplier: 2.5, evening_loading: 0.125,
      night_loading: 0.15, overtime_first_2h_multiplier: 1.5, overtime_after_2h_multiplier: 2, sleepover_allowance: 62.87,
      broken_shift_allowance: 21.81, broken_shift_allowance_2br: 28.87, is_active: true,
    };
    const range = calls.find((c) => c.prop === "range")?.args as [number, number] | undefined;
    const page = (rows: unknown[]) => (range && range[0] > 0 ? [] : rows);
    const emp = { full_name: "Ann Worker", schads_level: 2, schads_pay_point: 1, schads_employment_type: "full_time_part_time" };
    switch (table) {
      case "tenants": return { data: { timezone: "Australia/Sydney" }, error: null };
      case "schads_pay_rates": return { data: single ? rate : [rate], error: null };
      case "client_attendance":
        return { data: page([{ employee_id: "emp-1", shift_id: null, check_in: st.checkIn, check_out: new Date(Date.parse(st.checkIn) + st.hours * 3600000).toISOString(),
          worked_hours: st.hours, is_demo_data: false, client_shifts: { is_sleepover: false, is_broken_shift: false }, employees: emp }]), error: null };
      case "employee_tax_declarations": return { data: st.decl, error: null };
      case "payroll_entries": return { data: page(st.prior), error: null };
      case "payroll_runs": return { data: single ? null : [], error: null };
      case "employees":
        if (calls.some((c) => c.prop === "not")) return { data: [], error: null };
        return { data: [{ id: "emp-1", voluntary_super_pct: 0 }], error: null };
      default: return { data: single ? null : page([]), error: null };
    }
  };
  const builder = (table: string) => {
    const calls: Call[] = [];
    (st.calls[table] ??= []).push(calls);
    let single = false;
    const p: unknown = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve(respond(table, calls, single)).then(res, rej);
        return (...args: unknown[]) => { calls.push({ prop: String(prop), args }); if (prop === "single" || prop === "maybeSingle") single = true; return p; };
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

const resident = { employee_id: "emp-1", tfn_status: "provided", residency: "resident", claims_tax_free_threshold: true, has_study_loan: false, declared_at: "2026-01-01T00:00:00Z" };
const whm = { ...resident, residency: "working_holiday", claims_tax_free_threshold: false };
beforeEach(() => { st.decl = [resident]; st.prior = []; st.calls = {}; st.hours = 7.6; st.checkIn = "2026-07-07T00:00:00.000Z"; });
const run = async (from: string, to: string) => {
  const { generateSchadsPayrollRun } = await import("@/lib/payroll-engine");
  return generateSchadsPayrollRun("t", "u", from, to, { allowLegacyRates: true, dryRun: true });
};

describe("the pay run's PAYG", () => {
  it("a weekly period withholds on the weekly schedule (7.6 h x $36.22 = $275.27: x 275.99, scale 2 nil)", async () => {
    const r = await run("2026-07-06", "2026-07-12");
    expect(r.entries[0].grossPay).toBe(275.27);
    expect(r.entries[0].taxAmount).toBe(0);
    expect(r.entries[0].breakdownJson.periodsPerYear).toBe(52);
    expect(r.entries[0].breakdownJson.taxMethod).toBe("ATO_SCHEDULES_2026-27");
  });
  it("applies the tables by the period's end: a June 2026 week is withheld on the 2025-26 calculation", async () => {
    const { calculateWithholding } = await import("@/lib/payg-tax");
    st.hours = 10;
    st.checkIn = "2026-06-23T00:00:00.000Z";
    const r = await run("2026-06-22", "2026-06-28");
    const gross = r.entries[0].grossPay;
    const d = { ...resident } as unknown as Parameters<typeof calculateWithholding>[2];
    expect(r.entries[0].taxAmount).toBe(calculateWithholding(gross, 52, d, new Date("2026-06-28T12:00:00+10:00")).tax);
    expect(r.entries[0].taxAmount).not.toBe(calculateWithholding(gross, 52, d, new Date("2026-07-05T12:00:00+10:00")).tax);
    expect(r.entries[0].breakdownJson.taxMethod).toBe("PAYG_FY2025-26");
  });
  it("refuses a period the schedules do not cover", async () => {
    await expect(run("2026-07-06", "2026-07-15")).rejects.toThrow(/weekly, fortnightly, monthly or quarterly/);
  });
  // earlier runs in the income year, before this period (the fake ignores filters; the filter values are checked)
  const wk = (status: string, gross: number, start = "2026-07-01", end = "2026-07-05") =>
    ({ employee_id: "emp-1", gross_pay: gross, payroll_runs: { status, period_start: start, period_end: end } });
  it("a working holiday maker's earlier payments this year set the rate; a draft run is flagged, not counted", async () => {
    st.decl = [whm];
    // the draft (1-3 July) is not overlapped by a counted run (4-5 July), so it was not replaced
    st.prior = [wk("paid", 30000, "2026-07-04"), wk("processed", 10000, "2026-07-04"), wk("approved", 5001, "2026-07-04"), wk("draft", 90000, "2026-07-01", "2026-07-03")];
    const r = await run("2026-07-06", "2026-07-12");
    // 45,001 earlier (the draft's 90,000 not counted, or it would be the 37% column): 30% of $275 = 82.50 -> $83
    expect(r.entries[0].taxAmount).toBe(83);
    expect(String(r.entries[0].breakdownJson.tax_ytd_note)).toMatch(/still a draft/);
    // the draft note is not a declaration problem, so it is not in the worker's tax warning
    expect(r.entries[0].breakdownJson.tax_warning).toBeUndefined();
    const q = st.calls.payroll_entries.flat();
    expect(q.find((c) => c.prop === "in" && c.args[0] === "payroll_runs.status")?.args[1]).toEqual(["draft", "approved", "processed", "paid"]);
    // the run's period is read, to tell a replaced draft
    expect(String(q.find((c) => c.prop === "select")?.args[0])).toMatch(/payroll_runs!inner\(status, period_start, period_end\)/);
    expect(q.find((c) => c.prop === "gte" && c.args[0] === "payroll_runs.period_end")?.args[1]).toBe("2026-07-01");
    expect(q.find((c) => c.prop === "lt" && c.args[0] === "payroll_runs.period_end")?.args[1]).toBe("2026-07-06");
  });
  it("a draft replaced by a counted run for the same time is not flagged (runs cannot be deleted)", async () => {
    st.decl = [whm];
    st.prior = [wk("paid", 45001, "2026-07-01", "2026-07-05"), wk("draft", 90000, "2026-07-03", "2026-07-04")];
    const r = await run("2026-07-06", "2026-07-12");
    expect(r.entries[0].taxAmount).toBe(83);
    expect(r.entries[0].breakdownJson.tax_ytd_note).toBeUndefined();
  });
  it("a draft for another worker's time does not clear this worker's draft", async () => {
    st.decl = [whm];
    st.prior = [{ ...wk("paid", 45001), employee_id: "emp-2" }, wk("draft", 90000)];
    const r = await run("2026-07-06", "2026-07-12");
    // nothing counted for emp-1: under 45,001, 15% of $275 = 41.25 -> $41
    expect(r.entries[0].taxAmount).toBe(41);
    expect(String(r.entries[0].breakdownJson.tax_ytd_note)).toMatch(/still a draft/);
  });
  it("a period ending from 1 July 2027 notes the out-of-date tables for the run, not as a worker's warning", async () => {
    st.checkIn = "2027-07-06T00:00:00.000Z";
    const r = await run("2027-07-05", "2027-07-11");
    expect(String(r.entries[0].breakdownJson.tax_tables_notice)).toMatch(/2027-28 withholding schedules/);
    expect(r.entries[0].breakdownJson.tax_warning).toBeUndefined();
    st.checkIn = "2027-06-22T00:00:00.000Z";
    const june = await run("2027-06-21", "2027-06-27");
    expect(june.entries[0].breakdownJson.tax_tables_notice).toBeUndefined();
  });
});

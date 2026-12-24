// SEC7A2: attendance held for its clock times (a check-in or check-out that reached the server more than 10 minutes
// from the device's time, not yet decided by a manager) is not paid by the browser pay run: it is listed for review
// instead, which keeps the run from being approved.
import { beforeEach, describe, expect, it, vi } from "vitest";

type Call = { prop: string; args: unknown[] };
const st = vi.hoisted(() => ({
  attendance: [] as Record<string, unknown>[],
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
    switch (table) {
      case "tenants": return { data: { timezone: "Australia/Sydney" }, error: null };
      case "schads_pay_rates": return { data: single ? rate : [rate], error: null };
      case "client_attendance": return { data: page(st.attendance), error: null };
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
        return (...args: unknown[]) => {
          calls.push({ prop: String(prop), args });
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

const emp = { full_name: "Ann Worker", schads_level: 2, schads_pay_point: 1, schads_employment_type: "full_time_part_time" };
const row = (date: string, from: string, to: string, hours: number, over: Record<string, unknown> = {}) => ({
  employee_id: "emp-1", shift_id: "sh-" + date + from, check_in: new Date(`${date}T${from}:00+10:00`).toISOString(),
  check_out: new Date(`${date}T${to}:00+10:00`).toISOString(), worked_hours: hours, is_demo_data: false,
  client_shifts: { is_sleepover: false, is_broken_shift: false }, employees: emp, ...over,
});

beforeEach(() => { st.attendance = []; st.calls = {}; });

describe("the browser pay run and held attendance", () => {
  it("lists a held record for review with its recorded hours, and pays only the rest", async () => {
    const { generateSchadsPayrollRun } = await import("@/lib/payroll-engine");
    st.attendance.push(
      row("2026-07-07", "09:00", "13:00", 4),
      row("2026-07-08", "09:00", "11:00", 0, { clock_times_held: true, recorded_hours: 2 }),
    );
    const r = await generateSchadsPayrollRun("t", "u", "2026-07-06", "2026-07-12", { allowLegacyRates: true, dryRun: true });
    const e = r.entries[0];
    expect(e.payNeedsReview).toEqual([{ date: "2026-07-08", hours: 2, reason: "clock_times_undecided", shift_id: "sh-2026-07-0809:00" }]);
    expect(e.grossPay).toBe(144.88); // 4 h x $36.22: the held record is not paid
    expect(e.shifts).toBe(1);
  });
  it("reads the hold and the recorded hours from the database", async () => {
    const { generateSchadsPayrollRun } = await import("@/lib/payroll-engine");
    st.attendance.push(row("2026-07-07", "09:00", "13:00", 4));
    await generateSchadsPayrollRun("t", "u", "2026-07-06", "2026-07-12", { allowLegacyRates: true, dryRun: true });
    const sel = st.calls.client_attendance.flat().find((c) => c.prop === "select");
    expect(String(sel?.args[0])).toMatch(/recorded_hours, clock_times_held/);
  });
  it("a record that is not held is paid as before", async () => {
    const { generateSchadsPayrollRun } = await import("@/lib/payroll-engine");
    st.attendance.push(row("2026-07-07", "09:00", "13:00", 4, { clock_times_held: false }));
    const r = await generateSchadsPayrollRun("t", "u", "2026-07-06", "2026-07-12", { allowLegacyRates: true, dryRun: true });
    expect(r.entries[0].payNeedsReview).toEqual([]);
    expect(r.entries[0].grossPay).toBe(144.88);
  });
});

describe("held attendance elsewhere in the app", () => {
  it("the phone app says which shift is still open when a second check-in is refused", async () => {
    const { workerMobileError } = await import("@/lib/worker-mobile");
    expect(workerMobileError(new Error("checked_in_elsewhere:SH-1234"))).toBe(
      "You're still checked in to another shift (SH-1234). Clock out of it first, or ask the office to close it.");
  });
  it("billing's refusal for a held shift is in words", async () => {
    const { refusalText } = await import("@/lib/billing-week");
    expect(refusalText({ reason: "clock_times_undecided" })).toMatch(/decide the times on the shift's "Clock time differs" alert/);
  });
  it("the completion wizard reads the hold and writes no aged-care service record for a held visit (too large to render: its source)", async () => {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const src = fs.readFileSync(path.resolve(__dirname, "../components/compliance/ShiftCompletionWizard.tsx"), "utf8");
    expect(src.match(/select\("worked_hours, check_in, check_out, clock_times_held"\)/g)?.length).toBe(2);
    expect(src).toContain("clockTimesHeld = att?.clock_times_held === true;");
    expect(src).toContain("if (clockTimesHeld) { actualWorkedHours = null; }");
    expect(src).toContain('if (shiftSegment === "aged_care" && !clockTimesHeld) await createAgedCareServiceRecord(');
  });
  it("the Attendance tab no longer copies a check-out into the HR attendances table (paid twice once the times move)", async () => {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const src = fs.readFileSync(path.resolve(__dirname, "../components/client-management/AttendanceTab.tsx"), "utf8");
    expect(src).not.toMatch(/insertMutation\(\s*"attendances"/);
  });
});

describe("timesheet approval and held attendance", () => {
  it("words the refusal to approve a week with undecided clock times (too large to render: its source)", async () => {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const src = fs.readFileSync(path.resolve(__dirname, "../pages/TimesheetApprovals.tsx"), "utf8");
    expect(src).toContain('e.message === "clock_times_undecided"');
    expect(src).toMatch(/Decide its times on the shift's \\"Clock time differs\\" alert/);
  });
});

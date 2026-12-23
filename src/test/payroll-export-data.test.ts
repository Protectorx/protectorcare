// @vitest-environment node
/**
 * The export's database reads (P12): only APPROVED timesheets reach the file, each attendance row
 * lands in the approved week of its tenant-local check-in date, demo and subcontractor rows are
 * left out, and a failed read stops the export instead of reading as "no rows".
 */
process.env.TZ = "Australia/Sydney";
import { describe, it, expect } from "vitest";
import { loadPayrollExportData } from "@/lib/payroll-export-data";

type Row = Record<string, unknown>;
type Tables = Record<string, Row[]>;

/** A tiny in-memory stand-in for the PostgREST client: just the filters the loader uses. */
function fakeClient(tables: Tables, opts: { failOn?: string; rpcHolidays?: string[] } = {}) {
  const calls: string[] = [];
  const from = (table: string) => {
    const filters: Array<(r: Row) => boolean> = [];
    let range: [number, number] | null = null;
    let embed: string | null = null;
    const q = {
      select(cols: string) { const m = /client_shifts:shift_id/.test(cols); if (m) embed = "client_shifts"; return q; },
      eq(c: string, v: unknown) { filters.push((r) => r[c] === v); return q; },
      in(c: string, vs: unknown[]) { filters.push((r) => vs.includes(r[c])); return q; },
      gte(c: string, v: string) { filters.push((r) => String(r[c]) >= v); return q; },
      lte(c: string, v: string) { filters.push((r) => String(r[c]) <= v); return q; },
      lt(c: string, v: string) { filters.push((r) => String(r[c]) < v); return q; },
      not(c: string, op: string, v: unknown) { if (op === "is" && v === null) filters.push((r) => r[c] != null); return q; },
      order() { return q; },
      range(a: number, b: number) { range = [a, b]; return q; },
      maybeSingle() { return run(true); },
      then(res: (v: unknown) => void, rej: (e: unknown) => void) { return run(false).then(res, rej); },
    };
    const run = async (single: boolean) => {
      calls.push(table);
      if (opts.failOn === table) return { data: null, error: { message: "permission denied" } };
      let rows = (tables[table] ?? []).filter((r) => filters.every((f) => f(r)));
      if (embed === "client_shifts") {
        rows = rows.map((r) => ({ ...r, client_shifts: (tables.client_shifts ?? []).find((s) => s.id === r.shift_id) ?? null }));
      }
      if (range) rows = rows.slice(range[0], range[1] + 1);
      return { data: single ? rows[0] ?? null : rows, error: null };
    };
    return q;
  };
  return {
    calls,
    from,
    rpc: async () => ({ data: (opts.rpcHolidays ?? []).map((d) => ({ holiday_date: d })), error: null }),
  };
}

const T = "tenant-1";
const base = (): Tables => ({
  tenants: [{ id: T, timezone: "Australia/Sydney" }],
  worker_timesheets: [
    { id: "ts1", tenant_id: T, employee_id: "e1", week_start: "2026-07-06", status: "approved" },
    { id: "ts2", tenant_id: T, employee_id: "e1", week_start: "2026-07-13", status: "submitted" },
    { id: "ts3", tenant_id: T, employee_id: "e2", week_start: "2026-07-06", status: "approved" },
    { id: "ts4", tenant_id: T, employee_id: "e3", week_start: "2026-07-06", status: "approved" },
    { id: "tsX", tenant_id: "other", employee_id: "e9", week_start: "2026-07-06", status: "approved" },
  ],
  employees: [
    { id: "e1", tenant_id: T, full_name: "Alex Citizen", external_id: "EMP-1", email: null, schads_employment_type: "permanent", subcontractor_entity_id: null },
    { id: "e2", tenant_id: T, full_name: "Jo Casual", external_id: null, email: null, schads_employment_type: "casual", subcontractor_entity_id: null },
    { id: "e3", tenant_id: T, full_name: "Sub Contractor", external_id: "S-1", email: null, schads_employment_type: null, subcontractor_entity_id: "sub-1" },
  ],
  schads_worker_mapping: [
    { tenant_id: T, employee_id: "e1", status: "confirmed", employment_type: "casual" }, // confirmed mapping wins
  ],
  client_shifts: [
    { id: "sh-sleep", is_sleepover: true, is_broken_shift: false },
    { id: "sh-day", is_sleepover: false, is_broken_shift: true },
  ],
  client_attendance: [
    // Monday 09:30 AEST = Sunday 23:30 UTC: belongs to the week of 6 July.
    { id: "a1", tenant_id: T, employee_id: "e1", shift_id: "sh-day", check_in: "2026-07-05T23:30:00Z", check_out: "2026-07-06T03:30:00Z", worked_hours: 4, is_demo_data: false },
    // Sunday 12 July 22:00 AEST: last day of the approved week.
    { id: "a2", tenant_id: T, employee_id: "e1", shift_id: "sh-sleep", check_in: "2026-07-12T12:00:00Z", check_out: "2026-07-12T21:00:00Z", worked_hours: 9, is_demo_data: false },
    // Monday 13 July: the week of 13 July is only submitted, so this row is not exported.
    { id: "a3", tenant_id: T, employee_id: "e1", shift_id: null, check_in: "2026-07-12T23:00:00Z", check_out: "2026-07-13T03:00:00Z", worked_hours: 4, is_demo_data: false },
    // Demo attendance is never paid.
    { id: "a4", tenant_id: T, employee_id: "e1", shift_id: null, check_in: "2026-07-07T23:00:00Z", check_out: "2026-07-08T03:00:00Z", worked_hours: 4, is_demo_data: true },
    // Still checked in: no check_out, not payable yet.
    { id: "a5", tenant_id: T, employee_id: "e2", shift_id: null, check_in: "2026-07-07T23:00:00Z", check_out: null, worked_hours: 0, is_demo_data: false },
    { id: "a6", tenant_id: T, employee_id: "e2", shift_id: null, check_in: "2026-07-08T23:00:00Z", check_out: "2026-07-09T05:00:00Z", worked_hours: 6, is_demo_data: false },
    { id: "a7", tenant_id: T, employee_id: "e3", shift_id: null, check_in: "2026-07-08T23:00:00Z", check_out: "2026-07-09T05:00:00Z", worked_hours: 6, is_demo_data: false },
  ],
  sleepover_periods: [
    { shift_id: "sh-sleep", start_ts: "2026-07-12T14:00:00Z", end_ts: "2026-07-12T15:00:00Z" },
    { shift_id: "sh-sleep", start_ts: "2026-07-12T17:00:00Z", end_ts: null },
  ],
  cancellation_pay_items: [
    { tenant_id: T, employee_id: "e2", status: "pending", hours: 2, shift_date: "2026-07-10" },
    { tenant_id: T, employee_id: "e2", status: "paid", hours: 3, shift_date: "2026-07-09" },
  ],
  leave_requests: [
    { tenant_id: T, employee_id: "e1", status: "approved", type: "annual", start_date: "2026-07-09", end_date: "2026-07-10" },
  ],
  km_reimbursements: [
    { tenant_id: T, employee_id: "e1", added_to_payroll: false, distance_km: 12.34 },
    { tenant_id: T, employee_id: "e1", added_to_payroll: false, distance_km: 5 },
    { tenant_id: T, employee_id: "e2", added_to_payroll: true, distance_km: 40 },
  ],
});

describe("loadPayrollExportData", () => {
  it("exports only approved weeks, placing each row by its tenant-local check-in date", async () => {
    const d = await loadPayrollExportData(T, "2026-07-06", "2026-07-19", fakeClient(base()));
    expect(d.workers.map((w) => w.fullName)).toEqual(["Alex Citizen", "Jo Casual"]);
    const alex = d.workers.find((w) => w.employeeId === "e1")!;
    expect(alex.weeks.map((w) => w.weekStart)).toEqual(["2026-07-06"]);
    expect(alex.weeks[0].attendance.map((a) => a.checkIn)).toEqual(["2026-07-05T23:30:00Z", "2026-07-12T12:00:00Z"]);
    expect(alex.weeks[0].attendance[0].isBrokenShift).toBe(true);
    expect(alex.weeks[0].attendance[1].isSleepover).toBe(true);
    expect(alex.payrollId).toBe("EMP-1");
    expect(alex.isCasual).toBe(true); // the confirmed mapping, not the employee record
    const jo = d.workers.find((w) => w.employeeId === "e2")!;
    expect(jo.isCasual).toBe(true);
    expect(jo.weeks[0].attendance.map((a) => a.workedHours)).toEqual([6]);
  });

  it("lists timesheets that are not approved, and subcontractor workers, instead of exporting them", async () => {
    const d = await loadPayrollExportData(T, "2026-07-06", "2026-07-19", fakeClient(base()));
    expect(d.notApproved).toEqual([{ employeeName: "Alex Citizen", weekStart: "2026-07-13", status: "submitted" }]);
    expect(d.excluded).toEqual([{ employeeName: "Sub Contractor", reason: "paid by their subcontractor" }]);
    expect(d.workers.some((w) => w.employeeId === "e3")).toBe(false);
  });

  it("reads only closed sleepover periods for the sleepover shifts in the file", async () => {
    const d = await loadPayrollExportData(T, "2026-07-06", "2026-07-19", fakeClient(base()));
    expect(d.ctx.sleepoverPeriodsByShift.get("sh-sleep")).toEqual([{ start_ts: "2026-07-12T14:00:00Z", end_ts: "2026-07-12T15:00:00Z" }]);
    expect(d.ctx.timeZone).toBe("Australia/Sydney");
  });

  it("passes the organisation's public holidays through", async () => {
    const d = await loadPayrollExportData(T, "2026-07-06", "2026-07-19", fakeClient(base(), { rpcHolidays: ["2026-07-08"] }));
    expect(d.ctx.holidays).toEqual(["2026-07-08"]);
  });

  it("lists the pay the file does not carry: pending cancelled-shift pay, approved leave, unclaimed travel", async () => {
    const d = await loadPayrollExportData(T, "2026-07-06", "2026-07-19", fakeClient(base()));
    expect(d.notInFile.cancellationPay).toEqual([{ employeeName: "Jo Casual", shiftDate: "2026-07-10", hours: 2 }]);
    expect(d.notInFile.leave).toEqual([{ employeeName: "Alex Citizen", type: "annual", startDate: "2026-07-09", endDate: "2026-07-10" }]);
    expect(d.notInFile.travel).toEqual([{ employeeName: "Alex Citizen", km: 17.3 }]);
  });

  for (const table of ["tenants", "worker_timesheets", "employees", "schads_worker_mapping", "client_attendance", "sleepover_periods", "cancellation_pay_items", "leave_requests", "km_reimbursements"]) {
    it(`stops when ${table} cannot be read`, async () => {
      await expect(loadPayrollExportData(T, "2026-07-06", "2026-07-19", fakeClient(base(), { failOn: table })))
        .rejects.toThrow(/Couldn't load/);
    });
  }

  it("refuses a period that ends before it starts", async () => {
    await expect(loadPayrollExportData(T, "2026-07-19", "2026-07-06", fakeClient(base()))).rejects.toThrow(/Choose a period/);
  });

  it("pages past 1,000 attendance rows instead of stopping at the first page", async () => {
    const t = base();
    t.client_attendance = Array.from({ length: 2300 }, (_, i) => ({
      id: `p${i}`, tenant_id: T, employee_id: "e2", shift_id: null,
      check_in: new Date(Date.parse("2026-07-06T00:00:00Z") + i * 60000).toISOString(),
      check_out: new Date(Date.parse("2026-07-06T00:00:00Z") + i * 60000 + 30000).toISOString(),
      worked_hours: 0.01, is_demo_data: false,
    }));
    const d = await loadPayrollExportData(T, "2026-07-06", "2026-07-19", fakeClient(t));
    expect(d.workers.find((w) => w.employeeId === "e2")!.weeks[0].attendance).toHaveLength(2300);
  });
});

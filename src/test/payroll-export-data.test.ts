// @vitest-environment node
/**
 * The export's database reads (P12): only APPROVED timesheets reach the file; an approved week covers
 * exactly the rows the database counted when it was submitted and approved (week_start at local midnight in
 * the organisation's timezone, 20261223204100); a week whose rows no longer match its approved totals is
 * reported; demo and
 * subcontractor workers are left out; a failed read stops the export instead of reading as "no rows".
 */
process.env.TZ = "Australia/Sydney";
import { describe, it, expect } from "vitest";
import { loadPayrollExportData } from "@/lib/payroll-export-data";
import { localMidnightMs } from "@/lib/payroll-export";

type Row = Record<string, unknown>;
type Tables = Record<string, Row[]>;

/** Compare as the database would: timestamps as instants, dates and text as text. */
const cmp = (a: unknown, b: string) => {
  const x = String(a);
  if (x.includes("T") && b.includes("T")) return Date.parse(x) - Date.parse(b);
  return x < b ? -1 : x > b ? 1 : 0;
};

/** A tiny in-memory stand-in for the PostgREST client: just the filters the loader uses. */
function fakeClient(tables: Tables, opts: { failOn?: string; rpcHolidays?: string[] } = {}) {
  const rpcCalls: Array<Record<string, unknown>> = [];
  const from = (table: string) => {
    const filters: Array<(r: Row) => boolean> = [];
    let range: [number, number] | null = null;
    let embed = false;
    let picked: string[] | null = null;
    const q = {
      // Only the columns asked for come back, as from PostgREST (a column the loader forgets to select is missing).
      select(cols: string) {
        embed = /client_shifts:shift_id/.test(cols);
        picked = cols.trim() === "*" ? null : cols.replace(/client_shifts:shift_id\([^)]*\)/, "").split(",").map((c) => c.trim()).filter(Boolean);
        return q;
      },
      eq(c: string, v: unknown) { filters.push((r) => r[c] === v); return q; },
      in(c: string, vs: unknown[]) { filters.push((r) => vs.includes(r[c])); return q; },
      gte(c: string, v: string) { filters.push((r) => cmp(r[c], v) >= 0); return q; },
      lte(c: string, v: string) { filters.push((r) => cmp(r[c], v) <= 0); return q; },
      lt(c: string, v: string) { filters.push((r) => cmp(r[c], v) < 0); return q; },
      not(c: string, op: string, v: unknown) { if (op === "is" && v === null) filters.push((r) => r[c] != null); return q; },
      order() { return q; },
      range(a: number, b: number) { range = [a, b]; return q; },
      maybeSingle() { return run(true); },
      then(res: (v: unknown) => void, rej: (e: unknown) => void) { return run(false).then(res, rej); },
    };
    const run = async (single: boolean) => {
      if (opts.failOn === table) return { data: null, error: { message: "permission denied" } };
      let rows = (tables[table] ?? []).filter((r) => filters.every((f) => f(r)));
      if (embed) rows = rows.map((r) => ({ ...r, client_shifts: (tables.client_shifts ?? []).find((s) => s.id === r.shift_id) ?? null }));
      if (picked) {
        const keep = embed ? [...picked, "client_shifts"] : picked;
        rows = rows.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => keep.includes(k))));
      }
      if (range) rows = rows.slice(range[0], range[1] + 1);
      return { data: single ? rows[0] ?? null : rows, error: null };
    };
    return q;
  };
  return {
    rpcCalls,
    from,
    rpc: async (_fn: string, args: Record<string, unknown>) => {
      rpcCalls.push(args);
      return { data: (opts.rpcHolidays ?? []).map((d) => ({ holiday_date: d })), error: null };
    },
  };
}

const T = "tenant-1";
const att = (id: string, emp: string, checkIn: string, hours: number, over: Row = {}): Row => ({
  id, tenant_id: T, employee_id: emp, shift_id: null, check_in: checkIn,
  check_out: new Date(Date.parse(checkIn) + hours * 3600000).toISOString(), worked_hours: hours, is_demo_data: false, ...over,
});
const emp = (id: string, name: string, over: Row = {}): Row => ({
  id, tenant_id: T, full_name: name, external_id: `X-${id}`, email: null, schads_employment_type: "permanent",
  subcontractor_entity_id: null, is_demo_data: false, ...over,
});
const plus7 = (ymd: string) => new Date(Date.parse(`${ymd}T00:00:00Z`) + 7 * 86400000).toISOString().slice(0, 10);
const localIso = (ymd: string) => new Date(localMidnightMs(ymd, "Australia/Sydney")).toISOString();
/** A timesheet with the span submit_timesheet records: local midnight to local midnight ("local"), none (one
 *  submitted before 20261223204100: its UTC week), or the given instants. */
const sheet = (id: string, e: string, week: string, status: string, total: number, lines: number,
  span: "local" | "utc" | [string, string] = "local"): Row => ({
  id, tenant_id: T, employee_id: e, week_start: week, status, total_hours: total, line_count: lines,
  counted_from: span === "utc" ? null : span === "local" ? localIso(week) : span[0],
  counted_to: span === "utc" ? null : span === "local" ? localIso(plus7(week)) : span[1],
});

// Weeks of Mon 6 Jul and Mon 13 Jul 2026. The database's week of 6 Jul runs from local midnight in Sydney
// (AEST): 2026-07-05T14:00Z to 2026-07-12T14:00Z.
const base = (): Tables => ({
  tenants: [{ id: T, timezone: "Australia/Sydney" }],
  worker_timesheets: [
    sheet("ts1", "e1", "2026-07-06", "approved", 19, 4),
    sheet("ts2", "e1", "2026-07-13", "submitted", 8, 2),
    sheet("ts3", "e2", "2026-07-06", "approved", 6, 2),
    sheet("ts4", "e3", "2026-07-06", "approved", 6, 1),
    sheet("ts5", "e4", "2026-07-06", "approved", 2, 1),
    sheet("tsX", "e9", "2026-07-06", "approved", 1, 1),
  ].map((r, i) => (i === 5 ? { ...r, tenant_id: "other" } : r)),
  employees: [
    emp("e1", "Alex Citizen", { external_id: "EMP-1" }),
    emp("e2", "Jo Casual", { external_id: null, schads_employment_type: "casual" }),
    emp("e3", "Sub Contractor", { subcontractor_entity_id: "sub-1" }),
    emp("e4", "Wendy Worker", { is_demo_data: true }),
    emp("e5", "Pat Unsubmitted"),
  ],
  schads_worker_mapping: [
    { tenant_id: T, employee_id: "e1", status: "confirmed", employment_type: "casual" }, // confirmed mapping wins
  ],
  client_shifts: [
    { id: "sh-sleep", is_sleepover: true, is_broken_shift: false },
    { id: "sh-day", is_sleepover: false, is_broken_shift: true },
  ],
  client_attendance: [
    att("a0", "e1", "2026-07-05T22:00:00Z", 2),                               // Mon 6 Jul 08:00 local: the week of 6 Jul
    att("a1", "e1", "2026-07-06T02:00:00Z", 4, { shift_id: "sh-day" }),       // Mon 6 Jul 12:00
    att("a2", "e1", "2026-07-12T12:00:00Z", 9, { shift_id: "sh-sleep" }),     // Sun 12 Jul 22:00 sleepover
    att("a3", "e1", "2026-07-12T23:00:00Z", 4),                               // Mon 13 Jul 09:00 local: the week of 13 Jul
    att("a4", "e1", "2026-07-07T23:00:00Z", 4, { is_demo_data: true }),       // counted by the database, never paid
    att("a5", "e1", "2026-07-13T02:00:00Z", 4),                               // week of 13 Jul: only submitted
    att("a6", "e2", "2026-07-07T23:00:00Z", 0, { check_out: null }),          // still clocked in: counted, not payable
    att("a7", "e2", "2026-07-08T23:00:00Z", 6),
    att("a8", "e3", "2026-07-08T23:00:00Z", 6),
    att("a9", "e4", "2026-07-08T23:00:00Z", 2),
    att("a10", "e5", "2026-07-09T01:00:00Z", 3),                              // no timesheet at all
    att("a12", "e5", "2026-07-21T01:00:00Z", 5),                              // after the period: not this period's business
  ],
  sleepover_periods: [
    { id: "p1", shift_id: "sh-sleep", start_ts: "2026-07-12T14:00:00Z", end_ts: "2026-07-12T15:00:00Z" },
    { id: "p2", shift_id: "sh-sleep", start_ts: "2026-07-12T17:00:00Z", end_ts: null },
  ],
  cancellation_pay_items: [
    { id: "c1", tenant_id: T, employee_id: "e5", status: "pending", hours: 2, shift_date: "2026-07-10" },
    { id: "c2", tenant_id: T, employee_id: "e2", status: "paid", hours: 3, shift_date: "2026-07-09" },
  ],
  leave_requests: [
    { id: "l1", tenant_id: T, employee_id: "e1", status: "approved", type: "annual", start_date: "2026-07-09", end_date: "2026-07-10" },
  ],
  km_reimbursements: [
    { id: "k1", tenant_id: T, employee_id: "e1", added_to_payroll: false, distance_km: 12.34 },
    { id: "k2", tenant_id: T, employee_id: "e1", added_to_payroll: false, distance_km: 5 },
    { id: "k3", tenant_id: T, employee_id: "e2", added_to_payroll: true, distance_km: 40 },
  ],
});

const load = (t: Tables = base(), opts: Parameters<typeof fakeClient>[1] = {}) =>
  loadPayrollExportData(T, "2026-07-06", "2026-07-19", fakeClient(t, opts));

describe("loadPayrollExportData", () => {
  it("covers exactly the rows the database counted for each approved week", async () => {
    const d = await load();
    expect(d.mismatches).toEqual([]);
    expect(d.workers.map((w) => w.fullName)).toEqual(["Alex Citizen", "Jo Casual"]);
    const alex = d.workers.find((w) => w.employeeId === "e1")!;
    expect(alex.weeks.map((w) => w.weekStart)).toEqual(["2026-07-06"]);
    // a0 is Monday 6 July 08:00 in Sydney (still Sunday in UTC): it is in the week of 6 July. a3 is Monday
    // 13 July 09:00 in Sydney (Sunday 12 July in UTC): it is in the week of 13 July, which is only submitted.
    expect(alex.weeks[0].attendance.map((a) => a.checkIn)).toEqual(["2026-07-05T22:00:00Z", "2026-07-06T02:00:00Z", "2026-07-12T12:00:00Z"]);
    expect(alex.weeks[0].attendance[1].isBrokenShift).toBe(true);
    expect(alex.weeks[0].attendance[2].isSleepover).toBe(true);
    expect(alex.payrollId).toBe("EMP-1");
    expect(alex.isCasual).toBe(true); // the confirmed mapping, not the employee record
    const jo = d.workers.find((w) => w.employeeId === "e2")!;
    expect(jo.isCasual).toBe(true);
    expect(jo.weeks[0].attendance.map((a) => a.workedHours)).toEqual([6]); // the open row is not payable
  });

  it("leaves out, and reports, an approved week whose rows changed after approval; other workers still export", async () => {
    const t = base();
    t.client_attendance.push(att("a11", "e2", "2026-07-10T01:00:00Z", 2)); // added after approval
    const d = await load(t);
    expect(d.mismatches).toEqual([{ employeeName: "Jo Casual", weekStart: "2026-07-06",
      approvedHours: 6, approvedRecords: 2, foundHours: 8, foundRecords: 3 }]);
    expect(d.workers.map((w) => w.fullName)).toEqual(["Alex Citizen"]);
  });

  it("leaves out, and reports, an approved week with a record held for its clock times (SEC7A2)", async () => {
    const t = base();
    // a7 held: the database counts it at 0 h; the week was approved with it at 0 h, so nothing else differs
    const a7 = t.client_attendance.find((r) => r.id === "a7") as Row;
    a7.clock_times_held = true;
    a7.worked_hours = 0;
    (t.worker_timesheets.find((r) => r.employee_id === "e2") as Row).total_hours = 0;
    const d = await load(t);
    expect(d.heldClockTimes).toEqual([{ employeeName: "Jo Casual", weekStart: "2026-07-06", records: 1 }]);
    expect(d.mismatches).toEqual([]);
    expect(d.workers.map((w) => w.fullName)).toEqual(["Alex Citizen"]);
  });

  it("a week with nothing held is not reported as held", async () => {
    expect((await load()).heldClockTimes).toEqual([]);
  });

  it("leaves out a week approved at its rostered hours (an Ops Inbox trim) instead of paying the attendance", async () => {
    const t = base();
    (t.worker_timesheets.find((r) => r.id === "ts1") as Row).total_hours = 17; // approved at the roster, attendance says 19
    const d = await load(t);
    expect(d.mismatches.map((m) => [m.employeeName, m.approvedHours, m.foundHours])).toEqual([["Alex Citizen", 17, 19]]);
    expect(d.workers.map((w) => w.fullName)).toEqual(["Jo Casual"]);
  });

  it("gives the export each sleepover shift's earliest attendance record, from any period", async () => {
    const t = base();
    t.client_attendance.push(att("a13", "e1", "2026-07-01T12:00:00Z", 2, { shift_id: "sh-sleep" })); // before the period
    const d = await load(t);
    expect(d.ctx.sleepoverFirstCheckIn?.get("sh-sleep")).toBe("2026-07-01T12:00:00Z");
    expect((await load()).ctx.sleepoverFirstCheckIn?.get("sh-sleep")).toBe("2026-07-12T12:00:00Z");
  });

  it("reads a timesheet submitted before the change (no recorded span) by the UTC week it was counted in", async () => {
    const t = base();
    // Counted in UTC: 2026-07-06T00:00Z to 2026-07-13T00:00Z holds a1, a2, a3 and a4 (a0 is before it): 4 rows, 21 h.
    t.worker_timesheets = t.worker_timesheets.map((r) => (r.id === "ts1" ? sheet("ts1", "e1", "2026-07-06", "approved", 21, 4, "utc") : r));
    const d = await load(t);
    expect(d.mismatches).toEqual([]);
    const alex = d.workers.find((w) => w.employeeId === "e1")!;
    expect(alex.weeks[0].attendance.map((a) => a.checkIn)).toEqual(["2026-07-06T02:00:00Z", "2026-07-12T12:00:00Z", "2026-07-12T23:00:00Z"]);
  });

  it("at the switchover a Monday-morning shift is in one week only: the new week starts where the UTC week ended", async () => {
    const t = base();
    // The week of 6 Jul was counted by its UTC week (to 13 Jul 00:00 UTC = 10:00 Sydney), so submit_timesheet
    // started the week of 13 Jul there. a3 (Mon 13 Jul 09:00 Sydney) is in the first only; a5 in the second.
    t.worker_timesheets = t.worker_timesheets.map((r) => (r.id === "ts1" ? sheet("ts1", "e1", "2026-07-06", "approved", 21, 4, "utc")
      : r.id === "ts2" ? sheet("ts2", "e1", "2026-07-13", "approved", 4, 1, ["2026-07-13T00:00:00.000Z", localIso("2026-07-20")]) : r));
    const d = await load(t);
    expect(d.mismatches).toEqual([]);
    const alex = d.workers.find((w) => w.employeeId === "e1")!;
    const all = alex.weeks.flatMap((w) => w.attendance.map((a) => a.checkIn));
    expect(all.filter((c) => c === "2026-07-12T23:00:00Z")).toHaveLength(1);
    expect(alex.weeks.map((w) => w.attendance.length)).toEqual([3, 1]);
  });

  it("uses each sleepover's earliest payable record: a 0-hour, open or demo record before it does not count", async () => {
    const t = base();
    t.client_attendance.push(att("a14", "e1", "2026-07-01T12:00:00Z", 0, { shift_id: "sh-sleep" }),
      att("a15", "e1", "2026-07-01T12:01:00Z", 3, { shift_id: "sh-sleep", check_out: null }),
      att("a16", "e1", "2026-07-01T12:02:00Z", 3, { shift_id: "sh-sleep", is_demo_data: true }));
    const d = await load(t);
    expect(d.ctx.sleepoverFirstCheckIn?.get("sh-sleep")).toBe("2026-07-12T12:00:00Z");
  });

  it("has no split weeks when timesheet weeks start on a Monday: they are the local Monday-to-Sunday weeks", async () => {
    const d = await load();
    expect(d.splitWeeks).toEqual([]);
  });

  it("reports a local Monday-to-Sunday week that a timesheet starting on another day splits", async () => {
    const t = base();
    t.worker_timesheets = t.worker_timesheets.map((r) => (r.id === "ts3" ? sheet("ts3", "e2", "2026-07-08", "approved", 6, 2) : r)); // a Wednesday
    t.client_attendance.push(att("a13", "e2", "2026-07-06T00:00:00Z", 3));            // Mon 6 Jul 10:00 local
    const d = await load(t);
    expect(d.mismatches).toEqual([]);
    expect(d.splitWeeks).toEqual([{ employeeName: "Jo Casual", weekOf: "2026-07-06", hoursElsewhere: 3 }]);
    expect(d.noTimesheet).toContainEqual({ employeeName: "Jo Casual", records: 1, hours: 3 });
  });

  it("reports a week whose hours changed even when the record count did not", async () => {
    const t = base();
    (t.client_attendance.find((r) => r.id === "a7") as Row).worked_hours = 6.5;
    const d = await load(t);
    expect(d.mismatches.map((m) => [m.employeeName, m.foundHours])).toEqual([["Jo Casual", 6.5]]);
  });

  it("lists timesheets that are not approved, attendance on no timesheet, and workers left out", async () => {
    const d = await load();
    expect(d.notApproved).toEqual([{ employeeName: "Alex Citizen", weekStart: "2026-07-13", status: "submitted" }]);
    expect(d.noTimesheet).toEqual([{ employeeName: "Pat Unsubmitted", records: 1, hours: 3 }]);
    expect(d.excluded).toEqual([
      { employeeName: "Sub Contractor", reason: "paid by their subcontractor" },
      { employeeName: "Wendy Worker", reason: "demo worker" },
    ]);
    expect(d.workers.some((w) => ["e3", "e4", "e9"].includes(w.employeeId))).toBe(false);
  });

  it("reads only closed sleepover periods for the sleepover shifts in the file", async () => {
    const d = await load();
    expect(d.ctx.sleepoverPeriodsByShift.get("sh-sleep")).toEqual([{ start_ts: "2026-07-12T14:00:00Z", end_ts: "2026-07-12T15:00:00Z" }]);
    expect(d.ctx.timeZone).toBe("Australia/Sydney");
  });

  it("asks for the organisation's public holidays across the whole window, plus a night", async () => {
    const c = fakeClient(base(), { rpcHolidays: ["2026-07-08"] });
    const d = await loadPayrollExportData(T, "2026-07-06", "2026-07-19", c);
    expect(d.ctx.holidays).toEqual(["2026-07-08"]);
    expect(c.rpcCalls).toEqual([{ _jurisdiction: "NSW", _from: "2026-07-06", _to: "2026-07-27" }]);
  });

  it("lists the pay the file does not carry, for anyone in the organisation", async () => {
    const d = await load();
    expect(d.notInFile.cancellationPay).toEqual([{ employeeName: "Pat Unsubmitted", shiftDate: "2026-07-10", hours: 2 }]);
    expect(d.notInFile.leave).toEqual([{ employeeName: "Alex Citizen", type: "annual", startDate: "2026-07-09", endDate: "2026-07-10" }]);
    expect(d.notInFile.travel).toEqual([{ employeeName: "Alex Citizen", km: 17.3 }]);
  });

  for (const table of ["tenants", "worker_timesheets", "employees", "schads_worker_mapping", "client_attendance", "sleepover_periods", "cancellation_pay_items", "leave_requests", "km_reimbursements"]) {
    it(`stops when ${table} cannot be read`, async () => {
      await expect(load(base(), { failOn: table })).rejects.toThrow(/Couldn't load/);
    });
  }

  it("refuses a period that ends before it starts", async () => {
    await expect(loadPayrollExportData(T, "2026-07-19", "2026-07-06", fakeClient(base()))).rejects.toThrow(/Choose a period/);
  });

  it("pages past 1,000 rows for attendance and sleepover periods", async () => {
    const t = base();
    const many = Array.from({ length: 2300 }, (_, i) => att(`p${i}`, "e2", new Date(Date.parse("2026-07-06T00:00:00Z") + i * 60000).toISOString(), 0.01));
    t.client_attendance = t.client_attendance.filter((r) => r.employee_id !== "e2").concat(many);
    (t.worker_timesheets.find((r) => r.id === "ts3") as Row).line_count = 2300;
    (t.worker_timesheets.find((r) => r.id === "ts3") as Row).total_hours = 23;
    t.sleepover_periods = Array.from({ length: 1500 }, (_, i) => ({ id: `sp${String(i).padStart(4, "0")}`, shift_id: "sh-sleep",
      start_ts: new Date(Date.parse("2026-07-12T13:00:00Z") + i * 1000).toISOString(),
      end_ts: new Date(Date.parse("2026-07-12T13:00:00Z") + i * 1000 + 500).toISOString() }));
    const d = await load(t);
    expect(d.workers.find((w) => w.employeeId === "e2")!.weeks[0].attendance).toHaveLength(2300);
    expect(d.mismatches).toEqual([]);
    expect(d.ctx.sleepoverPeriodsByShift.get("sh-sleep")).toHaveLength(1500);
  });
});

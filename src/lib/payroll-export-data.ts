// Reads what a payroll export needs: the APPROVED weekly timesheets in a period and the attendance
// they cover, plus everything the SCHADS split depends on (tenant timezone, public holidays, sleepover
// active periods, casual or permanent). Every read goes through orThrow and is paged: a failed or
// truncated read stops the export, it is never treated as "no rows" (a pay file with a worker or a
// sleepover missing would underpay without anyone noticing).
//
// Which attendance an approved timesheet covers: exactly the rows the database counted. Since 20261223204100
// submit_timesheet records the span it counted (worker_timesheets.counted_from / counted_to: local midnight to
// local midnight in the organisation's timezone, chained to the worker's neighbouring weeks), and every approval
// path locks that span. A timesheet submitted before then has no span: it was counted from week_start 00:00 UTC
// to the next week_start 00:00 UTC. The export uses the same bounds, and then checks each approved week against the hours and record count that
// were approved (worker_timesheets.total_hours / line_count). A week that differs (an edit after
// approval, or an Ops Inbox "trim" that approved the rostered hours) is LEFT OUT of the file and
// returned in `mismatches`, so the UI can say exactly which week
// must be paid by hand or corrected; the other workers' weeks still export.
//
// Read only. Nothing is marked as exported, so the same weeks can be exported twice if two periods
// overlap: the audit log records each export (format, period, totals) to check against.

import { dbUntyped } from "@/integrations/supabase/db";
import { orThrow } from "@/lib/db-result";
import { fetchHolidayDates, jurisdictionFromTimezone } from "@/lib/holidays";
import { isoWeekKey, localMidnightMs, makeLocalParts, type CategoriseContext, type ExportWorker } from "@/lib/payroll-export";

export interface WeekMismatch {
  employeeName: string;
  weekStart: string;
  approvedHours: number;
  approvedRecords: number;
  foundHours: number;
  foundRecords: number;
}

export interface PayrollExportData {
  workers: ExportWorker[];
  ctx: CategoriseContext;
  /** Approved weeks whose attendance no longer matches what was approved: left out of the file. */
  mismatches: WeekMismatch[];
  /** Monday-to-Sunday weeks (local) of workers in the file that also have hours outside it, so the
   *  38-hour weekly overtime test in the file sees only part of the week. */
  splitWeeks: Array<{ employeeName: string; weekOf: string; hoursElsewhere: number }>;
  /** Timesheets in the period that are not approved (left out of the file). */
  notApproved: Array<{ employeeName: string; weekStart: string; status: string }>;
  /** Closed attendance in the period that no timesheet covers (not in the file). */
  noTimesheet: Array<{ employeeName: string; records: number; hours: number }>;
  /** Approved weeks with attendance held for its clock times, a manager not having decided them yet: left out of the file. */
  heldClockTimes: Array<{ employeeName: string; weekStart: string; records: number }>;
  /** Workers with an approved timesheet who are not paid through this payroll. */
  excluded: Array<{ employeeName: string; reason: string }>;
  /** Pay ProtectorCare tracks that the file does not carry, for anyone in the organisation. */
  notInFile: {
    cancellationPay: Array<{ employeeName: string; shiftDate: string; hours: number }>;
    leave: Array<{ employeeName: string; type: string; startDate: string; endDate: string }>;
    travel: Array<{ employeeName: string; km: number }>;
  };
}

const PAGE = 1000;
const ID_CHUNK = 100;
const DAY_MS = 86400000;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Client = any;

/** Every page of a query: the API caps a response at 1,000 rows without saying it truncated. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function allRows(build: (from: number, to: number) => any, what: string): Promise<any[]> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const out: any[] = [];
  for (let start = 0; ; start += PAGE) {
    const data = orThrow(await build(start, start + PAGE - 1), what) ?? [];
    out.push(...data);
    if (data.length < PAGE) break;
  }
  return out;
}

function chunks<T>(xs: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
}

const addDays = (ymd: string, n: number) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
const r2 = (n: number) => Math.round(n * 100) / 100;
/** The Monday of a YYYY-MM-DD date's week. */
const mondayOf = (ymd: string) => addDays(ymd, -((new Date(`${ymd}T00:00:00Z`).getUTCDay() + 6) % 7));

export async function loadPayrollExportData(
  tenantId: string,
  periodStart: string,
  periodEnd: string,
  client: Client = dbUntyped,
): Promise<PayrollExportData> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(periodStart) || !/^\d{4}-\d{2}-\d{2}$/.test(periodEnd) || periodEnd < periodStart) {
    throw new Error("Choose a period: a start date and an end date on or after it.");
  }

  const tenant = orThrow(await client.from("tenants").select("timezone").eq("id", tenantId).maybeSingle(),
    "the organisation's timezone");
  const timeZone: string = (tenant as { timezone?: string } | null)?.timezone || "Australia/Sydney";
  const weekStartMs = (ymd: string) => localMidnightMs(ymd, timeZone);
  /** The span a timesheet counted (as _timesheet_counted_range): its recorded bounds, or its UTC week. */
  const spanMs = (v: unknown, ymd: string) => (v ? Date.parse(String(v)) : Date.parse(`${ymd}T00:00:00Z`));

  // Timesheets are weekly: a week belongs to the period when it STARTS inside it.
  const sheets = await allRows((from, to) => client.from("worker_timesheets")
    .select("id, employee_id, week_start, status, total_hours, line_count, counted_from, counted_to")
    .eq("tenant_id", tenantId)
    .gte("week_start", periodStart)
    .lte("week_start", periodEnd)
    .order("week_start").order("id").range(from, to), "the timesheets for the period");

  // The attendance window: every week in the period, and at least the period's own days.
  const lastWeekStart = sheets.map((s) => String(s.week_start)).sort().pop() ?? periodStart;
  const windowEnd = addDays(lastWeekStart > periodEnd ? lastWeekStart : periodEnd, 7);
  // One day either side, to see a local Monday-to-Sunday week that a timesheet boundary splits.
  const att = await allRows((from, to) => client.from("client_attendance")
    .select("id, employee_id, shift_id, check_in, check_out, worked_hours, clock_times_held, is_demo_data, client_shifts:shift_id(is_sleepover, is_broken_shift)")
    .eq("tenant_id", tenantId)
    .gte("check_in", `${addDays(periodStart, -1)}T00:00:00Z`)
    .lt("check_in", `${addDays(windowEnd, 1)}T00:00:00Z`)
    .order("check_in").order("id").range(from, to), "the attendance for the period");

  // Names and payroll details for everyone the export mentions.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const employees = new Map<string, any>();
  const loadEmployees = async (ids: string[]) => {
    const missing = ids.filter((id) => !employees.has(id));
    for (const part of chunks([...new Set(missing)], ID_CHUNK)) {
      const rows = await allRows((from, to) => client.from("employees")
        .select("id, full_name, external_id, email, schads_employment_type, subcontractor_entity_id, is_demo_data")
        .eq("tenant_id", tenantId).in("id", part).order("id").range(from, to), "the workers");
      for (const e of rows) employees.set(String(e.id), e);
    }
  };
  await loadEmployees([...sheets.map((s) => String(s.employee_id)), ...att.map((a) => String(a.employee_id))]);
  const nameOf = (id: string) => employees.get(id)?.full_name || "Unknown worker";

  const notApproved = sheets.filter((s) => s.status !== "approved")
    .map((s) => ({ employeeName: nameOf(String(s.employee_id)), weekStart: String(s.week_start), status: String(s.status) }));
  const excluded: PayrollExportData["excluded"] = [];
  const exclude = (name: string, reason: string) => {
    if (!excluded.some((x) => x.employeeName === name && x.reason === reason)) excluded.push({ employeeName: name, reason });
  };

  // Which rows each timesheet covers, by the database's bounds.
  const sheetsByEmp = new Map<string, Array<{ id: string; weekStart: string; status: string; totalHours: number; lineCount: number; fromMs: number; toMs: number }>>();
  for (const s of sheets) {
    const id = String(s.employee_id);
    const list = sheetsByEmp.get(id) ?? [];
    list.push({ id: String(s.id), weekStart: String(s.week_start), status: String(s.status),
      totalHours: Number(s.total_hours ?? 0), lineCount: Number(s.line_count ?? 0),
      fromMs: spanMs(s.counted_from, String(s.week_start)), toMs: spanMs(s.counted_to, addDays(String(s.week_start), 7)) });
    sheetsByEmp.set(id, list);
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const sheetFor = (a: any) => {
    const t = Date.parse(String(a.check_in));
    if (!Number.isFinite(t)) return null;
    return (sheetsByEmp.get(String(a.employee_id)) ?? [])
      .find((s) => t >= s.fromMs && t < s.toMs) ?? null;
  };

  // Attendance on the period's own days that no timesheet covers (any status): not in the file.
  const periodFromMs = weekStartMs(periodStart);
  const periodToMs = weekStartMs(addDays(periodEnd, 1));
  const uncovered = new Map<string, { records: number; hours: number }>();
  for (const a of att) {
    if (a.check_out == null || a.is_demo_data === true) continue;
    const t = Date.parse(String(a.check_in));
    if (!(t >= periodFromMs && t < periodToMs)) continue;
    if (sheetFor(a)) continue;
    const id = String(a.employee_id);
    const cur = uncovered.get(id) ?? { records: 0, hours: 0 };
    cur.records += 1;
    cur.hours = r2(cur.hours + Number(a.worked_hours ?? 0));
    uncovered.set(id, cur);
  }
  const noTimesheet = [...uncovered.entries()]
    .filter(([id]) => !employees.get(id)?.is_demo_data && !employees.get(id)?.subcontractor_entity_id)
    .map(([id, v]) => ({ employeeName: nameOf(id), ...v }))
    .sort((a, b) => a.employeeName.localeCompare(b.employeeName));

  // Approved weeks, checked against what was approved, then the payable rows.
  const mismatches: WeekMismatch[] = [];
  const heldClockTimes: PayrollExportData["heldClockTimes"] = [];
  const splitWeeks: PayrollExportData["splitWeeks"] = [];
  const local = makeLocalParts(timeZone);
  const workers: ExportWorker[] = [];
  const sleepoverShiftIds = new Set<string>();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const mapping = new Map<string, any>();
  const payIds: string[] = [];
  for (const [id, list] of sheetsByEmp) {
    if (!list.some((s) => s.status === "approved")) continue;
    const e = employees.get(id);
    if (!e) { exclude("Unknown worker", "an approved timesheet has no worker record in this organisation"); continue; }
    if (e.is_demo_data) { exclude(e.full_name, "demo worker"); continue; }
    // A subcontractor's workers are paid by their subcontractor, never through this payroll.
    if (e.subcontractor_entity_id) { exclude(e.full_name, "paid by their subcontractor"); continue; }
    payIds.push(id);
  }
  for (const part of chunks(payIds, ID_CHUNK)) {
    const maps = await allRows((from, to) => client.from("schads_worker_mapping")
      .select("employee_id, employment_type")
      .eq("tenant_id", tenantId).eq("status", "confirmed").in("employee_id", part)
      .order("employee_id").range(from, to), "the confirmed worker classifications");
    for (const m of maps) mapping.set(String(m.employee_id), m);
  }

  for (const id of payIds) {
    const e = employees.get(id);
    const approved = (sheetsByEmp.get(id) ?? []).filter((s) => s.status === "approved")
      .sort((a, b) => a.weekStart.localeCompare(b.weekStart));
    const weeks = approved.map((s) => ({ timesheetId: s.id, weekStart: s.weekStart, attendance: [] as ExportWorker["weeks"][number]["attendance"] }));
    const found = approved.map(() => ({ records: 0, hours: 0, held: 0 }));
    for (const a of att) {
      if (String(a.employee_id) !== id) continue;
      const s = sheetFor(a);
      const wi = s ? approved.findIndex((x) => x.id === s.id) : -1;
      if (wi < 0) continue;
      // What the database counted for the week: every row, open or demo included.
      found[wi].records += 1;
      found[wi].hours += Number(a.worked_hours ?? 0);
      if (a.clock_times_held === true) found[wi].held += 1;
      if (a.check_out == null || a.is_demo_data === true) continue; // not payable
      const isSleepover = !!a.client_shifts?.is_sleepover;
      if (isSleepover && a.shift_id) sleepoverShiftIds.add(String(a.shift_id));
      weeks[wi].attendance.push({
        shiftId: a.shift_id ? String(a.shift_id) : null,
        checkIn: String(a.check_in),
        checkOut: String(a.check_out),
        workedHours: Number(a.worked_hours ?? 0),
        isSleepover,
        isBrokenShift: !!a.client_shifts?.is_broken_shift,
      });
    }
    const keep = approved.map((s, wi) => {
      // SEC7A2: a week with a record held for its clock times is not paid until a manager decides them.
      if (found[wi].held > 0) {
        heldClockTimes.push({ employeeName: e.full_name, weekStart: s.weekStart, records: found[wi].held });
        return false;
      }
      if (found[wi].records !== s.lineCount || Math.abs(found[wi].hours - s.totalHours) > 0.005) {
        mismatches.push({ employeeName: e.full_name, weekStart: s.weekStart, approvedHours: r2(s.totalHours),
          approvedRecords: s.lineCount, foundHours: r2(found[wi].hours), foundRecords: found[wi].records });
        return false;
      }
      return true;
    });
    const exported = weeks.filter((_, wi) => keep[wi]);
    if (!exported.length) continue;

    // Local Monday-to-Sunday weeks this worker has in the file, and hours in the same weeks outside it.
    const inFile = new Set(exported.flatMap((w) => w.attendance.map((x) => x.checkIn)));
    const fileWeeks = new Set<string>();
    for (const x of exported.flatMap((w) => w.attendance)) {
      const lp = local(x.checkIn);
      if (lp) fileWeeks.add(isoWeekKey(lp.date));
    }
    const elsewhere = new Map<string, { weekOf: string; hours: number }>();
    for (const a of att) {
      if (String(a.employee_id) !== id || a.check_out == null || a.is_demo_data === true) continue;
      if (inFile.has(String(a.check_in))) continue;
      const lp = local(String(a.check_in));
      if (!lp) continue;
      const k = isoWeekKey(lp.date);
      if (!fileWeeks.has(k)) continue;
      const cur = elsewhere.get(k) ?? { weekOf: mondayOf(lp.date), hours: 0 };
      cur.hours = r2(cur.hours + Number(a.worked_hours ?? 0));
      elsewhere.set(k, cur);
    }
    for (const v of elsewhere.values()) {
      if (v.hours > 0) splitWeeks.push({ employeeName: e.full_name, weekOf: v.weekOf, hoursElsewhere: v.hours });
    }
    const employmentType = mapping.get(id)?.employment_type
      ?? (String(e?.schads_employment_type || "").toLowerCase() === "casual" ? "casual" : "full_time_part_time");
    workers.push({
      employeeId: id,
      fullName: e?.full_name || "Unknown worker",
      payrollId: e?.external_id ? String(e.external_id) : null,
      email: e?.email ?? null,
      isCasual: employmentType === "casual",
      weeks: exported,
    });
  }
  workers.sort((a, b) => a.fullName.localeCompare(b.fullName));

  // The earliest PAYABLE attendance record of each sleepover shift (checked out, with worked hours, not demo
  // data: as the pay run reads them), across all time (no period filter): only it pays.
  const sleepoverFirstCheckIn = new Map<string, string>();
  for (const part of chunks([...sleepoverShiftIds], ID_CHUNK)) {
    const rows = await allRows((from, to) => client.from("client_attendance")
      .select("id, shift_id, check_in, check_out, worked_hours, is_demo_data").eq("tenant_id", tenantId).in("shift_id", part)
      .order("check_in").order("id").range(from, to), "the sleepover shifts' attendance");
    for (const r of rows) {
      if (r.check_out == null || !(Number(r.worked_hours) > 0) || r.is_demo_data === true) continue;
      const sid = String(r.shift_id);
      const cur = sleepoverFirstCheckIn.get(sid);
      if (!cur || Date.parse(String(r.check_in)) < Date.parse(cur)) sleepoverFirstCheckIn.set(sid, String(r.check_in));
    }
  }

  const sleepoverPeriodsByShift = new Map<string, Array<{ start_ts: string; end_ts: string | null }>>();
  for (const part of chunks([...sleepoverShiftIds], ID_CHUNK)) {
    const rows = await allRows((from, to) => client.from("sleepover_periods")
      .select("id, shift_id, start_ts, end_ts").in("shift_id", part).not("end_ts", "is", null)
      .order("id").range(from, to), "the sleepover active periods");
    for (const r of rows) {
      const list = sleepoverPeriodsByShift.get(String(r.shift_id)) ?? [];
      list.push({ start_ts: String(r.start_ts), end_ts: r.end_ts == null ? null : String(r.end_ts) });
      sleepoverPeriodsByShift.set(String(r.shift_id), list);
    }
  }

  // A sleepover on the window's last night runs one day past it.
  const holidays = await fetchHolidayDates(jurisdictionFromTimezone(timeZone), periodStart, addDays(windowEnd, 1), client);

  // What the file does not carry, for anyone in the organisation.
  const notInFile: PayrollExportData["notInFile"] = { cancellationPay: [], leave: [], travel: [] };
  const lastDay = addDays(windowEnd, -1);
  const cp = await allRows((from, to) => client.from("cancellation_pay_items")
    .select("id, employee_id, hours, shift_date")
    .eq("tenant_id", tenantId).eq("status", "pending").lte("shift_date", lastDay)
    .order("shift_date").order("id").range(from, to), "the pending cancelled-shift pay");
  const lv = await allRows((from, to) => client.from("leave_requests")
    .select("id, employee_id, type, start_date, end_date")
    .eq("tenant_id", tenantId).eq("status", "approved").lte("start_date", lastDay).gte("end_date", periodStart)
    .order("start_date").order("id").range(from, to), "the approved leave");
  const km = await allRows((from, to) => client.from("km_reimbursements")
    .select("id, employee_id, distance_km")
    .eq("tenant_id", tenantId).eq("added_to_payroll", false)
    .order("id").range(from, to), "the pending travel claims");
  await loadEmployees([...cp, ...lv, ...km].map((r) => String(r.employee_id)));
  for (const r of cp) notInFile.cancellationPay.push({ employeeName: nameOf(String(r.employee_id)), shiftDate: String(r.shift_date), hours: Number(r.hours ?? 0) });
  for (const r of lv) notInFile.leave.push({ employeeName: nameOf(String(r.employee_id)), type: String(r.type ?? "leave"), startDate: String(r.start_date), endDate: String(r.end_date) });
  const kmByEmp = new Map<string, number>();
  for (const r of km) kmByEmp.set(String(r.employee_id), (kmByEmp.get(String(r.employee_id)) ?? 0) + Number(r.distance_km ?? 0));
  for (const [id, total] of kmByEmp) if (total > 0) notInFile.travel.push({ employeeName: nameOf(id), km: Math.round(total * 10) / 10 });

  splitWeeks.sort((a, b) => a.employeeName.localeCompare(b.employeeName) || a.weekOf.localeCompare(b.weekOf));
  return { workers, ctx: { timeZone, holidays, sleepoverPeriodsByShift, sleepoverFirstCheckIn }, mismatches, splitWeeks, notApproved, noTimesheet, heldClockTimes, excluded, notInFile };
}

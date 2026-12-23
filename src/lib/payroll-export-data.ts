// Reads what a payroll export needs: the APPROVED weekly timesheets in a period and the attendance
// they cover, plus everything the SCHADS split depends on (tenant timezone, public holidays, sleepover
// active periods, casual or permanent). Every read goes through orThrow: a failed read stops the
// export, it is never treated as "no rows" (a pay file with a worker or a sleepover missing would
// underpay without anyone noticing).
//
// Read only. Nothing is marked as exported: an export can be repeated, and the payroll system's own
// "replace" import option is how a corrected file is loaded.

import { dbUntyped } from "@/integrations/supabase/db";
import { orThrow } from "@/lib/db-result";
import { fetchHolidayDates, jurisdictionFromTimezone } from "@/lib/holidays";
import { makeLocalParts, weekIndexFor, type CategoriseContext, type ExportWorker } from "@/lib/payroll-export";

export interface PayrollExportData {
  workers: ExportWorker[];
  ctx: CategoriseContext;
  /** Timesheets in the period that are not approved (left out of the file). */
  notApproved: Array<{ employeeName: string; weekStart: string; status: string }>;
  /** Workers with an approved timesheet who are not paid through this payroll. */
  excluded: Array<{ employeeName: string; reason: string }>;
  /** Pay ProtectorCare tracks that the file does not carry: enter it in the payroll system. */
  notInFile: {
    cancellationPay: Array<{ employeeName: string; shiftDate: string; hours: number }>;
    leave: Array<{ employeeName: string; type: string; startDate: string; endDate: string }>;
    travel: Array<{ employeeName: string; km: number }>;
  };
  /** True when the browser's timezone is not the organisation's: sleepover bands use the browser's clock. */
  browserTimeZoneDiffers: boolean;
}

const PAGE = 1000;
const ID_CHUNK = 100;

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

const addDays = (ymd: string, n: number) =>
  new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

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

  // Timesheets are weekly: a week belongs to the period when it STARTS inside it.
  const sheets = await allRows((from, to) => client.from("worker_timesheets")
    .select("id, employee_id, week_start, status")
    .eq("tenant_id", tenantId)
    .gte("week_start", periodStart)
    .lte("week_start", periodEnd)
    .order("week_start").order("id").range(from, to), "the timesheets for the period");

  const empIds = [...new Set(sheets.map((s) => String(s.employee_id)))];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const employees = new Map<string, any>();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const mapping = new Map<string, any>();
  for (const ids of chunks(empIds, ID_CHUNK)) {
    const rows = orThrow(await client.from("employees")
      .select("id, full_name, external_id, email, schads_employment_type, subcontractor_entity_id")
      .eq("tenant_id", tenantId).in("id", ids), "the workers on the timesheets") ?? [];
    for (const e of rows) employees.set(String(e.id), e);
    const maps = orThrow(await client.from("schads_worker_mapping")
      .select("employee_id, employment_type")
      .eq("tenant_id", tenantId).eq("status", "confirmed").in("employee_id", ids),
      "the confirmed worker classifications") ?? [];
    for (const m of maps) mapping.set(String(m.employee_id), m);
  }
  const nameOf = (id: string) => employees.get(id)?.full_name || "Unknown worker";

  const notApproved = sheets.filter((s) => s.status !== "approved")
    .map((s) => ({ employeeName: nameOf(String(s.employee_id)), weekStart: String(s.week_start), status: String(s.status) }));
  const excluded: PayrollExportData["excluded"] = [];

  // Approved weeks per worker, in date order.
  const weeksByEmp = new Map<string, Array<{ timesheetId: string; weekStart: string }>>();
  for (const s of sheets) {
    if (s.status !== "approved") continue;
    const id = String(s.employee_id);
    const e = employees.get(id);
    if (!e) {
      excluded.push({ employeeName: "Unknown worker", reason: `timesheet for the week of ${s.week_start} has no worker record in this organisation` });
      continue;
    }
    // A subcontractor's workers are paid by their subcontractor, never through this payroll.
    if (e.subcontractor_entity_id) {
      if (!excluded.some((x) => x.employeeName === e.full_name && x.reason.startsWith("paid by"))) {
        excluded.push({ employeeName: e.full_name, reason: "paid by their subcontractor" });
      }
      continue;
    }
    const list = weeksByEmp.get(id) ?? [];
    list.push({ timesheetId: String(s.id), weekStart: String(s.week_start) });
    weeksByEmp.set(id, list);
  }

  const payIds = [...weeksByEmp.keys()];
  const local = makeLocalParts(timeZone);
  const workers: ExportWorker[] = [];
  const sleepoverShiftIds = new Set<string>();
  if (payIds.length) {
    const allWeekStarts = [...weeksByEmp.values()].flat().map((w) => w.weekStart).sort();
    // A generous UTC window; each row is then placed by its tenant-local check-in date.
    const fromTs = `${addDays(allWeekStarts[0], -1)}T00:00:00Z`;
    const toTs = `${addDays(allWeekStarts[allWeekStarts.length - 1], 8)}T00:00:00Z`;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const att: any[] = [];
    for (const ids of chunks(payIds, ID_CHUNK)) {
      att.push(...await allRows((from, to) => client.from("client_attendance")
        .select("id, employee_id, shift_id, check_in, check_out, worked_hours, is_demo_data, client_shifts:shift_id(is_sleepover, is_broken_shift)")
        .eq("tenant_id", tenantId)
        .in("employee_id", ids)
        .gte("check_in", fromTs)
        .lt("check_in", toTs)
        .not("check_out", "is", null)
        .order("check_in").order("id").range(from, to), "the attendance for the approved timesheets"));
    }

    for (const id of payIds) {
      const e = employees.get(id);
      const weeks = (weeksByEmp.get(id) ?? []).sort((a, b) => a.weekStart.localeCompare(b.weekStart));
      const starts = weeks.map((w) => w.weekStart);
      const byWeek = weeks.map((w) => ({ ...w, attendance: [] as ExportWorker["weeks"][number]["attendance"] }));
      for (const a of att) {
        if (String(a.employee_id) !== id) continue;
        if (a.is_demo_data === true) continue; // never pay demo/seeded attendance
        const lp = local(String(a.check_in));
        if (!lp) continue;
        const wi = weekIndexFor(lp.date, starts);
        if (wi < 0) continue; // not in an approved week of this worker
        const isSleepover = !!a.client_shifts?.is_sleepover;
        if (isSleepover && a.shift_id) sleepoverShiftIds.add(String(a.shift_id));
        byWeek[wi].attendance.push({
          shiftId: a.shift_id ? String(a.shift_id) : null,
          checkIn: String(a.check_in),
          checkOut: String(a.check_out),
          workedHours: Number(a.worked_hours ?? 0),
          isSleepover,
          isBrokenShift: !!a.client_shifts?.is_broken_shift,
        });
      }
      const employmentType = mapping.get(id)?.employment_type
        ?? (String(e?.schads_employment_type || "").toLowerCase() === "casual" ? "casual" : "full_time_part_time");
      workers.push({
        employeeId: id,
        fullName: e?.full_name || "Unknown worker",
        payrollId: e?.external_id ? String(e.external_id) : null,
        email: e?.email ?? null,
        isCasual: employmentType === "casual",
        weeks: byWeek,
      });
    }
  }
  workers.sort((a, b) => a.fullName.localeCompare(b.fullName));

  const sleepoverPeriodsByShift = new Map<string, Array<{ start_ts: string; end_ts: string | null }>>();
  for (const ids of chunks([...sleepoverShiftIds], ID_CHUNK)) {
    const rows = orThrow(await client.from("sleepover_periods")
      .select("shift_id, start_ts, end_ts").in("shift_id", ids).not("end_ts", "is", null),
      "the sleepover active periods") ?? [];
    for (const r of rows) {
      const list = sleepoverPeriodsByShift.get(String(r.shift_id)) ?? [];
      list.push({ start_ts: String(r.start_ts), end_ts: r.end_ts == null ? null : String(r.end_ts) });
      sleepoverPeriodsByShift.set(String(r.shift_id), list);
    }
  }

  // The last week can run 6 days past the period end, and a sleepover's last night one more.
  const lastWeekStart = [...weeksByEmp.values()].flat().map((w) => w.weekStart).sort().pop() ?? periodEnd;
  const holidays = await fetchHolidayDates(jurisdictionFromTimezone(timeZone), periodStart,
    addDays(lastWeekStart > periodEnd ? lastWeekStart : periodEnd, 8), client);

  // What the file does not carry, for the workers in it.
  const notInFile: PayrollExportData["notInFile"] = { cancellationPay: [], leave: [], travel: [] };
  const lastDay = addDays(lastWeekStart > periodEnd ? lastWeekStart : periodEnd, 6);
  for (const ids of chunks(payIds, ID_CHUNK)) {
    const cp = orThrow(await client.from("cancellation_pay_items")
      .select("employee_id, hours, shift_date")
      .eq("tenant_id", tenantId).eq("status", "pending").in("employee_id", ids).lte("shift_date", lastDay),
      "the pending cancelled-shift pay") ?? [];
    for (const r of cp) notInFile.cancellationPay.push({ employeeName: nameOf(String(r.employee_id)), shiftDate: String(r.shift_date), hours: Number(r.hours ?? 0) });
    const lv = orThrow(await client.from("leave_requests")
      .select("employee_id, type, start_date, end_date")
      .eq("tenant_id", tenantId).eq("status", "approved").in("employee_id", ids)
      .lte("start_date", lastDay).gte("end_date", periodStart),
      "the approved leave") ?? [];
    for (const r of lv) notInFile.leave.push({ employeeName: nameOf(String(r.employee_id)), type: String(r.type ?? "leave"), startDate: String(r.start_date), endDate: String(r.end_date) });
    const km = orThrow(await client.from("km_reimbursements")
      .select("employee_id, distance_km")
      .eq("tenant_id", tenantId).eq("added_to_payroll", false).in("employee_id", ids),
      "the pending travel claims") ?? [];
    const kmByEmp = new Map<string, number>();
    for (const r of km) kmByEmp.set(String(r.employee_id), (kmByEmp.get(String(r.employee_id)) ?? 0) + Number(r.distance_km ?? 0));
    for (const [id, total] of kmByEmp) if (total > 0) notInFile.travel.push({ employeeName: nameOf(id), km: Math.round(total * 10) / 10 });
  }

  let browserTz = "";
  try { browserTz = Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { /* unknown */ }

  return {
    workers,
    ctx: { timeZone, holidays, sleepoverPeriodsByShift },
    notApproved,
    excluded,
    notInFile,
    browserTimeZoneDiffers: sleepoverShiftIds.size > 0 && !!browserTz && browserTz !== timeZone,
  };
}

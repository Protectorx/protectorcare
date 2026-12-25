import { supabase } from "@/integrations/supabase/client";
import { dbUntyped, dbRpc } from "@/integrations/supabase/db";
import { logAuditAction } from "@/lib/audit-log";
import { triggerWorkflow } from "@/lib/workflow-trigger";
import { emitEvent } from "@/lib/event-bus";
import {
  getSchadsRate, getDayType, calculateSchadsPay, getTenantRateReadiness, payrollBlockedMessage,
  calculateSleepoverPayByDate, computeSleepoverActiveBandsByDate,
  computeBrokenShiftTier, brokenShiftAllowanceFor,
  type SchadsPayResult, type SchadsRate, type SleepoverActiveBands,
} from "@/lib/schads-engine";
import { fetchHolidayDates, jurisdictionFromTimezone } from "@/lib/holidays";
import { calculateWithholding, type TaxDeclaration } from "@/lib/payg-tax";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";
import { addKmToPayroll } from "@/lib/km-reimbursement";
import { orThrow, writeOrThrow } from "@/lib/db-result";
import { localMidnightMs } from "@/lib/payroll-export";

// Australian Superannuation Guarantee rate.
// FY2025-26 onwards: 12.0% (legislated final step of the SG schedule).
// Tenants can override per-run via PayrollConfig.superRate; long-term this
// should move to a tenant-scoped table with effective_from dates so future
// SG changes don't require a code release.
const DEFAULT_SUPER_RATE = 0.12;

interface PayrollConfig {
  periodsPerYear?: number; // 26 fortnightly, 52 weekly, 12 monthly
  superRate?: number;
  // Escape hatch: allow a pay run while the tenant is still on provisional (legacy/invented) SCHADS
  // rates. Off by default — the guard blocks these runs so real pay is never priced on invented rates.
  allowLegacyRates?: boolean;
  // Dry run: compute every worker's pay but persist NOTHING — for the pre-run diff/sign-off preview.
  dryRun?: boolean;
}

interface EmployeePayBreakdown {
  employeeId: string;
  employeeName: string;
  totalHours: number;
  normalHours: number;
  overtimeHours: number;
  shifts: number;
  grossPay: number;
  taxAmount: number;
  superAmount: number;
  netPay: number;
  leaveHours: number;
  breakdownJson: Record<string, unknown>;
  /** Worked hours with no resolvable SCHADS rate — unpaid until fixed; block approval. */
  payNeedsReview: Array<{ date: string; hours: number; reason: string; shift_id: string | null }>;
}

/**
 * Generate a comprehensive payroll run from attendance + SCHADS rates.
 * This REPLACES the simple flat-rate calculation with proper SCHADS award logic.
 */
export async function generateSchadsPayrollRun(
  tenantId: string,
  userId: string,
  periodStart: string,
  periodEnd: string,
  config: PayrollConfig = {}
): Promise<{
  runId: string; runNumber: string; entries: EmployeePayBreakdown[];
  adjustments?: { applied: number; reclaimed: number; negativeEntries: number } | null;
  adjustmentsError?: string | null;
}> {
  // PAYG withholding needs the pay frequency, from the period itself: a week, a fortnight, a calendar month or a
  // quarter (anything else is refused; the ATO schedules cover no other).
  const periodsPerYear = config.periodsPerYear ?? periodsPerYearOf(periodStart, periodEnd);
  // The pay date the withholding schedules apply by: the period's end (as the pay run treats it; see super below).
  const payDate = new Date(`${periodEnd}T12:00:00+10:00`);
  const superRate = config.superRate ?? DEFAULT_SUPER_RATE;

  // GUARD: never price a real pay run on the provisional (invented) legacy rates. A tenant must be
  // cut over to the real SCHADS award set (its legacy rows retired, award rows active) before payroll
  // runs. config.allowLegacyRates is a code-level override only — no screen sets it, so the message
  // tells the person what they can do in the app instead (E2E #13).
  if (!config.allowLegacyRates) {
    const readiness = await getTenantRateReadiness(tenantId);
    if (!readiness.cutOver) throw new Error(payrollBlockedMessage(readiness));
  }

  // 1. Fetch attendance records. Care work (NDIS + aged care) records worked
  //    hours in `client_attendance` (geofenced shift check-in/out), while the
  //    HR clock-in path uses `attendances`. Payroll must aggregate BOTH, or a
  //    completed care shift's hours never reach the pay run. Both tables carry
  //    employee_id/check_in/check_out/worked_hours, so we normalise to one shape.
  const empSelect = "employees(full_name, department, schads_level, schads_pay_point, schads_employment_type)";
  // Paged fetch: hosted Supabase caps every response at 1,000 rows and
  // supabase-js returns the truncated page WITHOUT an error. Payroll must
  // never silently drop attendance — page until a short page proves the end.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const fetchAllRows = async (build: (from: number, to: number) => any): Promise<any[]> => {
    const PAGE = 1000;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const out: any[] = [];
    for (let start = 0; ; start += PAGE) {
      const { data, error } = await build(start, start + PAGE - 1);
      if (error) throw new Error(error.message);
      out.push(...(data ?? []));
      if (!data || data.length < PAGE) break;
    }
    return out;
  };
  // NOTE: the scalar `shift_id` must be selected EXPLICITLY — the aliased
  // embed `client_shifts:shift_id(...)` consumes the FK into the embedded
  // object and does NOT return the scalar. Without it, every sleepover-bands
  // lookup keyed by att.shift_id missed and active hours silently never paid.
  // The period is the organisation's own days: from local midnight on periodStart to local midnight after
  // periodEnd. Bare date strings were read by the database as UTC midnight, so for an Australian tenant a
  // shift before 10:00/11:00 on the first day fell into the previous period and the last day's evening
  // shifts were left out. A failed read would price every shift in the browser's timezone and drop state
  // holidays, so it stops the run.
  const tenantRow = orThrow(await supabase.from("tenants").select("timezone").eq("id", tenantId).maybeSingle(),
    "the organisation's timezone");
  const periodTz = (tenantRow as { timezone?: string } | null)?.timezone || "Australia/Sydney";
  const dayAfterPeriod = new Date(Date.parse(periodEnd) + 86400000).toISOString().slice(0, 10);
  // Never pay attendance an earlier run already covered. Runs record the instants they covered (covered_from /
  // covered_to, since 20261223204100); a run made before that covered up to period_end 23:59:59 UTC, which in
  // Australia is the next Monday 10:00/11:00, so the first run after the change starts there, not at midnight.
  const earlierRuns = orThrow(await dbUntyped.from("payroll_runs")
    .select("period_end, covered_to")
    .eq("tenant_id", tenantId)
    .lt("period_end", periodStart)
    .gte("period_end", new Date(Date.parse(periodStart) - 7 * 86400000).toISOString().slice(0, 10)),
    "the earlier pay runs");
  const coveredUntilMs = Math.max(0, ...((earlierRuns ?? []) as Array<{ period_end: string; covered_to: string | null }>)
    .map((r) => (r.covered_to ? Date.parse(r.covered_to) : Date.parse(`${r.period_end}T23:59:59Z`) + 1000)));
  const periodFromMs = Math.max(localMidnightMs(periodStart, periodTz), coveredUntilMs);
  const periodFromIso = new Date(periodFromMs).toISOString();
  const periodToIso = new Date(localMidnightMs(dayAfterPeriod, periodTz)).toISOString();
  const [hrRowsRaw, careRowsRaw] = await Promise.all([
    fetchAllRows((from, to) => supabase
      .from("attendances")
      .select(`*, ${empSelect}`)
      .eq("tenant_id", tenantId)
      .gte("check_in", periodFromIso)
      .lt("check_in", periodToIso)
      .not("check_out", "is", null)
      .order("check_in").range(from, to)),
    fetchAllRows((from, to) => supabase
      .from("client_attendance")
      .select(`employee_id, shift_id, check_in, check_out, worked_hours, recorded_hours, clock_times_held, is_demo_data, client_shifts:shift_id(is_sleepover, is_broken_shift), ${empSelect}`)
      .eq("tenant_id", tenantId)
      .gte("check_in", periodFromIso)
      .lt("check_in", periodToIso)
      .not("check_out", "is", null)
      .not("is_demo_data", "is", true) // never pay demo/seeded attendance
      .order("check_in").range(from, to)),
  ]);
  const attRes = { data: hrRowsRaw, error: null };
  const careRes = { data: careRowsRaw, error: null };
  // Tag each record with its shift's sleepover / broken-shift flags (client_attendance → client_shifts).
  // HR `attendances` rows have no linked shift, so those allowances never apply to them.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const tagShift = (rows: any[] | null, hasShift: boolean) =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (rows ?? []).map((r: any) => ({ ...r, _sleepover: hasShift && !!r.client_shifts?.is_sleepover, _broken: hasShift && !!r.client_shifts?.is_broken_shift }));
  // De-duplicate across the two sources before summing. The worker portal used to mirror every
  // care check-out into `attendances` as well as `client_attendance`, so the same hours appeared in
  // both result sets and were paid TWICE. That mirror is gone (WorkerPortal check-out), but this
  // guard stays: payroll is money leaving the business, and any future writer that lands the same
  // shift in both tables must not silently double it. A duplicate is the same employee with the
  // same check-in instant.
  //
  // The care row wins, because only it carries the sleepover / broken-shift flags that drive SCHADS
  // allowances — dropping it in favour of the flag-less HR row would quietly underpay.
  const careRows = tagShift(careRes.data, true);
  const hrRows = tagShift(attRes.data, false);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const key = (r: any) => {
    const t = Date.parse(r.check_in);
    return `${r.employee_id}|${Number.isFinite(t) ? t : String(r.check_in)}`;
  };
  const careKeys = new Set(careRows.map(key));
  const hrDeduped = hrRows.filter((r) => !careKeys.has(key(r)));
  if (hrDeduped.length !== hrRows.length) {
    console.warn(
      `payroll: ignored ${hrRows.length - hrDeduped.length} attendance row(s) duplicating a care shift`,
    );
  }
  const attendances = [...hrDeduped, ...careRows];
  // No attendance is NOT yet a dead end: a period can still owe paid leave or
  // cancellation pay (the common cancel-only week: the one rostered shift was
  // the one cancelled). The "nothing payable at all" check happens after those
  // folds have had their chance to add employees.

  // Sleepover shifts pay the allowance + the DEVICE-LOGGED active periods —
  // never the attendance span at night rates (a 22:00–06:00 sleepover is not
  // 8h of night work; an undisturbed night is the allowance alone). Prefetch
  // the closed periods for every sleepover shift in this run.
  const sleepoverShiftIds = [
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ...new Set(attendances.filter((a: any) => a._sleepover && a.shift_id).map((a: any) => String(a.shift_id))),
  ];
  // Per calendar DATE, not per shift: the piece of a sleepover after midnight
  // belongs to the NEXT day's rate type (a Sunday-anchored sleepover's 02:00
  // Monday activity is weekday-night, not Sunday) — the same banding the
  // claims side uses, so what we pay and what we claim can never diverge.
  const sleepoverBandsByShift = new Map<string, Map<string, SleepoverActiveBands>>();
  // Only a sleepover shift's EARLIEST PAYABLE attendance record pays it (checked out, with worked hours, not demo
  // data: the rows a run pays), looked up across all time: a night split over two records that fall in different
  // pay periods is not paid in both runs. Paged and in chunks of shift ids, so no record is silently cut off.
  const sleepoverFirstCheckIn = new Map<string, number>();
  for (let i = 0; i < sleepoverShiftIds.length; i += 200) {
    const part = sleepoverShiftIds.slice(i, i + 200);
    let firstRows: Array<{ shift_id: string; check_in: string; check_out: string | null; worked_hours: number | null; is_demo_data: boolean | null }>;
    try {
      firstRows = await fetchAllRows((from, to) => dbUntyped
        .from("client_attendance")
        .select("id, shift_id, check_in, check_out, worked_hours, is_demo_data")
        .eq("tenant_id", tenantId)
        .in("shift_id", part)
        .order("check_in").order("id").range(from, to));
    } catch (e) {
      throw new Error(`Couldn't read the sleepover shifts' attendance: ${e instanceof Error ? e.message : String(e)}`);
    }
    for (const r of firstRows) {
      if (r.check_out == null || !(Number(r.worked_hours) > 0) || r.is_demo_data === true) continue;
      const t = Date.parse(r.check_in);
      const cur = sleepoverFirstCheckIn.get(String(r.shift_id));
      if (Number.isFinite(t) && (cur === undefined || t < cur)) sleepoverFirstCheckIn.set(String(r.shift_id), t);
    }
  }
  if (sleepoverShiftIds.length > 0) {
    // A failed read must not pay an active sleepover night as the allowance alone.
    const spRows = orThrow(await dbUntyped
      .from("sleepover_periods")
      .select("shift_id, start_ts, end_ts")
      .in("shift_id", sleepoverShiftIds)
      .not("end_ts", "is", null), "the sleepover active periods");
    const byShift = new Map<string, Array<{ start_ts: string; end_ts: string | null }>>();
    for (const r of (spRows ?? []) as Array<{ shift_id: string; start_ts: string; end_ts: string | null }>) {
      const arr = byShift.get(r.shift_id) ?? [];
      arr.push(r);
      byShift.set(r.shift_id, arr);
    }
    for (const [sid, rows] of byShift) sleepoverBandsByShift.set(sid, computeSleepoverActiveBandsByDate(rows));
  }

  // Public holidays for the period → SCHADS public-holiday penalty (getDayType). Jurisdiction is
  // derived from the tenant timezone; unknown falls back to nationally-observed holidays only.
  // The range extends one day past the period: the last night's sleepover activity crosses
  // midnight into a date whose holiday status still prices this run.
  const holidays = await fetchHolidayDates(
    jurisdictionFromTimezone((tenantRow as { timezone?: string } | null)?.timezone),
    periodStart, dayAfterPeriod,
  );

  // check_in/check_out are timestamptz rendered by PostgREST in UTC. Splitting
  // the raw string priced an AEST Monday 09:00 shift as SUNDAY 23:00 — Sunday
  // penalties and night loadings on an ordinary weekday shift. Every wall-clock
  // derivation below (day type, loading bands, broken-shift day, ISO week) must
  // go through the tenant's timezone first.
  const payrollTz = (tenantRow as { timezone?: string } | null)?.timezone
    || Intl.DateTimeFormat().resolvedOptions().timeZone || "Australia/Sydney";
  const tzFormatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: payrollTz, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hour12: false,
  });
  const localParts = (iso: string): { date: string; time: string } => {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return { date: iso.split("T")[0] ?? iso, time: "09:00" };
    const parts = tzFormatter.formatToParts(d);
    const g = (t: string) => parts.find((p) => p.type === t)?.value ?? "00";
    const hour = g("hour") === "24" ? "00" : g("hour");
    return { date: `${g("year")}-${g("month")}-${g("day")}`, time: `${hour}:${g("minute")}` };
  };

  // Post-cutover, each worker's award classification comes from their CONFIRMED mapping — stream is the
  // dimension the resolver needs once multiple award streams are active for a level/pay-point. Falls back
  // to the employee record when no confirmed mapping exists (pre-cutover / legacy resolution).
  const { data: mapRows, error: mapErr } = await dbUntyped.from("schads_worker_mapping")
    .select("employee_id, stream, classification_level, pay_point, employment_type")
    .eq("tenant_id", tenantId).eq("status", "confirmed");
  // A failed read must not silently price everyone off the employee record instead.
  if (mapErr) throw new Error(`Couldn't load the confirmed worker classifications: ${mapErr.message}`);
  const mappingByEmp = new Map<string, { stream: string; classification_level: number; pay_point: number; employment_type: string }>();
  for (const m of (mapRows ?? []) as any[]) mappingByEmp.set(m.employee_id, m);

  // 2. Group by employee
  const byEmployee = new Map<string, {
    employeeId: string;
    name: string;
    schadsLevel: number;
    schadsPayPoint: number;
    stream: string | null;
    employmentType: string;
    isCasual: boolean;
    records: typeof attendances;
  }>();

  for (const att of attendances) {
    const emp = (att as any).employees;
    const key = att.employee_id;
    if (!byEmployee.has(key)) {
      const map = mappingByEmp.get(key);
      const employmentType = map?.employment_type ?? (String(emp?.schads_employment_type || "").toLowerCase() === "casual" ? "casual" : "full_time_part_time");
      byEmployee.set(key, {
        employeeId: key,
        name: emp?.full_name || "Unknown",
        schadsLevel: map?.classification_level ?? emp?.schads_level ?? 0,
        schadsPayPoint: map?.pay_point ?? emp?.schads_pay_point ?? 1,
        stream: map?.stream ?? null,
        employmentType,
        isCasual: employmentType === "casual",
        records: [],
      });
    }
    byEmployee.get(key)!.records.push(att);
  }

  // ── Paid leave (SCHADS) ──────────────────────────────────────────────────────
  // Approved leave overlapping the period. Annual leave carries the 17.5% loading (SCHADS cl. 31.3);
  // personal / carer's / compassionate / long-service leave pays at base. Casuals accrue no paid leave
  // (they carry the 25% casual loading instead). DRY-RUN CONFIRM: leave is valued at 8h per calendar day
  // within the period, and annual-leave loading is the flat 17.5% — the shiftworker "greater-of shift
  // penalties" variant (cl. 31.3) is not auto-computed, so verify for regular rotating-roster shiftworkers.
  const ANNUAL_LEAVE_LOADING = 0.175;
  const leaveRows = await fetchAllRows((from, to) => supabase
    .from("leave_requests")
    .select("employee_id, type, start_date, end_date")
    .eq("tenant_id", tenantId)
    .eq("status", "approved")
    .lte("start_date", periodEnd)
    .gte("end_date", periodStart)
    .order("start_date").range(from, to));
  const leaveByEmp = new Map<string, { annualHours: number; otherPaidHours: number }>();
  for (const lv of (leaveRows ?? []) as { employee_id: string; type: string | null; start_date: string; end_date: string }[]) {
    const s = new Date(Math.max(new Date(lv.start_date).getTime(), new Date(periodStart).getTime()));
    const e = new Date(Math.min(new Date(lv.end_date).getTime(), new Date(periodEnd + "T23:59:59").getTime()));
    const days = Math.max(1, Math.floor((e.getTime() - s.getTime()) / 86400000) + 1);
    const hrs = days * 8;
    const t = String(lv.type || "").toLowerCase();
    if (t.includes("unpaid")) continue;
    const cur = leaveByEmp.get(lv.employee_id) ?? { annualHours: 0, otherPaidHours: 0 };
    if (t.includes("annual")) cur.annualHours += hrs; else cur.otherPaidHours += hrs;
    leaveByEmp.set(lv.employee_id, cur);
  }
  // Cancellation pay items (phase G1): short-notice cancellations whose freed
  // window was never filled. The SCHADS interpretation was snapshotted at
  // cancellation time; the obligation survives to the payslip here. Items a
  // fill shift superseded are already status='superseded' and never pay.
  // NO lower date bound: an item from a week that never had a payroll run
  // (or that landed after its period's run was finalised) is still owed —
  // every run sweeps up ALL pending items to date, and folding flips them to
  // 'paid' so a later run can never pay them twice.
  //
  // RECLAIM first: items are marked 'paid' at DRAFT generation, and there is
  // no delete-run flow — an abandoned draft (wrong dates, regenerated) would
  // strand its items 'paid' against a run that never pays anyone. Any item
  // held by a run still in 'draft' is fair game for this run; items held by
  // APPROVED runs are genuinely paid and stay untouched.
  const draftRuns = orThrow(await dbUntyped
    .from("payroll_runs")
    .select("id")
    .eq("tenant_id", tenantId)
    .eq("status", "draft"), "the draft payroll runs");
  const draftRunIds = (draftRuns ?? []).map((r: { id: string }) => r.id);
  if (draftRunIds.length) {
    writeOrThrow(await dbUntyped
      .from("cancellation_pay_items")
      .update({ status: "pending", payroll_run_id: null, updated_at: new Date().toISOString() })
      .eq("tenant_id", tenantId)
      .eq("status", "paid")
      .in("payroll_run_id", draftRunIds), "release the cancellation pay held by abandoned draft runs");
  }
  const cancelRows = await fetchAllRows((from, to) => dbUntyped
    .from("cancellation_pay_items")
    .select("id, employee_id, hours, amount_estimate, shift_date")
    .eq("tenant_id", tenantId)
    .eq("status", "pending")
    .lte("shift_date", periodEnd)
    .order("shift_date").range(from, to));
  const cancelByEmp = new Map<string, { hours: number; amount: number; ids: string[] }>();
  for (const cp of (cancelRows ?? []) as { id: string; employee_id: string; hours: number; amount_estimate: number | null }[]) {
    if (!(Number(cp.amount_estimate) > 0)) continue; // no snapshot = nothing payable mechanically; leave for review
    const cur = cancelByEmp.get(cp.employee_id) ?? { hours: 0, amount: 0, ids: [] };
    cur.hours += Number(cp.hours);
    cur.amount += Number(cp.amount_estimate);
    cur.ids.push(cp.id);
    cancelByEmp.set(cp.employee_id, cur);
  }

  // Include employees who are ONLY on leave this period (no attendance) so their leave still pays.
  const leaveOnlyIds = [...leaveByEmp.keys()].filter((id) => !byEmployee.has(id));
  if (leaveOnlyIds.length) {
    const leaveEmps = orThrow(await supabase
      .from("employees")
      .select("id, full_name, schads_level, schads_pay_point, schads_employment_type")
      .in("id", leaveOnlyIds), "the workers on paid leave");
    for (const emp of (leaveEmps ?? []) as any[]) {
      const map = mappingByEmp.get(emp.id);
      const employmentType = map?.employment_type ?? (String(emp?.schads_employment_type || "").toLowerCase() === "casual" ? "casual" : "full_time_part_time");
      if (employmentType === "casual") continue; // casuals get no paid leave
      byEmployee.set(emp.id, {
        employeeId: emp.id, name: emp.full_name || "Unknown",
        schadsLevel: map?.classification_level ?? emp.schads_level ?? 0,
        schadsPayPoint: map?.pay_point ?? emp.schads_pay_point ?? 1,
        stream: map?.stream ?? null, employmentType, isCasual: false, records: [],
      });
    }
  }

  // Include employees whose ONLY payable event this period is a cancelled
  // shift (the common case: the week's one shift was the one cancelled).
  // Unlike leave, cancelled-shift pay applies to casuals too — SCHADS client
  // cancellation obligations don't care about employment type.
  const cancelOnlyIds = [...cancelByEmp.keys()].filter((id) => !byEmployee.has(id));
  if (cancelOnlyIds.length) {
    const cancelEmps = orThrow(await supabase
      .from("employees")
      .select("id, full_name, schads_level, schads_pay_point, schads_employment_type")
      .in("id", cancelOnlyIds), "the workers owed cancellation pay");
    for (const emp of (cancelEmps ?? []) as any[]) {
      const map = mappingByEmp.get(emp.id);
      const employmentType = map?.employment_type ?? (String(emp?.schads_employment_type || "").toLowerCase() === "casual" ? "casual" : "full_time_part_time");
      byEmployee.set(emp.id, {
        employeeId: emp.id, name: emp.full_name || "Unknown",
        schadsLevel: map?.classification_level ?? emp.schads_level ?? 0,
        schadsPayPoint: map?.pay_point ?? emp.schads_pay_point ?? 1,
        stream: map?.stream ?? null, employmentType, isCasual: employmentType === "casual", records: [],
      });
    }
  }

  // BR-1 space: a PRTCAS subcontractor's workers are PRTCAS-held employee rows (employees.subcontractor_entity_id)
  // but are paid by their subcontractor — never through PRTCAS payroll (payroll_entries refuses them too).
  if (byEmployee.size) {
    const spaceRows = orThrow(await dbUntyped.from("employees").select("id")
      .in("id", [...byEmployee.keys()]).not("subcontractor_entity_id", "is", null),
      "which workers are paid by their subcontractor");
    for (const r of (spaceRows ?? []) as { id: string }[]) byEmployee.delete(r.id);
  }

  // Only NOW is an empty period a genuine no-op: no attendance, no paid
  // leave, and no cancellation obligations.
  if (byEmployee.size === 0) {
    throw new Error("Nothing payable this period — no attendance, no paid leave, and no pending cancellation pay");
  }

  // 3. Calculate per employee
  const entries: EmployeePayBreakdown[] = [];

  // Voluntary salary-sacrifice super the worker chose (0 = none). One read for the whole run.
  const sacrificePct = new Map<string, number>();
  if (byEmployee.size) {
    const vs = orThrow(await supabase.from("employees").select("id, voluntary_super_pct").in("id", [...byEmployee.keys()]),
      "the workers' salary-sacrifice choices");
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    for (const r of (vs ?? []) as any[]) sacrificePct.set(r.id, Number(r.voluntary_super_pct ?? 0));
  }
  // Each worker's current TFN declaration decides how their pay is withheld. A failed read stops the
  // run rather than silently withholding everyone at resident rates.
  const taxDecl = new Map<string, TaxDeclaration>();
  if (byEmployee.size) {
    const { data: decls, error: declErr } = await dbUntyped.from("employee_tax_declarations")
      .select("employee_id, tfn_status, residency, claims_tax_free_threshold, has_study_loan, declared_at, tfn_applied_at")
      .in("employee_id", [...byEmployee.keys()]).is("superseded_at", null);
    if (declErr) throw new Error(`Couldn't read TFN declarations: ${declErr.message}`);
    for (const d of (decls ?? []) as Array<TaxDeclaration & { employee_id: string }>) taxDecl.set(d.employee_id, d);
  }
  // A working holiday maker's rate depends on what this employer has already paid them in the income year (ATO
  // Schedule 15): their entries in approved and paid runs ending since 1 July, before this period.
  // (Approved, processed and paid runs count. An earlier run still a draft does not, and the entry says so, unless
  // a counted run of theirs overlaps its period: a draft that was replaced, since runs cannot be deleted.)
  const whmYtd = new Map<string, number>();
  const whmDraftEarlier = new Set<string>();
  const whmIds = [...taxDecl.entries()].filter(([, d]) => d.residency === "working_holiday").map(([id]) => id);
  if (whmIds.length) {
    const [py, pm] = periodEnd.split("-").map(Number);
    const fyStart = `${pm >= 7 ? py : py - 1}-07-01`;
    const prior = await fetchAllRows((from, to) => dbUntyped.from("payroll_entries")
      .select("employee_id, gross_pay, payroll_runs!inner(status, period_start, period_end)")
      .eq("tenant_id", tenantId).in("employee_id", whmIds)
      .in("payroll_runs.status", ["draft", "approved", "processed", "paid"])
      .gte("payroll_runs.period_end", fyStart).lt("payroll_runs.period_end", periodStart)
      .order("id").range(from, to));
    type PriorRow = { employee_id: string; gross_pay: number | null; payroll_runs: { status: string; period_start?: string; period_end?: string } | null };
    const rows = prior as PriorRow[];
    const counted = rows.filter((r) => r.payroll_runs?.status !== "draft");
    for (const r of counted) whmYtd.set(r.employee_id, (whmYtd.get(r.employee_id) ?? 0) + Number(r.gross_pay ?? 0));
    for (const r of rows) {
      if (r.payroll_runs?.status !== "draft") continue;
      const ds = r.payroll_runs.period_start ?? "", de = r.payroll_runs.period_end ?? "";
      const replaced = counted.some((c) => c.employee_id === r.employee_id && !!c.payroll_runs?.period_start && !!c.payroll_runs?.period_end
        && c.payroll_runs.period_start <= de && ds <= c.payroll_runs.period_end);
      if (!replaced) whmDraftEarlier.add(r.employee_id);
    }
  }

  for (const [, emp] of byEmployee) {
    let totalGross = 0;
    let totalNormal = 0;
    let totalOT = 0;
    let shiftCount = 0;
    const shiftBreakdowns: Record<string, unknown>[] = [];
    // Worked hours that could not be priced because no SCHADS rate resolved for the worker. They are
    // NEVER paid at an invented flat rate: they are listed here, the entry carries them as
    // breakdown_json.pay_needs_review, and the database refuses to approve the run until they are fixed.
    const payNeedsReview: Array<{ date: string; hours: number; reason: string; shift_id: string | null }> = [];

    // Broken shifts are a DAY property: one allowance per worker-day, tiered
    // by unpaid >60-min breaks between engagements (two flagged rows must
    // never pay it twice). Collected here, priced after the record loop.
    const brokenDayInfo = new Map<string, {
      engagements: Array<{ startMs: number; endMs: number }>;
      flagged: boolean;
      rate: SchadsRate | null;
    }>();

    // Per-employee weekly aggregation for the SCHADS 38h-span OT check.
    // Daily 7.6h OT alone over-pays a worker doing four 10-hour shifts
    // (40h total → daily logic gives 9.6h OT; correct weekly answer is
    // 2h OT). We collect "hours worked by ISO week" here, then below the
    // shift loop apply a correction: if weekly_total > 38h we move the
    // excess into OT, capped by the daily-OT already booked so we never
    // double-count.
    const hoursByWeek: Record<string, number> = {};
    // Daily overtime already booked per ISO week: the weekly test only adds what that did not already pay.
    const otByWeek: Record<string, { first: number; after: number }> = {};
    // A sleepover is paid once per night (SCHADS cl. 25.7(d): the allowance is "for each night"), and its
    // active time comes from the shift's device-logged periods, not from the attendance record. A second
    // attendance record for the same sleepover shift (a worker who clocked out and back in overnight) must not
    // pay the allowance and the active time again.
    const sleepoverShiftsPaid = new Set<string>();
    const duplicateSleepovers: Array<{ shift_id: string; check_in: string; hours: number }> = [];

    for (const att of emp.records) {
      // SEC7A2: a record held for its clock times (a check-in or check-out that reached the server more than 10
      // minutes from the device's time) is not paid until a manager decides its times on the shift's clock alert.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      if ((att as any).clock_times_held === true) {
        payNeedsReview.push({
          date: localParts(att.check_in).date,
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          hours: Number((att as any).recorded_hours || 0),
          reason: "clock_times_undecided",
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          shift_id: ((att as any).shift_id as string | null) ?? null,
        });
        continue;
      }
      const hours = Number(att.worked_hours || 0);
      if (hours <= 0) continue;

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const isSleepoverAtt = !!(att as any)._sleepover;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const sleepoverShiftId = isSleepoverAtt ? String((att as any).shift_id ?? "") : "";
      const firstMs = sleepoverShiftId ? sleepoverFirstCheckIn.get(sleepoverShiftId) : undefined;
      if (sleepoverShiftId && ((firstMs !== undefined && Date.parse(String(att.check_in)) !== firstMs)
          || sleepoverShiftsPaid.has(sleepoverShiftId))) {
        // Kept out of `shifts` (every row there prints on the payslip); recorded for the run's reviewers.
        duplicateSleepovers.push({ shift_id: sleepoverShiftId, check_in: String(att.check_in), hours });
        continue;
      }
      if (sleepoverShiftId) sleepoverShiftsPaid.add(sleepoverShiftId);
      shiftCount++;

      const sleepoverBandsByDate = isSleepoverAtt
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        ? (sleepoverBandsByShift.get(String((att as any).shift_id ?? "")) ?? new Map<string, SleepoverActiveBands>())
        : null;
      const sleepoverTotalHours = sleepoverBandsByDate
        ? [...sleepoverBandsByDate.values()].reduce((s, b) => s + b.totalHours, 0)
        : 0;

      const checkInLocal = localParts(att.check_in);
      const checkInDate = checkInLocal.date;
      // ISO week key (YYYY-Www) for the weekly-OT roll-up. Cheap inline
      // computation — avoids pulling date-fns into a pure node file.
      // A sleepover contributes only its ACTIVE hours to the 38h span —
      // sleeping is not ordinary hours — and each date's piece counts toward
      // ITS OWN week (post-midnight Sunday activity belongs to Monday's week).
      if (sleepoverBandsByDate) {
        for (const [d, b] of sleepoverBandsByDate) {
          const wk = isoWeekKey(d);
          hoursByWeek[wk] = (hoursByWeek[wk] ?? 0) + b.totalHours;
        }
      } else {
        const weekKey = isoWeekKey(checkInDate);
        hoursByWeek[weekKey] = (hoursByWeek[weekKey] ?? 0) + hours;
      }
      const checkInTime = checkInLocal.time;
      const checkOutTime = att.check_out ? localParts(att.check_out).time : "17:00";

      const dayInfo = brokenDayInfo.get(checkInDate) ?? { engagements: [], flagged: false, rate: null };
      if (!isSleepoverAtt) {
        const sMs = Date.parse(att.check_in);
        const eMs = Date.parse(att.check_out ?? att.check_in);
        if (Number.isFinite(sMs) && Number.isFinite(eMs) && eMs > sMs) {
          dayInfo.engagements.push({ startMs: sMs, endMs: eMs });
        }
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        if ((att as any)._broken) dayInfo.flagged = true;
      }
      brokenDayInfo.set(checkInDate, dayInfo);

      if (emp.schadsLevel > 0) {
        const rate = await getSchadsRate(tenantId, emp.schadsLevel, emp.schadsPayPoint, { stream: emp.stream, employmentType: emp.employmentType });
        if (rate) {
          if (!dayInfo.rate) dayInfo.rate = rate;
          const dayType = getDayType(checkInDate, holidays);
          const result = sleepoverBandsByDate
            ? calculateSleepoverPayByDate(rate, sleepoverBandsByDate, (d) => getDayType(d, holidays), emp.isCasual)
            : calculateSchadsPay(rate, hours, dayType, checkInTime, checkOutTime, 7.6, false, false, emp.isCasual);
          totalGross += result.totalPay;
          totalNormal += result.normalHours;
          totalOT += result.overtimeHours;
          if (!sleepoverBandsByDate && result.overtimeHours > 0) {
            const wk = isoWeekKey(checkInDate);
            const w = (otByWeek[wk] ??= { first: 0, after: 0 });
            w.first += Math.min(result.overtimeHours, 2);
            w.after += Math.max(0, result.overtimeHours - 2);
          }
          shiftBreakdowns.push({
            date: checkInDate,
            hours: sleepoverBandsByDate ? Math.round(sleepoverTotalHours * 100) / 100 : hours,
            dayType,
            level: emp.schadsLevel,
            baseRate: result.baseRate,
            effectiveRate: result.effectiveRate,
            penalty: result.penaltyMultiplier,
            loading: result.loadingAmount,
            overtime: result.overtimeAmount,
            total: result.totalPay,
            breakdown: result.breakdown,
          });
          continue;
        }
      }

      // No rate: flag for a manager instead of inventing one.
      payNeedsReview.push({
        date: checkInDate,
        hours,
        reason: emp.schadsLevel > 0 ? "no_award_rate" : "no_schads_level",
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        shift_id: ((att as any).shift_id as string | null) ?? null,
      });
    }

    // ── Broken-shift allowances (day-level) ──────────────────────────
    // One allowance per worker-day: tier from unpaid >60-min gaps between
    // the day's engagements. An operator-flagged shift guarantees at least
    // tier 1 — its second engagement may not be in this period's records.
    for (const [bsDate, info] of brokenDayInfo) {
      let tier = computeBrokenShiftTier(info.engagements);
      if (tier === 0 && info.flagged) tier = 1;
      if (tier > 0 && info.rate) {
        const allowance = Math.round(brokenShiftAllowanceFor(info.rate, tier) * 100) / 100;
        totalGross += allowance;
        shiftBreakdowns.push({
          date: bsDate,
          hours: 0,
          brokenShiftTier: tier,
          total: allowance,
          breakdown: `broken shift (${tier} break${tier > 1 ? "s" : ""}) +$${allowance.toFixed(2)}`,
        });
      }
    }

    // ── Weekly OT (SCHADS 38h) ───────────────────────────────────────
    // Hours over 38 in a week that daily overtime did not already pay are overtime too. They are already in
    // totalGross at the rate of their day, so only the overtime PREMIUM is added (SCHADS cl. 28.1: overtime is
    // paid at time and a half, then double time, in place of the ordinary rate, not on top of it). Worked out
    // per ISO week, never netted across the pay period. See weeklyOvertimeTopUp.
    if (emp.schadsLevel > 0 && Object.values(hoursByWeek).some((h) => h > 38)) {
      const rate = await getSchadsRate(tenantId, emp.schadsLevel, emp.schadsPayPoint, { stream: emp.stream, employmentType: emp.employmentType });
      if (rate) {
        for (const w of weeklyOvertimeTopUp(hoursByWeek, otByWeek, rate, emp.isCasual)) {
          totalGross += w.amount;
          totalOT += w.missing;
          shiftBreakdowns.push({
            adjustment: "weekly_38h_ot_topup",
            week: w.week,
            missing_ot_hours: w.missing,
            ...(w.retiered > 0 ? { retiered_ot_hours: w.retiered } : {}),
            topup_amount: w.amount,
          });
        }
      }
    }

    // Paid leave pay for this employee (casuals already excluded from byEmployee for leave-only rows;
    // guard again here for attendance employees who are casual). Annual leave gets the 17.5% loading.
    let leaveHours = 0;
    const lv = leaveByEmp.get(emp.employeeId);
    if (lv && !emp.isCasual && emp.schadsLevel > 0 && (lv.annualHours > 0 || lv.otherPaidHours > 0)) {
      const lrate = await getSchadsRate(tenantId, emp.schadsLevel, emp.schadsPayPoint, { stream: emp.stream, employmentType: emp.employmentType });
      if (lrate) {
        const annualPay = lv.annualHours * lrate.base_hourly_rate * (1 + ANNUAL_LEAVE_LOADING);
        const otherPay = lv.otherPaidHours * lrate.base_hourly_rate;
        totalGross += annualPay + otherPay;
        leaveHours = lv.annualHours + lv.otherPaidHours;
        shiftBreakdowns.push({
          leave: true,
          annual_leave_hours: lv.annualHours,
          other_paid_leave_hours: lv.otherPaidHours,
          annual_leave_loading_pct: ANNUAL_LEAVE_LOADING * 100,
          base_rate: lrate.base_hourly_rate,
          leave_pay: Math.round((annualPay + otherPay) * 100) / 100,
        });
      }
    }

    // Cancelled-shift pay: paid non-worked hours at the cancellation-time
    // SCHADS interpretation. Ordinary time — taxed and supered like any pay.
    const cp = cancelByEmp.get(emp.employeeId);
    if (cp && cp.amount > 0) {
      totalGross += cp.amount;
      totalNormal += cp.hours;
      shiftBreakdowns.push({
        cancelled_shift_pay: true,
        hours: cp.hours,
        amount: Math.round(cp.amount * 100) / 100,
        pay_item_ids: cp.ids,
        breakdown: `cancelled-shift pay (${cp.hours}h at the cancellation-time SCHADS interpretation)`,
      });
    }

    totalGross = Math.round(totalGross * 100) / 100;
    const pay = applySalarySacrifice(totalGross, sacrificePct.get(emp.employeeId) ?? 0, superRate, periodsPerYear, taxDecl.get(emp.employeeId) ?? null,
      whmYtd.get(emp.employeeId) ?? 0, payDate);
    const whmDraftNote = whmDraftEarlier.has(emp.employeeId)
      ? "an earlier pay run this year is still a draft: its pay is not counted toward this working holiday maker's rate"
      : null;
    const tax = pay.tax;
    const superAmt = pay.superTotal;
    const net = pay.net;

    entries.push({
      employeeId: emp.employeeId,
      employeeName: emp.name,
      totalHours: totalNormal + totalOT,
      normalHours: totalNormal,
      overtimeHours: totalOT,
      shifts: shiftCount,
      grossPay: totalGross,
      taxAmount: tax,
      superAmount: superAmt,
      netPay: net,
      leaveHours,
      breakdownJson: {
        schadsLevel: emp.schadsLevel,
        payPoint: emp.schadsPayPoint,
        taxMethod: pay.taxMethod,
        taxBasis: pay.taxBasis,
        ...(pay.taxWarning ? { tax_warning: pay.taxWarning } : {}),
        ...(pay.taxTablesNotice ? { tax_tables_notice: pay.taxTablesNotice } : {}),
        ...(whmDraftNote ? { tax_ytd_note: whmDraftNote } : {}),
        periodsPerYear,
        superRate,
        salarySacrificePct: pay.sacrificePct,
        salarySacrificeSuper: pay.sacrifice,
        taxableGross: pay.taxable,
        // Effective PAYG rate for payslip display — the $ figure comes from tax_amount;
        // without this the payslip template falls back to a flat "20%".
        taxRate: pay.taxable > 0 ? Math.round((tax / pay.taxable) * 10000) / 10000 : 0,
        shifts: shiftBreakdowns,
        ...(payNeedsReview.length ? { pay_needs_review: payNeedsReview } : {}),
        ...(duplicateSleepovers.length ? { duplicate_sleepover_records: duplicateSleepovers } : {}),
      },
      payNeedsReview,
    });
  }

  // Dry run: everything is computed, persist NOTHING. Lets the operator eyeball the per-worker diff
  // before any run object exists. (KM reimbursements are folded in post-persist, so they're not in the
  // preview total — the preview shows award pay + leave + allowances, which is what needs signing off.)
  if (config.dryRun) {
    return { runId: "", runNumber: "(dry run — not saved)", entries };
  }

  // 4. Persist payroll run
  const totals = entries.reduce(
    (acc, e) => ({
      gross: acc.gross + e.grossPay,
      tax: acc.tax + e.taxAmount,
      super: acc.super + e.superAmount,
      net: acc.net + e.netPay,
    }),
    { gross: 0, tax: 0, super: 0, net: 0 }
  );

  // A failed count would number this run PAY-0001 again.
  const { count, error: countErr } = await supabase
    .from("payroll_runs")
    .select("id", { count: "exact", head: true })
    .eq("tenant_id", tenantId);
  if (countErr) throw new Error(`Couldn't number the payroll run: ${countErr.message}`);

  const runNumber = `PAY-${String((count || 0) + 1).padStart(4, "0")}`;

  const { data: run, error: runErr } = await supabase
    .from("payroll_runs")
    .insert({
      tenant_id: tenantId,
      run_number: runNumber,
      period_start: periodStart,
      period_end: periodEnd,
      covered_from: periodFromIso,
      covered_to: periodToIso,
      status: "draft",
      total_gross: totals.gross,
      total_tax: totals.tax,
      total_super: totals.super,
      total_net: totals.net,
      created_by: userId,
    } as any)
    .select("id, run_number")
    .single();
  if (runErr || !run) {
    throw new Error(`Payroll run could not be created: ${runErr?.message ?? "no row returned"}`);
  }
  // 5. Persist entries
  const entryRows = entries.map((e) => ({
    tenant_id: tenantId,
    payroll_run_id: run.id,
    employee_id: e.employeeId,
    total_hours: e.totalHours,
    shifts: e.shifts,
    hourly_rate: 0,
    gross_pay: e.grossPay,
    tax_amount: e.taxAmount,
    super_amount: e.superAmount,
    net_pay: e.netPay,
    leave_hours: e.leaveHours,
    overtime_hours: e.overtimeHours,
    breakdown_json: e.breakdownJson,
  }));

  const { data: insertedEntries, error: entryErr } = await supabase
    .from("payroll_entries")
    .insert(entryRows as any)
    .select("id, employee_id");
  if (entryErr) {
    // Entries failing means NOBODY was paid — the pay items below must stay
    // 'pending' or the cancelled-shift obligations silently vanish. Fail loud.
    throw new Error(`Payroll entries could not be persisted (run ${run.run_number}): ${entryErr.message}`);
  }

  // 5a-bis. Cancellation pay items whose amounts were ACTUALLY FOLDED into a
  // persisted entry are now PAID — linked to the run so they can never pay
  // twice. Two guards: only employees present in this run's entries (an item
  // whose employee lookup failed was never folded and must stay pending), and
  // only items still 'pending' (a fill shift may have superseded one between
  // the prefetch and here — superseding wins; the fold's few dollars of drift
  // on that race is visible in the run audit, the double-pay is not possible).
  const foldedEmployeeIds = new Set(entries.map((e) => e.employeeId));
  const paidItemIds = [...cancelByEmp.entries()]
    .filter(([empId]) => foldedEmployeeIds.has(empId))
    .flatMap(([, c]) => c.ids);
  if (paidItemIds.length) {
    // Unmarked, these items stay 'pending' while this run already pays them: approving it and running
    // the next period would pay them twice. Stop here and say so.
    const { error: markErr } = await dbUntyped
      .from("cancellation_pay_items")
      .update({ status: "paid", payroll_run_id: run.id, updated_at: new Date().toISOString() })
      .in("id", paidItemIds)
      .eq("status", "pending");
    if (markErr) {
      throw new Error(`Run ${run.run_number} was saved, but its cancellation pay couldn't be marked as paid ` +
        `(${markErr.message}). Don't approve it — generate this period again.`);
    }
  }

  // 5b. Fold in worker KM/travel reimbursements. These are ATO cents-per-km
  //     reimbursements — NOT taxed and NOT supered — so they add to NET pay only,
  //     never to gross. addKmToPayroll marks the pending reimbursements consumed
  //     and links them to this run (safe: there is no delete-run flow, so they
  //     can't be double-consumed). Best-effort per employee while nothing is consumed: a claim that
  //     can't be linked stays pending for the next run. Once it IS linked to this run, the net pay
  //     must carry it — a failed update there would lose the money, so it stops the run.
  let reimbursementTotal = 0;
  for (const e of entries) {
    const entryId = (insertedEntries || []).find((ie: any) => ie.employee_id === e.employeeId)?.id;
    if (!entryId) continue;
    let km = 0;
    try {
      km = await addKmToPayroll(tenantId, run.id, e.employeeId);
    } catch (kmErr) {
      console.warn("KM reimbursement fold failed for employee", e.employeeId, kmErr);
      continue;
    }
    if (km > 0) {
      reimbursementTotal += km;
      const { error: kmPayErr } = await supabase
        .from("payroll_entries")
        .update({
          net_pay: Math.round((e.netPay + km) * 100) / 100,
          breakdown_json: { ...e.breakdownJson, reimbursements: { km_travel: Math.round(km * 100) / 100 } },
        } as any)
        .eq("id", entryId);
      if (kmPayErr) {
        throw new Error(`Run ${run.run_number}: ${e.employeeName}'s travel reimbursement was linked to the run but ` +
          `couldn't be added to their net pay (${kmPayErr.message}). Don't approve it — generate this period again.`);
      }
    }
  }
  if (reimbursementTotal > 0) {
    const { error: totalErr } = await supabase
      .from("payroll_runs")
      .update({ total_net: Math.round((totals.net + reimbursementTotal) * 100) / 100 } as any)
      .eq("id", run.id);
    if (totalErr) {
      throw new Error(`Run ${run.run_number}: the net total couldn't be updated for travel reimbursements ` +
        `(${totalErr.message}). Don't approve it — generate this period again.`);
    }
  }

  // 6. Create super records. Super accrues weekly, on the same date workers are
  //    paid (the pay-period end), rather than the quarterly ATO deadline.
  const superDueDate = periodEnd;
  const superRows = entries.map((e) => {
    const entryId = (insertedEntries || []).find((ie: any) => ie.employee_id === e.employeeId)?.id;
    return {
      tenant_id: tenantId,
      employee_id: e.employeeId,
      payroll_entry_id: entryId || null,
      payroll_run_id: run.id,
      super_amount: e.superAmount,
      // Separate contribution types for the clearing house: employer SG vs salary sacrifice.
      salary_sacrifice_amount: Number(e.breakdownJson?.salarySacrificeSuper ?? 0),
      sg_amount: Math.round((e.superAmount - Number(e.breakdownJson?.salarySacrificeSuper ?? 0)) * 100) / 100,
      due_date: superDueDate,
    };
  });

  await insertMutation("super_records", superRows);

  // 6b. Corrections to PAID runs are never edited into history; they wait as pending adjustments and
  //     are folded into the next draft run here (server-side, audited). A failure is reported to the
  //     caller — the run exists, but the adjustments are not in it yet.
  let adjustments: { applied: number; reclaimed: number; negativeEntries: number } | null = null;
  let adjustmentsError: string | null = null;
  {
    const { data: adj, error: adjErr } = await dbRpc<{ applied: number; reclaimed: number; negative_entries: unknown[] }>(
      "apply_payroll_adjustments", { _run_id: run.id });
    if (adjErr) adjustmentsError = adjErr.message;
    else adjustments = {
      applied: Number(adj?.applied ?? 0),
      reclaimed: Number(adj?.reclaimed ?? 0),
      negativeEntries: Array.isArray(adj?.negative_entries) ? adj.negative_entries.length : 0,
    };
  }

  // 7. Audit log
  logAuditAction(tenantId, userId, "created", "payroll_run", run.id, null, {
    source: "schads_payroll_engine",
    period: `${periodStart} to ${periodEnd}`,
    employees: entries.length,
    total_gross: totals.gross,
    total_super: totals.super,
  });

  return { runId: run.id, runNumber, entries, adjustments, adjustmentsError };
}

/**
 * Approve a payroll run: locks entries, creates accounting entries.
 */
export async function approvePayrollRun(
  tenantId: string,
  userId: string,
  runId: string
) {
  // Status transition draft → approved. Guarded on the current status and checked by row count:
  // an update refused by RLS (or a run that was already approved) returns no error but no row, and
  // nothing downstream (wage/tax/super bills, workflows) may run unless the transition happened.
  const { data: updated, error: updateErr } = await supabase
    .from("payroll_runs")
    .update({
      status: "approved",
      approved_at: new Date().toISOString(),
      approved_by: userId,
      updated_at: new Date().toISOString(),
    } as any)
    .eq("id", runId)
    .eq("status", "draft")
    .select("*");
  if (updateErr) throw new Error(`Payroll was not approved: ${updateErr.message}`);
  const run = (updated ?? [])[0];
  if (!run) {
    throw new Error("Payroll was not approved: the run is no longer a draft, or you don't have permission to approve payroll.");
  }

  if (run) {
    const r = run as any;
    // Book the full wage/tax/super liability set in Finance. This fires the
    // payroll→finance registry chain (onPayrollApproved), which is idempotent on
    // (source_type='payroll'|'payroll_tax'|'payroll_super', source_id=runId) and
    // creates the wage + PAYG-tax + super bills. Replaces the older single
    // wages-only bill written here directly (which omitted tax/super); the handler
    // is now the single source of truth, so re-approval never double-books.
    await emitEvent("payroll_approved", {
      id: runId,
      run_number: r.run_number,
      total_gross: r.total_gross,
      total_tax: r.total_tax,
      total_super: r.total_super,
      total_net: r.total_net,
      period_start: r.period_start,
      period_end: r.period_end,
    }, "payroll");

    // payroll_approved is not a workflow_trigger enum value, so emitEvent won't
    // fan it into the workflow engine — keep the explicit trigger for any
    // tenant workflows keyed on it.
    triggerWorkflow("payroll_approved", tenantId, {
      id: runId,
      run_number: r.run_number,
      total_gross: r.total_gross,
      total_net: r.total_net,
      total_super: r.total_super,
    }, userId);
  }

  logAuditAction(tenantId, userId, "approved", "payroll_run", runId);

  // The bill booking runs through the event bus, which records failures but never throws. Report
  // what actually landed so the UI never claims accounting entries that do not exist.
  const { data: bills, error: billsErr } = await supabase
    .from("invoices")
    .select("id, source_type")
    .eq("source_id", runId)
    .in("source_type", ["payroll", "payroll_tax", "payroll_super"])
    .is("deleted_at", null);
  return { billsBooked: billsErr ? null : (bills ?? []).length };
}

/**
 * Mark a payroll run as processed/paid.
 */
export async function processPayrollRun(
  tenantId: string,
  userId: string,
  runId: string
): Promise<{ payslipDeliveryError: string | null }> {
  // approved → paid, checked by row count (see approvePayrollRun). Payslips are only emailed once
  // the run really is paid.
  const { data: updated, error } = await supabase
    .from("payroll_runs")
    .update({ status: "paid", updated_at: new Date().toISOString() } as any)
    .eq("id", runId)
    .eq("status", "approved")
    .select("id");
  if (error) throw new Error(`Payroll was not marked paid: ${error.message}`);
  if (!updated || updated.length === 0) {
    throw new Error("Payroll was not marked paid: the run is not approved, or you don't have permission to pay payroll.");
  }
  logAuditAction(tenantId, userId, "processed", "payroll_run", runId);

  // On pay day, deliver each worker their payslip by email. A delivery failure does not undo
  // "paid" (the money has moved), but it is reported to the caller instead of being swallowed.
  let payslipDeliveryError: string | null = null;
  try {
    const { data, error: invokeErr } = await supabase.functions.invoke("deliver-payslips", { body: { run_id: runId } });
    const bodyErr = (data as { error?: string } | null)?.error;
    if (invokeErr || bodyErr) payslipDeliveryError = bodyErr || invokeErr?.message || "unknown error";
  } catch (e) {
    payslipDeliveryError = (e as Error)?.message || "unknown error";
  }
  return { payslipDeliveryError };
}

/**
 * ISO-week key (YYYY-Www) for a YYYY-MM-DD date. Local time, no TZ math
 * — used only to group hours into weeks; off-by-one at year boundaries
 * is acceptable for OT aggregation.
 */
/** The ISO week of a date ("2026-W28"); the SQL port is _payroll_iso_week (20261225152700). */
export function isoWeekKey(ymd: string): string {
  const [y, m, d] = ymd.split("-").map(Number);
  const date = new Date(Date.UTC(y, (m ?? 1) - 1, d ?? 1));
  const dayNum = date.getUTCDay() || 7;
  date.setUTCDate(date.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(date.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((date.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return `${date.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}


/**
 * The weekly overtime top-up for an ISO week (SCHADS cl. 28.1, award consolidated to 1 Dec 2026): after it,
 *   - every hour over 38 in the week is paid as overtime, and
 *   - all but the first 2 of them are paid at double time (one overtime ladder for the week, cl. 28.1(b)),
 * counting the daily overtime the shifts already paid (`otByWeek`: hours in its first-2-hours tier and after).
 *   - Hours over 38 that daily overtime did not pay get the premium up to the overtime rate: what is left of
 *     the week's first 2 overtime hours at overtime_first_2h_multiplier, the rest at
 *     overtime_after_2h_multiplier, less the ordinary rate already paid (base, plus the additive casual loading
 *     on a permanent rate row). The old rule added the full 150% on top, paying those hours 250% in all.
 *   - Where several shifts each paid their own first 2 overtime hours at time and a half, the week can have more
 *     time-and-a-half hours than its ladder allows: the excess (`retiered`) gets the difference up to double time.
 * Daily overtime is never reduced, so the week is paid the higher of the per-shift and the per-week ladder.
 *
 * Assumes the extra hours were paid at the ordinary weekday rate. Hours that fell on a weekend or public
 * holiday were already paid at least the overtime rate, so the premium added for them is more than the
 * award requires, never less.
 */
export function weeklyOvertimeTopUp(
  hoursByWeek: Record<string, number>,
  otByWeek: Record<string, { first: number; after: number }>,
  rate: SchadsRate,
  isCasual: boolean,
  weeklyOrdinaryHours = 38,
  casualLoading = 0.25,
): Array<{ week: string; missing: number; retiered: number; amount: number }> {
  const cc = isCasual && rate.employment_type !== "casual" ? casualLoading : 0;
  const prem1 = Math.max(0, rate.overtime_first_2h_multiplier - (1 + cc));
  const prem2 = Math.max(0, rate.overtime_after_2h_multiplier - (1 + cc));
  const upgrade = Math.max(0, rate.overtime_after_2h_multiplier - rate.overtime_first_2h_multiplier);
  const r6 = (v: number) => Math.round(v * 1e6) / 1e6;
  const out: Array<{ week: string; missing: number; retiered: number; amount: number }> = [];
  for (const [week, hours] of Object.entries(hoursByWeek).sort(([a], [b]) => a.localeCompare(b))) {
    const excess = Math.max(0, hours - weeklyOrdinaryHours);
    const f1 = otByWeek[week]?.first ?? 0;
    const f2 = otByWeek[week]?.after ?? 0;
    // Hours over 38 not yet paid as overtime: what is left of the week's first 2 overtime hours, then the rest.
    const missing = r6(Math.max(0, excess - f1 - f2));
    const first = r6(Math.min(missing, Math.max(0, Math.min(excess, 2) - f1)));
    const after = r6(missing - first);
    // Time-and-a-half hours beyond the week's first 2: raised to double time.
    const retiered = r6(Math.max(0, Math.max(0, excess - 2) - f2 - after));
    if (!(missing > 0) && !(retiered > 0)) continue;
    const amount = Math.round(rate.base_hourly_rate * (first * prem1 + after * prem2 + retiered * upgrade) * 100) / 100;
    out.push({ week, missing: Math.round(missing * 100) / 100, retiered: Math.round(retiered * 100) / 100, amount });
  }
  return out;
}

/** The pay frequency (pays a year) of a pay period, as the ATO's withholding schedules need it: 7 days is weekly (52),
 *  14 days fortnightly (26), a calendar month monthly (12), three calendar months quarterly (4). Any other period is
 *  refused, because PAYG cannot be worked out for it. */
export function periodsPerYearOf(periodStart: string, periodEnd: string): number {
  const days = Math.round((Date.parse(`${periodEnd}T00:00:00Z`) - Date.parse(`${periodStart}T00:00:00Z`)) / 86_400_000) + 1;
  if (days === 7) return 52;
  if (days === 14) return 26;
  const [y, m, d] = periodStart.split("-").map(Number);
  if (d === 1) {
    const endOfMonth = (months: number) => new Date(Date.UTC(y, m - 1 + months, 0)).toISOString().slice(0, 10);
    if (periodEnd === endOfMonth(1)) return 12;
    if (periodEnd === endOfMonth(3)) return 4;
  }
  throw new Error(`PAYG withholding needs a weekly, fortnightly, monthly or quarterly pay period; ${periodStart} to ${periodEnd} is ${days} days.`);
}

/** Voluntary salary-sacrifice choices offered to workers (percent of gross pay). */
export const SALARY_SACRIFICE_OPTIONS = [0, 5, 10, 20] as const;

/**
 * Pay after a voluntary pre-tax salary-sacrifice super contribution. The sacrificed amount comes
 * off taxable pay and goes to super on top of the employer's SG, which stays calculated on the
 * full (pre-sacrifice) gross — employers can't reduce SG because of a sacrifice arrangement.
 * Concessional-cap tracking is the worker's responsibility and isn't enforced here.
 */
export function applySalarySacrifice(gross: number, pct: number, superRate: number, periodsPerYear: number, decl: TaxDeclaration | null = null,
  ytdGross = 0, payDate: Date = new Date()) {
  const sacrificePct = (SALARY_SACRIFICE_OPTIONS as readonly number[]).includes(pct) ? pct : 0;
  const r2 = (n: number) => Math.round(n * 100) / 100;
  // In whole cents, half a cent up (SEC7b): rounding gross * pct / 100 in floating point could round an exact half cent
  // down, and a cent less taxable pay can cross a weekly-dollar boundary of the ATO schedules (a $2 difference in tax).
  // The server's SQL (20261225144700) rounds the same way.
  const grossCents = Math.round(gross * 100);
  const sacrificeCents = Math.round((grossCents * sacrificePct) / 100);
  const sacrifice = sacrificeCents / 100;
  const taxable = (grossCents - sacrificeCents) / 100;
  const w = calculateWithholding(taxable, periodsPerYear, decl, payDate, { ytdGross });
  const tax = w.tax;
  // the super guarantee rate to the hundredth of a percent (0.12, 0.115), so the product is a whole number over 10,000
  const sg = Math.round((grossCents * Math.round(superRate * 10_000)) / 10_000) / 100;
  return { sacrificePct, sacrifice, taxable, tax, sg, superTotal: r2(sg + sacrifice), net: r2(taxable - tax), taxBasis: w.basis,
    taxWarning: w.warning as string | null, taxTablesNotice: (w.tablesNotice ?? null) as string | null, taxMethod: w.method };
}

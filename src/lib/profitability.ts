// Shift profitability: revenue vs cost per shift, and where margin leaks.
//
// WHY THIS LIVES IN TYPESCRIPT, NOT SQL
// The award maths already exists once, in schads-engine.ts (calculateSchadsPay + getDayType), and it
// is the version the payroll surfaces use. Re-implementing penalties, loadings, overtime, sleepover
// and broken-shift allowances in SQL would create a second copy that silently diverges — the exact
// failure mode that let an incident-routing test pass while production was wrong. So this module
// composes the existing engine rather than restating it.
//
// REVENUE mirrors bill_completed_shift: hours x client_shifts.unit_price. If you change one, change
// both — they must agree or the margin is fiction.
//
// COST HONESTY. Margin is only as good as the rate behind it. schads_pay_rates carries provenance
// (source / verified_at), and a tenant still holding source='legacy' rows is on invented placeholder
// numbers, not the award. Every row this module returns reports which rate it used and whether that
// rate is verified, and the caller MUST surface that — a margin computed from a made-up rate looks
// exactly like a real one.

import {
  calculateSchadsPay,
  getDayType,
  type DayType,
  type SchadsRate,
} from "@/lib/schads-engine";

/** Standard full-day hours before overtime applies. Matches the payroll default. */
const STANDARD_DAY_HOURS = 7.6;

export type ProfitFlag =
  | "no_unit_price"    // completed but unbillable — revenue is structurally zero
  | "below_cost"       // billed for less than the shift cost to staff
  | "zero_hours"       // no measurable duration, so neither figure means anything
  | "no_rate"          // no SCHADS rate matched, cost unknown
  | "unverified_rate"  // cost derived from a rate with no verified_at
  | "rostered_hours";  // duration came from the roster, not recorded attendance

export interface ProfitShiftInput {
  id: string;
  shift_date: string;
  start_time: string | null;
  end_time: string | null;
  employee_id: string | null;
  client_id: string | null;
  unit_price: number | null;
  schads_level: number | null;
  is_sleepover: boolean | null;
  is_broken_shift: boolean | null;
  service_type: string | null;
  segment: string | null;
  /** Recorded attendance hours, when known. Preferred over the rostered span. */
  worked_hours?: number | null;
  /** Non-labour cost already attributed to this shift (e.g. km reimbursement). */
  extra_cost?: number | null;
  /** Award coordinates resolved from the worker's confirmed mapping / employee
   *  record — the same resolution payroll uses. Absent → level-only matching. */
  pay_point?: number | null;
  stream?: string | null;
  employment_type?: string | null;
  is_casual?: boolean | null;
  /** Catalogue unit for the shift's support item ('H', 'E', 'D', …). Absent →
   *  hourly. Per-occurrence items earn unit_price ONCE, not hours x price. */
  billing_unit?: string | null;
}

export interface ProfitRow {
  shiftId: string;
  date: string;
  employeeId: string | null;
  clientId: string | null;
  serviceType: string | null;
  segment: string | null;
  hours: number;
  revenue: number;
  cost: number;
  margin: number;
  /** Margin as a share of revenue. null when revenue is 0 — a ratio there is meaningless, not 0%. */
  marginPct: number | null;
  dayType: DayType;
  rateSource: string | null;
  rateVerified: boolean;
  flags: ProfitFlag[];
}

/**
 * Duration of a shift in hours.
 *
 * `end < start` means the shift crosses midnight, so add 24h. `end === start` is NOT a 24-hour
 * shift — it is a zero-length one, and treating it as a full day is how a single bad row bills 24x.
 * That bug was fixed in the SQL money path (strict `<`, never `<=`); this keeps the reporting side
 * consistent with it.
 */
export function shiftSpanHours(startTime: string | null, endTime: string | null): number {
  if (!startTime || !endTime) return 0;
  const toMinutes = (t: string): number | null => {
    const m = /^(\d{1,2}):(\d{2})/.exec(t);
    if (!m) return null;
    const h = Number(m[1]);
    const min = Number(m[2]);
    if (!Number.isFinite(h) || !Number.isFinite(min)) return null;
    return h * 60 + min;
  };
  const s = toMinutes(startTime);
  const e = toMinutes(endTime);
  if (s === null || e === null) return 0;
  const span = e < s ? e + 24 * 60 - s : e - s;
  return Math.round((span / 60) * 100) / 100;
}

/**
 * Pick the rate row for a shift.
 *
 * Narrows by employment type, stream and pay point when the caller resolved
 * them (each filter applies only if it leaves candidates — a pre-cutover
 * tenant's legacy rows carry no meaningful dims and must keep matching).
 * A KNOWN level with no matching row returns null — costing a Level 6 worker
 * at the cheapest level in the table understates cost and overstates margin,
 * which is worse than an honest "no_rate". The lowest-level fallback survives
 * only for shifts whose worker has no resolvable level at all.
 */
export function pickRate(
  rates: (SchadsRate & { classification_level?: number | null; pay_point?: number | null; is_active?: boolean | null; source?: string | null; verified_at?: string | null })[],
  schadsLevel: number | null,
  dims?: { payPoint?: number | null; stream?: string | null; employmentType?: string | null },
): (SchadsRate & { source?: string | null; verified_at?: string | null }) | null {
  let candidates = rates.filter((r) => r.is_active !== false);
  if (candidates.length === 0) return null;

  const narrow = (pred: (r: (typeof candidates)[number]) => boolean) => {
    const n = candidates.filter(pred);
    if (n.length > 0) candidates = n;
  };
  if (dims?.employmentType) narrow((r) => r.employment_type === dims.employmentType);
  if (dims?.stream) narrow((r) => r.stream === dims.stream);
  if (dims?.payPoint != null) narrow((r) => Number(r.pay_point ?? 1) === Number(dims.payPoint));

  if (schadsLevel != null) {
    return candidates.find((r) => Number(r.classification_level) === Number(schadsLevel)) ?? null;
  }
  return candidates
    .slice()
    .sort((a, b) => Number(a.classification_level ?? 99) - Number(b.classification_level ?? 99))[0];
}

/** Revenue, cost and margin for one shift. Pure — no I/O, so it is directly testable. */
export function computeShiftProfit(
  shift: ProfitShiftInput,
  rates: Parameters<typeof pickRate>[0],
  publicHolidays: string[] = [],
): ProfitRow {
  const flags: ProfitFlag[] = [];

  // Attendance hours win over the roster, matching bill_completed_shift's precedence.
  let hours = shift.worked_hours != null && shift.worked_hours > 0 ? Number(shift.worked_hours) : 0;
  if (hours <= 0) {
    hours = shiftSpanHours(shift.start_time, shift.end_time);
    if (hours > 0) flags.push("rostered_hours");
  }
  if (hours <= 0) flags.push("zero_hours");

  const unitPrice = Number(shift.unit_price ?? 0);
  if (unitPrice <= 0) flags.push("no_unit_price");
  // Mirrors bill_completed_shift's unit handling: hourly items earn
  // hours x price; per-occurrence items (Each/Day/Week) earn the price once.
  const hourlyBilling = !shift.billing_unit || ["H", "Hour"].includes(shift.billing_unit);
  const revenue = hourlyBilling
    ? Math.round(hours * Math.max(unitPrice, 0) * 100) / 100
    : Math.round(Math.max(unitPrice, 0) * 100) / 100;

  // ALWAYS derived from the date + holiday calendar. client_shifts.day_type is
  // never written by any code path, so its 'weekday' default poisoned every
  // weekend/PH margin (cost understated by up to 150% of base) when trusted.
  const dayType: DayType = getDayType(shift.shift_date, publicHolidays);

  const rate = pickRate(rates, shift.schads_level ?? null, {
    payPoint: shift.pay_point ?? null,
    stream: shift.stream ?? null,
    employmentType: shift.employment_type ?? null,
  });
  let cost = 0;
  if (!rate) {
    flags.push("no_rate");
  } else {
    if (!rate.verified_at) flags.push("unverified_rate");
    const pay = calculateSchadsPay(
      rate as SchadsRate,
      hours,
      dayType,
      shift.start_time ?? "09:00",
      shift.end_time ?? "17:00",
      STANDARD_DAY_HOURS,
      !!shift.is_sleepover,
      !!shift.is_broken_shift,
      !!shift.is_casual,
    );
    cost = pay.totalPay;
  }
  cost = Math.round((cost + Number(shift.extra_cost ?? 0)) * 100) / 100;

  const margin = Math.round((revenue - cost) * 100) / 100;
  if (hours > 0 && margin < 0) flags.push("below_cost");

  return {
    shiftId: shift.id,
    date: shift.shift_date,
    employeeId: shift.employee_id,
    clientId: shift.client_id,
    serviceType: shift.service_type,
    segment: shift.segment,
    hours,
    revenue,
    cost,
    margin,
    marginPct: revenue > 0 ? Math.round((margin / revenue) * 1000) / 10 : null,
    dayType,
    rateSource: rate?.source ?? null,
    rateVerified: !!rate?.verified_at,
    flags,
  };
}

export interface ProfitTotals {
  shifts: number;
  hours: number;
  revenue: number;
  cost: number;
  margin: number;
  marginPct: number | null;
  /** Shifts whose cost came from an unverified rate — the margin above is provisional for these. */
  unverifiedShifts: number;
}

export function totals(rows: ProfitRow[]): ProfitTotals {
  const t = rows.reduce(
    (a, r) => {
      a.shifts += 1;
      a.hours += r.hours;
      a.revenue += r.revenue;
      a.cost += r.cost;
      if (!r.rateVerified) a.unverifiedShifts += 1;
      return a;
    },
    { shifts: 0, hours: 0, revenue: 0, cost: 0, unverifiedShifts: 0 },
  );
  const revenue = Math.round(t.revenue * 100) / 100;
  const cost = Math.round(t.cost * 100) / 100;
  const margin = Math.round((revenue - cost) * 100) / 100;
  return {
    shifts: t.shifts,
    hours: Math.round(t.hours * 100) / 100,
    revenue,
    cost,
    margin,
    marginPct: revenue > 0 ? Math.round((margin / revenue) * 1000) / 10 : null,
    unverifiedShifts: t.unverifiedShifts,
  };
}

export interface ProfitGroup extends ProfitTotals {
  key: string;
}

/** Aggregate by any dimension, worst margin first — the list is for finding problems. */
export function groupBy(rows: ProfitRow[], dim: (r: ProfitRow) => string | null): ProfitGroup[] {
  const buckets = new Map<string, ProfitRow[]>();
  for (const r of rows) {
    const k = dim(r) ?? "(unassigned)";
    const arr = buckets.get(k);
    if (arr) arr.push(r);
    else buckets.set(k, [r]);
  }
  return [...buckets.entries()]
    .map(([key, rs]) => ({ key, ...totals(rs) }))
    .sort((a, b) => a.margin - b.margin);
}

/**
 * Margin leakage, ordered by how much it costs.
 *
 * Scoped deliberately to what a shift row can prove. "Completed but never invoiced" is NOT included:
 * client_shifts carries no invoice reference, so that would need a join this schema cannot make
 * honestly — claiming it without the link would be a guess dressed as a finding.
 */
export interface Leak {
  kind: Extract<ProfitFlag, "no_unit_price" | "below_cost" | "zero_hours" | "no_rate">;
  label: string;
  shifts: number;
  /** Revenue not earned, or margin lost — whichever the leak represents. */
  amount: number;
}

export function leakage(rows: ProfitRow[]): Leak[] {
  const noPrice = rows.filter((r) => r.flags.includes("no_unit_price") && r.hours > 0);
  const belowCost = rows.filter((r) => r.flags.includes("below_cost"));
  const zeroHours = rows.filter((r) => r.flags.includes("zero_hours"));
  const noRate = rows.filter((r) => r.flags.includes("no_rate"));

  const out: Leak[] = [
    {
      kind: "no_unit_price",
      label: "Worked but unbillable — no unit price on the shift",
      shifts: noPrice.length,
      // What it cost to deliver work that can never be invoiced.
      amount: Math.round(noPrice.reduce((a, r) => a + r.cost, 0) * 100) / 100,
    },
    {
      kind: "below_cost",
      label: "Billed below cost",
      shifts: belowCost.length,
      amount: Math.round(Math.abs(belowCost.reduce((a, r) => a + r.margin, 0)) * 100) / 100,
    },
    {
      kind: "no_rate",
      label: "No SCHADS rate matched — cost unknown, margin unreliable",
      shifts: noRate.length,
      amount: Math.round(noRate.reduce((a, r) => a + r.revenue, 0) * 100) / 100,
    },
    {
      kind: "zero_hours",
      label: "Zero-length shift — neither revenue nor cost is meaningful",
      shifts: zeroHours.length,
      amount: 0,
    },
  ];
  return out.filter((l) => l.shifts > 0).sort((a, b) => b.amount - a.amount);
}

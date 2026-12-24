import { localYmd } from "@/lib/org-date";
// SCHADS / NES leave accrual engine. Pure functions — given a worker's hire date, employment
// type and their approved leave, compute accrued / taken / remaining balances for each leave type.
//
// Entitlements (NES minimums, in ordinary hours for a 38-hour full-time week):
//   Annual leave           4 weeks/year   = 152 h/yr
//   Personal/carer's leave 10 days/year   =  76 h/yr   (sick + personal both draw on this)
//   Long service leave     see LSL note    (state-specific — DEFAULT below, confirm per state)
//
// Casual employees accrue NO paid annual/personal leave (they receive the 25% casual loading
// instead). Part-time accrues pro-rata on ordinary hours; without a contracted-hours field we
// use an employment-type FTE factor (flagged — refine when ordinary hours are tracked).

export type LeaveKind = "annual" | "personal" | "long_service";

export const STANDARD_WEEK_HOURS = 38;
export const STANDARD_DAY_HOURS = STANDARD_WEEK_HOURS / 5; // 7.6

// LSL DEFAULT: 13 weeks after 10 years of continuous service (NSW/VIC/QLD-style). Long service
// leave is set by STATE law and varies (accrual start, portable schemes) — treat as a
// configurable default and confirm per state before relying on it.
const LSL_WEEKS = 13;
const LSL_QUALIFYING_YEARS = 10;

export const ENTITLEMENT_HOURS_PER_YEAR: Record<LeaveKind, number> = {
  annual: 4 * STANDARD_WEEK_HOURS,                              // 152
  personal: 10 * STANDARD_DAY_HOURS,                            // 76
  long_service: (LSL_WEEKS * STANDARD_WEEK_HOURS) / LSL_QUALIFYING_YEARS, // 49.4/yr
};

export const LEAVE_KIND_LABEL: Record<LeaveKind, string> = {
  annual: "Annual leave",
  personal: "Personal / carer's leave",
  long_service: "Long service leave",
};

/** Map a leave_requests.type enum value to the balance it draws on (null = no paid accrual). */
export function leaveKindForType(type: string | null | undefined): LeaveKind | null {
  switch ((type ?? "").toLowerCase()) {
    case "annual": return "annual";
    case "sick":
    case "personal": return "personal";
    case "long_service":
    case "long_service_leave":
    case "lsl": return "long_service";
    default: return null; // unpaid / other
  }
}

/** FTE factor by employment type. Casuals get loading, not leave. */
export function fteFactor(employmentType: string | null | undefined): number {
  switch ((employmentType ?? "full_time").toLowerCase()) {
    case "casual": return 0;
    case "part_time":
    case "part-time": return 0.5; // FLAG: proxy until contracted ordinary hours are tracked
    default: return 1; // full_time
  }
}

const parseDate = (iso: string): Date | null => {
  const d = new Date(iso);
  return isNaN(d.getTime()) ? null : d;
};

/** Inclusive business days between two dates, excluding weekends and any supplied public holidays. */
export function businessDaysBetween(startISO: string, endISO: string, holidays: string[] = []): number {
  const start = parseDate(startISO);
  const end = parseDate(endISO);
  if (!start || !end || end < start) return 0;
  const holidaySet = new Set(holidays);
  let count = 0;
  const cur = new Date(start);
  cur.setHours(0, 0, 0, 0);
  const last = new Date(end);
  last.setHours(0, 0, 0, 0);
  while (cur <= last) {
    const dow = cur.getDay(); // 0 Sun .. 6 Sat
    const iso = localYmd(cur);
    if (dow !== 0 && dow !== 6 && !holidaySet.has(iso)) count++;
    cur.setDate(cur.getDate() + 1);
  }
  return count;
}

/** Ordinary hours a leave request consumes (business days × standard day hours × FTE). */
export function leaveRequestHours(startISO: string, endISO: string, fte: number, holidays: string[] = []): number {
  return Math.round(businessDaysBetween(startISO, endISO, holidays) * STANDARD_DAY_HOURS * fte * 100) / 100;
}

/** Hours accrued for a leave kind from hire date to `asOf`, pro-rated by FTE (progressive). */
export function accruedHours(kind: LeaveKind, hireDateISO: string | null | undefined, asOfISO: string, fte: number): number {
  if (fte <= 0) return 0;
  const hire = hireDateISO ? parseDate(hireDateISO) : null;
  const asOf = parseDate(asOfISO);
  if (!hire || !asOf || asOf < hire) return 0;
  const years = (asOf.getTime() - hire.getTime()) / (365.25 * 86400000);
  return Math.round(ENTITLEMENT_HOURS_PER_YEAR[kind] * fte * years * 100) / 100;
}

export interface LeaveBalance {
  kind: LeaveKind;
  label: string;
  accruedHours: number;
  takenHours: number;
  balanceHours: number;
  balanceDays: number; // balanceHours / standard day
}

export interface LeaveInput {
  hireDate: string | null | undefined;
  employmentType: string | null | undefined;
}
export interface ApprovedLeave {
  type: string | null;
  start_date: string;
  end_date: string;
  status?: string | null;
}

/**
 * Compute annual / personal / LSL balances for a worker. Only approved leave is deducted.
 * `holidays` (optional) are excluded from taken-day counting once the holiday calendar is wired.
 */
export function computeLeaveBalances(emp: LeaveInput, leaves: ApprovedLeave[], asOfISO: string, holidays: string[] = []): LeaveBalance[] {
  const fte = fteFactor(emp.employmentType);
  const taken: Record<LeaveKind, number> = { annual: 0, personal: 0, long_service: 0 };
  for (const l of leaves) {
    if ((l.status ?? "approved") !== "approved") continue;
    const kind = leaveKindForType(l.type);
    if (!kind) continue;
    taken[kind] += leaveRequestHours(l.start_date, l.end_date, fte, holidays);
  }
  return (["annual", "personal", "long_service"] as LeaveKind[]).map((kind) => {
    const accrued = accruedHours(kind, emp.hireDate, asOfISO, fte);
    const takenH = Math.round(taken[kind] * 100) / 100;
    const balance = Math.round((accrued - takenH) * 100) / 100;
    return {
      kind,
      label: LEAVE_KIND_LABEL[kind],
      accruedHours: accrued,
      takenHours: takenH,
      balanceHours: balance,
      balanceDays: Math.round((balance / STANDARD_DAY_HOURS) * 10) / 10,
    };
  });
}

// ── Family & Domestic Violence leave (NES) ────────────────────────────────────────────────
// 10 days paid FDV leave per 12-month period, for EVERY employee (full-time, part-time AND casual)
// — NOT accrued, NOT pro-rated by FTE. It renews each 12-month period (from the employment
// anniversary; calendar year as a fallback when the hire date is unknown). Must ALWAYS be displayed.
export const FDV_DAYS_PER_YEAR = 10;

export interface FdvBalance {
  label: string;
  entitlementDays: number;
  takenDays: number;
  balanceDays: number;
  periodStartISO: string;
}

export function computeFdvBalance(hireDateISO: string | null | undefined, leaves: ApprovedLeave[], asOfISO: string, holidays: string[] = []): FdvBalance {
  const asOf = parseDate(asOfISO) ?? new Date();
  const hire = hireDateISO ? parseDate(hireDateISO) : null;
  let windowStart: Date;
  if (hire) {
    windowStart = new Date(asOf.getFullYear(), hire.getMonth(), hire.getDate());
    if (windowStart > asOf) windowStart.setFullYear(windowStart.getFullYear() - 1);
  } else {
    windowStart = new Date(asOf.getFullYear(), 0, 1);
  }
  const windowStartISO = localYmd(windowStart);
  let takenDays = 0;
  for (const l of leaves) {
    if ((l.status ?? "approved") !== "approved") continue;
    if ((l.type ?? "").toLowerCase() !== "fdv") continue;
    if (l.end_date < windowStartISO) continue; // outside the current period
    const from = l.start_date < windowStartISO ? windowStartISO : l.start_date;
    takenDays += businessDaysBetween(from, l.end_date, holidays);
  }
  takenDays = Math.round(takenDays * 10) / 10;
  return {
    label: "Family & Domestic Violence leave",
    entitlementDays: FDV_DAYS_PER_YEAR,
    takenDays,
    balanceDays: Math.max(0, Math.round((FDV_DAYS_PER_YEAR - takenDays) * 10) / 10),
    periodStartISO: windowStartISO,
  };
}

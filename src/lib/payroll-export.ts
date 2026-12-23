// Payroll export files from approved timesheets.
//
// ProtectorCare prices SCHADS pay itself (src/lib/payroll-engine.ts), but many providers pay their
// workers through Xero Payroll, MYOB or Employment Hero Payroll (formerly KeyPay). This module turns
// APPROVED weekly timesheets into import files for those systems, without API credentials: the
// operator downloads the file and imports it in the payroll system.
//
// Two layers, both pure (the database reads live in the UI):
//   1. categoriseWorker: splits each worker's approved attendance into SCHADS pay categories
//      (ordinary, penalty, loading, overtime, allowance) as UNITS (hours, or a count of allowances),
//      per date. The payroll system applies its own rates to those units.
//   2. build*File: writes the lines in one system's published import format, using the operator's
//      mapping from each category to a pay item name set up in that system.
//
// The split follows the ProtectorCare pay-run rules exactly, by reusing the SCHADS engine's own
// building blocks (day type with public holidays, windowed evening/night loading bands, the daily
// 7.6h overtime ladder, the minimum engagement, device-logged sleepover bands per date, and the
// broken-shift day tier). src/test/payroll-export.test.ts re-prices the exported units at a rate
// row's multipliers and asserts the result equals calculateSchadsPay / calculateSleepoverPayByDate,
// so a rule change in the engine without this file fails a test.
//
// Deliberate differences from the in-app pay run (payroll-engine.ts), each in the worker's favour or
// to avoid paying twice, and each also listed in the export's warnings or the UI:
//   - a sleepover shift with more than one attendance row pays one allowance and its logged active
//     time once (the pay run prices each row, so a second row would pay the night twice);
//   - hours over 38 in a timesheet week that were not already daily overtime are exported per week
//     as "weekly overtime top-up" units (the pay run nets the excess across the whole pay period);
//   - sleepover active time is banded in the organisation's timezone (the pay run uses the browser's
//     clock, which is wrong when payroll is run from another state);
//   - paid leave, cancelled-shift pay and travel reimbursements are NOT in the file: payroll systems
//     hold leave themselves, and the other two are tracked as paid/unpaid in ProtectorCare. The UI
//     lists what is pending so it is not missed.
//
// Fail closed: a row that cannot be placed (missing or unparseable times) is left out and reported
// in `warnings`, never guessed.

import {
  getDayType, computeLoadingMinutes, computeBrokenShiftTier,
  type DayType, type SleepoverActiveBands,
} from "@/lib/schads-engine";
import { RATES } from "@/lib/rates-engine";
import { csvCell } from "@/lib/csv";

// ─── Categories ────────────────────────────────────────────────────────────────────────────────────

export type PayCategory =
  | "ordinary"
  | "saturday"
  | "sunday"
  | "public_holiday"
  | "evening_loading"
  | "night_loading"
  | "overtime_first_2h"
  | "overtime_after_2h"
  | "weekly_overtime_topup"
  | "sleepover_allowance"
  | "broken_shift_1_break"
  | "broken_shift_2_breaks";

export type PayCategoryGroup = "ordinary" | "penalty" | "loading" | "overtime" | "allowance";

export interface PayCategoryInfo {
  label: string;
  group: PayCategoryGroup;
  /** "hours" = decimal hours; "each" = a count (one allowance per unit). */
  unit: "hours" | "each";
  /** What the payroll system should pay per unit, in plain words (shown next to the mapping). */
  paysAs: string;
  /** Suggested pay item name; the operator maps each category to the name used in their system. */
  defaultItem: string;
}

/** In file order. The order is also the order lines are written for a worker and date. */
export const PAY_CATEGORIES: Record<PayCategory, PayCategoryInfo> = {
  ordinary: { label: "Ordinary hours (Mon-Fri)", group: "ordinary", unit: "hours",
    paysAs: "the ordinary hourly rate", defaultItem: "Ordinary Hours" },
  saturday: { label: "Saturday hours", group: "penalty", unit: "hours",
    paysAs: "the Saturday rate (SCHADS 150% permanent)", defaultItem: "Saturday" },
  sunday: { label: "Sunday hours", group: "penalty", unit: "hours",
    paysAs: "the Sunday rate (SCHADS 200% permanent)", defaultItem: "Sunday" },
  public_holiday: { label: "Public holiday hours", group: "penalty", unit: "hours",
    paysAs: "the public holiday rate (SCHADS 250% permanent)", defaultItem: "Public Holiday" },
  evening_loading: { label: "Evening loading hours (18:00-24:00)", group: "loading", unit: "hours",
    paysAs: "the evening loading only, on top of the hours line (12.5% of the base rate)",
    defaultItem: "Afternoon Shift Loading" },
  night_loading: { label: "Night loading hours (00:00-06:00)", group: "loading", unit: "hours",
    paysAs: "the night loading only, on top of the hours line (15% of the base rate)",
    defaultItem: "Night Shift Loading" },
  overtime_first_2h: { label: "Overtime, first 2 hours", group: "overtime", unit: "hours",
    paysAs: "the overtime rate for the first two hours (150%)", defaultItem: "Overtime 1.5x" },
  overtime_after_2h: { label: "Overtime, after 2 hours", group: "overtime", unit: "hours",
    paysAs: "the overtime rate after two hours (200%)", defaultItem: "Overtime 2.0x" },
  weekly_overtime_topup: { label: "Weekly overtime top-up (over 38h)", group: "overtime", unit: "hours",
    paysAs: "only the overtime premium: these hours are already in the hours lines above. (ProtectorCare's own pay run currently adds 150% of the base rate for them.)",
    defaultItem: "Weekly Overtime Top-up" },
  sleepover_allowance: { label: "Sleepover allowance", group: "allowance", unit: "each",
    paysAs: "one sleepover allowance per unit", defaultItem: "Sleepover Allowance" },
  broken_shift_1_break: { label: "Broken shift allowance (1 unpaid break)", group: "allowance", unit: "each",
    paysAs: "one broken shift allowance (one break) per unit", defaultItem: "Broken Shift Allowance" },
  broken_shift_2_breaks: { label: "Broken shift allowance (2 unpaid breaks)", group: "allowance", unit: "each",
    paysAs: "one broken shift allowance (two breaks) per unit", defaultItem: "Broken Shift Allowance 2 Breaks" },
};

export const PAY_CATEGORY_ORDER = Object.keys(PAY_CATEGORIES) as PayCategory[];

const DAY_TYPE_CATEGORY: Record<DayType, PayCategory> = {
  weekday: "ordinary",
  saturday: "saturday",
  sunday: "sunday",
  public_holiday: "public_holiday",
};

// ─── Inputs ────────────────────────────────────────────────────────────────────────────────────────

/** One closed client_attendance row inside an approved timesheet week. */
export interface ExportAttendance {
  shiftId: string | null;
  checkIn: string;   // ISO instant
  checkOut: string;  // ISO instant
  workedHours: number;
  isSleepover: boolean;
  isBrokenShift: boolean;
}

/** One approved worker_timesheets row and the attendance it covers. */
export interface ExportTimesheetWeek {
  timesheetId: string;
  weekStart: string; // YYYY-MM-DD
  attendance: ExportAttendance[];
}

export interface ExportWorker {
  employeeId: string;
  fullName: string;
  /** The worker's ID in the payroll system (employees.external_id). Required by Employment Hero. */
  payrollId: string | null;
  email: string | null;
  isCasual: boolean;
  weeks: ExportTimesheetWeek[];
}

export interface CategoriseContext {
  /** Tenant IANA timezone: every wall-clock derivation (day type, bands, dates) uses it. */
  timeZone: string;
  /** Public holiday dates (YYYY-MM-DD) for the tenant's jurisdiction over the period, plus one day. */
  holidays: string[];
  /** Closed and open sleepover active periods by shift id. Open periods are ignored. */
  sleepoverPeriodsByShift: Map<string, Array<{ start_ts: string; end_ts: string | null }>>;
  /** SCHADS disability minimum engagement in hours (default from the rates engine). */
  minEngagementHours?: number;
  /** Ordinary hours per engagement before overtime (the pay run uses 7.6). */
  standardDayHours?: number;
  /** Ordinary hours per week before weekly overtime (38). */
  weeklyOrdinaryHours?: number;
}

/** Units of one category on one date for one worker. Units are unrounded here. */
export interface PayLine {
  employeeId: string;
  date: string; // YYYY-MM-DD, tenant local
  category: PayCategory;
  units: number;
}

export interface CategoriseResult {
  lines: PayLine[];
  warnings: string[];
  /** Sum of worked_hours of the rows that were exported (sleepovers count their logged active time). */
  workedHours: number;
  /** Minimum-engagement hours added to the hours lines (unworked, but paid). */
  minEngagementTopUpHours: number;
}

// ─── Helpers ───────────────────────────────────────────────────────────────────────────────────────

/** Tenant-local date and HH:MM of an instant; the same derivation the pay run uses. */
export function makeLocalParts(timeZone: string): (iso: string) => { date: string; time: string } | null {
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hour12: false,
  });
  return (iso: string) => {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return null;
    const parts = fmt.formatToParts(d);
    const g = (t: string) => parts.find((p) => p.type === t)?.value ?? "00";
    const hour = g("hour") === "24" ? "00" : g("hour");
    return { date: `${g("year")}-${g("month")}-${g("day")}`, time: `${hour}:${g("minute")}` };
  };
}

/**
 * Sleepover active time per tenant-local DATE, banded in the tenant's timezone. The same rule as the
 * engine's computeSleepoverActiveBandsByDate (each closed period split at local midnight, each piece
 * banded by its whole-minute clock times, 2-decimal hours per date), but in `timeZone` rather than
 * the browser's clock, so an export run from another state bands the night correctly.
 */
export function sleepoverBandsByDateInZone(
  periods: Array<{ start_ts: string; end_ts: string | null }>,
  timeZone: string,
): Map<string, SleepoverActiveBands> {
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
  });
  const parts = (ms: number) => {
    const p = fmt.formatToParts(new Date(ms));
    const g = (t: string) => Number(p.find((x) => x.type === t)?.value ?? "0");
    const hour = g("hour") === 24 ? 0 : g("hour");
    return { y: g("year"), m: g("month"), d: g("day"), hh: hour, mi: g("minute"), ss: g("second") };
  };
  const offset = (ms: number) => {
    const q = parts(ms);
    return Date.UTC(q.y, q.m - 1, q.d, q.hh, q.mi, q.ss) - Math.floor(ms / 1000) * 1000;
  };
  const nextMidnight = (ms: number) => {
    const q = parts(ms);
    const wall = Date.UTC(q.y, q.m - 1, q.d + 1);
    const guess = wall - offset(ms);
    return wall - offset(guess);
  };
  const two = (n: number) => String(n).padStart(2, "0");
  const acc = new Map<string, { night: number; evening: number; normal: number }>();
  for (const p of periods) {
    if (!p.end_ts) continue;
    let s = Date.parse(p.start_ts);
    const e = Date.parse(p.end_ts);
    if (!Number.isFinite(s) || !Number.isFinite(e) || !(e > s)) continue;
    while (s < e) {
      const midnight = nextMidnight(s);
      const pieceEnd = midnight < e ? midnight : e;
      const a = parts(s);
      const sT = `${two(a.hh)}:${two(a.mi)}`;
      let eT: string;
      if (pieceEnd === midnight) eT = "24:00";
      else { const b = parts(pieceEnd); eT = `${two(b.hh)}:${two(b.mi)}`; }
      if (sT !== eT) {
        const b = computeLoadingMinutes(sT, eT === "24:00" ? "00:00" : eT);
        const key = `${a.y}-${two(a.m)}-${two(a.d)}`;
        const cur = acc.get(key) ?? { night: 0, evening: 0, normal: 0 };
        cur.night += b.nightMinutes; cur.evening += b.eveningMinutes; cur.normal += b.normalMinutes;
        acc.set(key, cur);
      }
      if (!(pieceEnd > s)) break; // defensive: never loop on a clock that does not advance
      s = pieceEnd;
    }
  }
  const r = (m: number) => Math.round((m / 60) * 100) / 100;
  const out = new Map<string, SleepoverActiveBands>();
  for (const [date, b] of acc) {
    out.set(date, { nightHours: r(b.night), eveningHours: r(b.evening), normalHours: r(b.normal),
      totalHours: r(b.night + b.evening + b.normal) });
  }
  return out;
}

// ─── Layer 1: split into SCHADS categories ─────────────────────────────────────────────────────────

/**
 * Split one worker's approved weeks into SCHADS category units per date.
 *
 * Per attendance row (as the pay run prices it, see calculateSchadsPay):
 *   - the day type of the tenant-local check-in date decides the hours line (ordinary, Saturday,
 *     Sunday, public holiday);
 *   - the first 7.6 worked hours are hours-line hours, the rest overtime (first 2h, then after 2h);
 *   - evening (18:00-24:00) and night (00:00-06:00) loading hours are the clock span inside each band,
 *     scaled to the worked hours, on the non-overtime part only;
 *   - a row shorter than the minimum engagement adds the shortfall to its hours line.
 * Sleepover rows pay one allowance plus the device-logged active time, each date at its own day type
 * with its own loading bands, and no overtime (calculateSleepoverPayByDate).
 * Broken shifts are a day property: one allowance per tenant-local date, tiered by unpaid gaps over 60
 * minutes between that date's non-sleepover rows; a row flagged as a broken shift guarantees tier 1.
 */
export function categoriseWorker(worker: ExportWorker, ctx: CategoriseContext): CategoriseResult {
  const minEng = ctx.minEngagementHours ?? RATES.schads.minEngagementHoursDisability;
  const stdDay = ctx.standardDayHours ?? 7.6;
  const weekly = ctx.weeklyOrdinaryHours ?? RATES.schads.weeklyOrdinaryHours;
  const local = makeLocalParts(ctx.timeZone);
  const warnings: string[] = [];
  const acc = new Map<string, PayLine>();
  const add = (date: string, category: PayCategory, units: number) => {
    if (!(units > 0)) return;
    const key = `${date}|${category}`;
    const cur = acc.get(key);
    if (cur) cur.units += units;
    else acc.set(key, { employeeId: worker.employeeId, date, category, units });
  };

  const weekStarts = worker.weeks.map((w) => w.weekStart);
  const weekHours = new Array<number>(weekStarts.length).fill(0);
  const weekDailyOt = new Array<number>(weekStarts.length).fill(0);
  const weekLastDate = new Array<string>(weekStarts.length).fill("");
  const touchWeek = (wi: number, date: string) => {
    if (date > weekLastDate[wi]) weekLastDate[wi] = date;
  };

  const brokenDays = new Map<string, { engagements: Array<{ startMs: number; endMs: number }>; flagged: boolean }>();
  const sleepoverShiftsSeen = new Set<string>();
  let workedTotal = 0;
  let topUpTotal = 0;

  worker.weeks.forEach((week, wi) => {
    for (const att of week.attendance) {
      const hours = Number(att.workedHours);
      // The pay run skips a row with no worked hours before anything else, sleepovers included.
      if (!(hours > 0)) continue;
      const inLocal = local(att.checkIn);
      const outLocal = local(att.checkOut);
      if (!inLocal || !outLocal) {
        warnings.push(`${worker.fullName}: an attendance record has an unreadable check-in or check-out time and was left out.`);
        continue;
      }

      if (att.isSleepover) {
        const sid = att.shiftId ?? "";
        if (sid && sleepoverShiftsSeen.has(sid)) {
          warnings.push(`${worker.fullName}: sleepover shift on ${inLocal.date} has more than one attendance record; ` +
            "its allowance and active time are exported once.");
          continue;
        }
        if (sid) sleepoverShiftsSeen.add(sid);
        add(inLocal.date, "sleepover_allowance", 1);
        touchWeek(wi, inLocal.date);
        const bandsByDate = sleepoverBandsByDateInZone(sid ? (ctx.sleepoverPeriodsByShift.get(sid) ?? []) : [], ctx.timeZone);
        for (const [date, b] of [...bandsByDate.entries()].sort(([a], [c]) => a.localeCompare(c))) {
          if (!(b.totalHours > 0)) continue;
          add(date, DAY_TYPE_CATEGORY[getDayType(date, ctx.holidays)], b.totalHours);
          add(date, "evening_loading", b.eveningHours);
          add(date, "night_loading", b.nightHours);
          weekHours[wi] += b.totalHours;
          workedTotal += b.totalHours;
          touchWeek(wi, date);
        }
        continue;
      }

      const date = inLocal.date;
      const dayCat = DAY_TYPE_CATEGORY[getDayType(date, ctx.holidays)];
      const bands = computeLoadingMinutes(inLocal.time, outLocal.time);
      const span = bands.nightMinutes + bands.eveningMinutes + bands.normalMinutes;
      const workedRatio = span > 0 ? (hours * 60) / span : 0;
      const nightHours = (bands.nightMinutes * workedRatio) / 60;
      const eveningHours = (bands.eveningMinutes * workedRatio) / 60;
      const normal = Math.min(hours, stdDay);
      const ot = Math.max(0, hours - stdDay);
      const normalRatio = normal > 0 ? normal / hours : 0;
      const topUp = minEng > 0 && hours < minEng ? minEng - hours : 0;

      add(date, dayCat, normal + topUp);
      add(date, "evening_loading", eveningHours * normalRatio);
      add(date, "night_loading", nightHours * normalRatio);
      add(date, "overtime_first_2h", Math.min(ot, 2));
      add(date, "overtime_after_2h", Math.max(0, ot - 2));

      weekHours[wi] += hours;
      weekDailyOt[wi] += ot;
      workedTotal += hours;
      topUpTotal += topUp;
      touchWeek(wi, date);

      const sMs = Date.parse(att.checkIn);
      const eMs = Date.parse(att.checkOut);
      const day = brokenDays.get(date) ?? { engagements: [], flagged: false };
      if (Number.isFinite(sMs) && Number.isFinite(eMs) && eMs > sMs) day.engagements.push({ startMs: sMs, endMs: eMs });
      if (att.isBrokenShift) day.flagged = true;
      brokenDays.set(date, day);
    }
  });

  for (const [date, info] of brokenDays) {
    let tier = computeBrokenShiftTier(info.engagements);
    if (tier === 0 && info.flagged) tier = 1;
    if (tier === 1) add(date, "broken_shift_1_break", 1);
    if (tier === 2) add(date, "broken_shift_2_breaks", 1);
  }

  weekHours.forEach((h, wi) => {
    const excess = Math.max(0, h - weekly);
    const topup = excess - weekDailyOt[wi];
    if (topup > 0 && weekLastDate[wi]) add(weekLastDate[wi], "weekly_overtime_topup", topup);
  });

  const lines = [...acc.values()].sort((a, b) =>
    a.date.localeCompare(b.date) || PAY_CATEGORY_ORDER.indexOf(a.category) - PAY_CATEGORY_ORDER.indexOf(b.category));
  return { lines, warnings, workedHours: workedTotal, minEngagementTopUpHours: topUpTotal };
}

/** Units as written to a file: hours to 2 decimals, counts as whole numbers. Lines that round to 0 go. */
export function roundUnits(category: PayCategory, units: number): number {
  return PAY_CATEGORIES[category].unit === "each" ? Math.round(units) : Math.round(units * 100) / 100;
}

// ─── Layer 2: files ────────────────────────────────────────────────────────────────────────────────

export type PayrollFormat = "employment_hero" | "myob_business" | "xero_entry_sheet";

/** One category's pay item in the payroll system: a name (MYOB, Xero) or an external ID (Employment
 *  Hero). `casualItem`, when set, is used for casual workers instead. */
export interface PayItemRef {
  item: string;
  casualItem?: string;
}
export type PayItemMapping = Partial<Record<PayCategory, PayItemRef>>;

export interface PayrollFormatInfo {
  label: string;
  /** False for Xero: Xero Payroll AU publishes no timesheet import file (see SOURCES). */
  isImportFile: boolean;
  /** What the mapping values are, in that system's words. */
  itemKind: string;
  /** Worker identifier the format needs (from employees.external_id). */
  workerIdKind: string;
  extension: string;
  mime: string;
  /** Categories that cannot go into this file and must be entered in the pay run by hand. */
  manualGroups: PayCategoryGroup[];
}

export const PAYROLL_FORMATS: Record<PayrollFormat, PayrollFormatInfo> = {
  employment_hero: {
    label: "Employment Hero Payroll (KeyPay): timesheet file upload",
    isImportFile: true,
    itemKind: "Pay category external ID",
    workerIdKind: "Employee external ID",
    extension: "csv",
    mime: "text/csv;charset=utf-8",
    manualGroups: [],
  },
  myob_business: {
    label: "MYOB Business: timesheet import",
    isImportFile: true,
    itemKind: "Payroll category (hourly pay item) name",
    workerIdKind: "Employee Card ID",
    extension: "txt",
    mime: "text/tab-separated-values;charset=utf-8",
    // MYOB's timesheet import carries hourly payroll categories only; allowances go on the pay run.
    manualGroups: ["allowance"],
  },
  xero_entry_sheet: {
    label: "Xero Payroll: timesheet entry sheet (Xero has no timesheet import)",
    isImportFile: false,
    itemKind: "Earnings rate name",
    workerIdKind: "none (Xero matches nothing from this sheet)",
    extension: "csv",
    mime: "text/csv;charset=utf-8",
    manualGroups: [],
  },
};

/**
 * Where each format comes from. Read 2026-12-23. Paraphrased in comments and the PR; only column
 * names (identifiers) are used verbatim.
 */
export const SOURCES: Record<PayrollFormat, string[]> = {
  employment_hero: [
    "https://help.employmenthero.com/hc/en-au/articles/17426619544463 (Set up your Timesheet Import (CSV))",
    "https://help.employmenthero.com/hc/en-au/articles/17426863238031 (Upload a custom timesheet data file on Payroll classic)",
    "https://support.yourpayroll.com.au/hc/en-au/articles/17404878791439 (How do I import timesheets?)",
    "https://support.yourpayroll.com.au/hc/en-au/articles/17404905631247 (Timesheets - Importing Into a Pay Run)",
    "https://help.employmenthero.com/hc/en-au/articles/17934742353167 (Understand rule sets and how they affect pay)",
  ],
  myob_business: [
    "https://www.myob.com/au/support/myob-business/import-export/importing-data/importing-timesheets (Importing timesheets)",
    "https://www.myob.com/au/support/myob-business/import-export/myob-business-importing-and-exporting-data-import-and-export-fields (Import and export fields)",
    "https://www.myob.com/support/myob-business/import-export/using-an-import-template (Using an import template)",
    "https://myob.com/au/support/myob-business/payroll/timesheets (Timesheets)",
  ],
  xero_entry_sheet: [
    "https://central.xero.com/0/article/Add-or-edit-an-employee-s-timesheet (Add or edit a timesheet for an employee)",
    "https://central.xero.com/0/article/Timesheet-troubleshooting (Timesheet troubleshooting)",
    "https://productideas.xero.com/forums/967118-payroll-expenses/suggestions/45555280-au-payroll-timesheets-ability-to-import-timesh (timesheet import is an open product idea, not a feature)",
  ],
};

/** Column order of the Employment Hero file, with the column type to assign to each at upload. */
export const EH_COLUMNS = [
  "Employee external ID",
  "Date",
  "Units",
  "Pay category external ID",
  "Comments",
] as const;

/** Suggested names for MYOB and Xero; Employment Hero needs the organisation's own external IDs. */
export function defaultMapping(format: PayrollFormat): PayItemMapping {
  if (format === "employment_hero") return {};
  const out: PayItemMapping = {};
  for (const c of PAY_CATEGORY_ORDER) out[c] = { item: PAY_CATEGORIES[c].defaultItem };
  return out;
}

export interface WorkerLines {
  worker: ExportWorker;
  lines: PayLine[];
}

export interface ManualItem {
  workerName: string;
  date: string;
  category: PayCategory;
  item: string;
  units: number;
}

export interface PayrollFileResult {
  /** The file, or null when `errors` is not empty: a file is never written with lines missing. */
  content: string | null;
  filename: string;
  mime: string;
  lineCount: number;
  workerCount: number;
  /** Units per category over the whole file, rounded as written. */
  totals: Partial<Record<PayCategory, number>>;
  /** Anything that stops the file being written. */
  errors: string[];
  /** Lines this format cannot carry (MYOB allowances): to be entered in the pay run by hand. */
  manualItems: ManualItem[];
}

/** "dd/mm/yyyy" from "yyyy-mm-dd". */
export function auDate(ymd: string): string {
  const [y, m, d] = ymd.split("-");
  return `${d}/${m}/${y}`;
}

/** Last word is the surname; the rest is the first name. Shown in the preview so it can be checked. */
export function splitName(full: string): { first: string; last: string } {
  const parts = full.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { first: "", last: "" };
  if (parts.length === 1) return { first: "", last: parts[0] };
  return { first: parts.slice(0, -1).join(" "), last: parts[parts.length - 1] };
}

/** Units as text: up to 2 decimals, no trailing zeros, never exponent notation. */
export function unitsText(n: number): string {
  return String(Math.round(n * 100) / 100);
}

const FORMULA_START = /^[=+\-@]/;

function itemFor(mapping: PayItemMapping, category: PayCategory, isCasual: boolean): string {
  const ref = mapping[category];
  if (!ref) return "";
  const casual = (ref.casualItem ?? "").trim();
  return isCasual && casual ? casual : (ref.item ?? "").trim();
}

/**
 * Write one format. Lines are rounded as written (roundUnits) and lines that round to zero are
 * dropped. Every check that fails is an error, and any error means no file: a payroll import with
 * a worker or pay item missing would underpay silently.
 */
export function buildPayrollFile(
  format: PayrollFormat,
  data: WorkerLines[],
  mapping: PayItemMapping,
  period: { start: string; end: string },
): PayrollFileResult {
  const info = PAYROLL_FORMATS[format];
  const errors: string[] = [];
  const manualItems: ManualItem[] = [];
  const totals: Partial<Record<PayCategory, number>> = {};
  const errorOnce = new Set<string>();
  const err = (m: string) => { if (!errorOnce.has(m)) { errorOnce.add(m); errors.push(m); } };

  type Row = { worker: ExportWorker; date: string; categories: PayCategory[]; item: string; units: number };
  const merged = new Map<string, Row>();
  const workersWithLines = new Set<string>();
  for (const { worker, lines } of data) {
    for (const l of lines) {
      const u = roundUnits(l.category, l.units);
      if (!(u > 0)) continue;
      const item = itemFor(mapping, l.category, worker.isCasual);
      if (!item) {
        err(`No ${info.itemKind.toLowerCase()} is set for "${PAY_CATEGORIES[l.category].label}"` +
          (worker.isCasual ? " (casual workers)" : "") + ".");
        continue;
      }
      if (info.manualGroups.includes(PAY_CATEGORIES[l.category].group)) {
        manualItems.push({ workerName: worker.fullName, date: l.date, category: l.category, item, units: u });
        totals[l.category] = Math.round(((totals[l.category] ?? 0) + u) * 100) / 100;
        continue;
      }
      // Two categories mapped to the same pay item on the same day become one line: the payroll
      // systems expect one line per worker, date and pay item.
      const key = `${worker.employeeId}\u0000${l.date}\u0000${item}`;
      const cur = merged.get(key);
      if (cur) {
        cur.units = Math.round((cur.units + u) * 100) / 100;
        if (!cur.categories.includes(l.category)) cur.categories.push(l.category);
      } else {
        merged.set(key, { worker, date: l.date, categories: [l.category], item, units: u });
      }
      workersWithLines.add(worker.employeeId);
      totals[l.category] = Math.round(((totals[l.category] ?? 0) + u) * 100) / 100;
    }
  }

  const rows: Row[] = [...merged.values()];
  const labelOf = (r: Row) => r.categories.map((c) => PAY_CATEGORIES[c].label).join("; ");

  // Values that would split a column, or that a spreadsheet would run as a formula, are refused
  // rather than changed: a changed name or ID would no longer match the payroll system.
  const checkText = (what: string, v: string, max?: number) => {
    if (/[\t\r\n]/.test(v)) err(`${what} "${v.replace(/[\t\r\n]+/g, " ")}" contains a tab or line break.`);
    if (FORMULA_START.test(v)) err(`${what} "${v}" starts with ${v[0]}, which spreadsheets read as a formula. Change it in ProtectorCare and the payroll system.`);
    if (max !== undefined && v.length > max) err(`${what} "${v}" is longer than the ${max} characters the import allows.`);
  };

  const base = `payroll-${format.replace(/_/g, "-")}-${period.start}-to-${period.end}`;
  const filename = `${base}.${info.extension}`;
  let content: string | null = null;

  if (format === "employment_hero") {
    // Custom timesheet upload: CSV, one entry per line; every column is assigned a column type at
    // upload (the mapping can be saved). Date + Units is one of the documented minimum combinations.
    for (const r of rows) {
      const id = (r.worker.payrollId ?? "").trim();
      if (!id) err(`${r.worker.fullName} has no Employee external ID (set it as the worker's payroll ID).`);
      else checkText(`Employee external ID of ${r.worker.fullName}`, id);
      checkText(`Pay category external ID for "${labelOf(r)}"`, r.item);
    }
    if (!errors.length) {
      // No header row: the upload has no "first row is headings" option, so a heading line would be
      // read as an entry. The columns are assigned once in Employment Hero (EH_COLUMNS, in the UI).
      const out: string[][] = [];
      for (const r of rows) {
        out.push([(r.worker.payrollId ?? "").trim(), auDate(r.date), unitsText(r.units), r.item,
          `ProtectorCare: ${labelOf(r)}`]);
      }
      content = out.map((cells) => cells.map(csvCell).join(",")).join("\r\n") + "\r\n";
    }
  } else if (format === "myob_business") {
    // Tab-separated; cell A1 holds {} and row 2 the headings; data from row 3; one line per
    // employee, date and payroll category. Units are decimal hours with at most 2 decimals.
    for (const r of rows) {
      const { first, last } = splitName(r.worker.fullName);
      const card = (r.worker.payrollId ?? "").trim();
      if (!last) err(`A worker has no name to match in MYOB.`);
      checkText(`Surname of ${r.worker.fullName}`, last, 30);
      checkText(`First name of ${r.worker.fullName}`, first, 20);
      checkText(`Payroll category for "${labelOf(r)}"`, r.item, 31);
      if (!card) err(`${r.worker.fullName} has no Employee Card ID (set it as the worker's payroll ID).`);
      else checkText(`Employee Card ID of ${r.worker.fullName}`, card, 15);
    }
    if (!errors.length) {
      const out: string[] = ["{}",
        ["Employee Co./Last Name", "Employee First Name", "Payroll Category", "Job", "Notes", "Date", "Units",
          "Employee Card ID", "Start/Stop Time"].join("\t")];
      for (const r of rows) {
        const { first, last } = splitName(r.worker.fullName);
        out.push([last, first, r.item, "", `ProtectorCare: ${labelOf(r)}`.slice(0, 255), auDate(r.date),
          unitsText(r.units), (r.worker.payrollId ?? "").trim(), ""].join("\t"));
      }
      content = out.join("\r\n") + "\r\n";
    }
  } else {
    // Xero Payroll AU has no timesheet import. This sheet is laid out like Xero's timesheet screen
    // (one line per earnings rate, an amount for each day) for entering by hand.
    for (const r of rows) checkText(`Earnings rate for "${labelOf(r)}"`, r.item);
    for (const r of rows) checkText(`Name of ${r.worker.fullName}`, r.worker.fullName);
    if (!errors.length) {
      const days: string[] = [];
      for (let d = period.start; d <= period.end; d = new Date(Date.parse(`${d}T00:00:00Z`) + 86400000).toISOString().slice(0, 10)) days.push(d);
      const outside = rows.filter((r) => r.date < period.start || r.date > period.end);
      for (const r of outside) err(`${r.worker.fullName} has hours on ${auDate(r.date)}, outside ${auDate(period.start)}-${auDate(period.end)}. Widen the period.`);
      if (!errors.length) {
        const grid = new Map<string, { name: string; item: string; byDay: Map<string, number> }>();
        for (const r of rows) {
          const key = `${r.worker.employeeId}\u0000${r.item}`;
          const g = grid.get(key) ?? { name: r.worker.fullName, item: r.item, byDay: new Map() };
          g.byDay.set(r.date, Math.round(((g.byDay.get(r.date) ?? 0) + r.units) * 100) / 100);
          grid.set(key, g);
        }
        const out: string[][] = [["Employee", "Earnings rate", ...days.map(auDate), "Total"]];
        for (const g of [...grid.values()].sort((a, b) => a.name.localeCompare(b.name) || a.item.localeCompare(b.item))) {
          const vals = days.map((d) => g.byDay.get(d) ?? 0);
          out.push([g.name, g.item, ...vals.map((v) => (v ? unitsText(v) : "")), unitsText(vals.reduce((s, v) => s + v, 0))]);
        }
        content = out.map((cells) => cells.map(csvCell).join(",")).join("\r\n") + "\r\n";
      }
    }
  }

  return {
    content: errors.length ? null : content,
    filename,
    mime: info.mime,
    lineCount: rows.length,
    workerCount: workersWithLines.size,
    totals,
    errors,
    manualItems,
  };
}

// @vitest-environment node
/**
 * Payroll export (P12). Pay data is money, so the central check here is RECONCILIATION: the SCHADS
 * category units the export writes, priced at a rate row's own multipliers, must equal what the
 * SCHADS engine pays for the same attendance (calculateSchadsPay / calculateSleepoverPayByDate /
 * brokenShiftAllowanceFor). If the engine's rules change and the export's split does not, these fail.
 */
process.env.TZ = "Australia/Sydney"; // sleepover banding uses local clock time, as in the pay run
import { describe, it, expect } from "vitest";
import {
  calculateSchadsPay, calculateSleepoverPayByDate, computeSleepoverActiveBandsByDate, getDayType,
  brokenShiftAllowanceFor, type SchadsRate,
} from "@/lib/schads-engine";
import {
  categoriseWorker, roundUnits, sleepoverBandsByDateInZone, PAY_CATEGORIES, PAY_CATEGORY_ORDER,
  type ExportAttendance, type ExportWorker, type PayLine, type CategoriseContext,
} from "@/lib/payroll-export";

const TZ = "Australia/Sydney";

const rateRow = (over: Partial<SchadsRate>): SchadsRate => ({
  id: "fixture", classification_level: 2, pay_point: 3, description: "fixture",
  stream: "sacs", employment_type: "full_time_part_time",
  base_hourly_rate: 35.12, saturday_multiplier: 1.5, sunday_multiplier: 2, public_holiday_multiplier: 2.5,
  evening_loading: 0.125, night_loading: 0.15, overtime_first_2h_multiplier: 1.5, overtime_after_2h_multiplier: 2,
  sleepover_allowance: 60.02, broken_shift_allowance: 21.81, broken_shift_allowance_2br: 28.87,
  ...over,
});
const FTPT = rateRow({});
const CASUAL_ROW = rateRow({
  employment_type: "casual", base_hourly_rate: 43.9, saturday_multiplier: 1.2, sunday_multiplier: 1.6,
  public_holiday_multiplier: 2.0, evening_loading: 0.1, night_loading: 0.12,
});
const LEVEL4 = rateRow({ classification_level: 4, pay_point: 1, base_hourly_rate: 41.07, stream: "home_care_disability" });

/** What a payroll system pays for the export's units, given the same rate row the engine used. */
function priceLines(lines: PayLine[], rate: SchadsRate, isCasual: boolean): number {
  const b = rate.base_hourly_rate;
  const cc = isCasual && rate.employment_type !== "casual" ? 0.25 : 0;
  let total = 0;
  for (const l of lines) {
    switch (l.category) {
      case "ordinary": total += l.units * b * (1 + cc); break;
      case "saturday": total += l.units * b * (rate.saturday_multiplier + cc); break;
      case "sunday": total += l.units * b * (rate.sunday_multiplier + cc); break;
      case "public_holiday": total += l.units * b * (rate.public_holiday_multiplier + cc); break;
      case "evening_loading": total += l.units * b * rate.evening_loading; break;
      case "night_loading": total += l.units * b * rate.night_loading; break;
      case "overtime_first_2h": total += l.units * b * rate.overtime_first_2h_multiplier; break;
      case "overtime_after_2h": total += l.units * b * rate.overtime_after_2h_multiplier; break;
      // The pay run's weeklyOvertimeTopUp: only the premium over the ordinary rate already paid (P14).
      case "weekly_overtime_topup": total += l.units * b * Math.max(0, rate.overtime_first_2h_multiplier - (1 + cc)); break;
      case "weekly_overtime_topup_after_2h": total += l.units * b * Math.max(0, rate.overtime_after_2h_multiplier - (1 + cc)); break;
      case "sleepover_allowance": total += l.units * rate.sleepover_allowance; break;
      case "broken_shift_1_break": total += l.units * brokenShiftAllowanceFor(rate, 1); break;
      case "broken_shift_2_breaks": total += l.units * brokenShiftAllowanceFor(rate, 2); break;
    }
  }
  return total;
}

/** Sydney offset for a date: AEDT (+11) from the first Sunday in October to the first Sunday in April. */
function sydneyOffset(date: string): string {
  const [y, m] = date.split("-").map(Number);
  // Fixtures stay clear of the changeover weekends; months 4-9 are AEST except early April / late Oct.
  return m >= 4 && m <= 9 ? "+10:00" : (y && m ? "+11:00" : "+10:00");
}
const at = (date: string, hhmm: string) => `${date}T${hhmm}:00${sydneyOffset(date)}`;
const addDays = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

function row(date: string, start: string, end: string, worked: number, over: Partial<ExportAttendance> = {}): ExportAttendance {
  const endDate = end <= start ? addDays(date, 1) : date;
  return { shiftId: null, checkIn: at(date, start), checkOut: at(endDate, end), workedHours: worked,
    isSleepover: false, isBrokenShift: false, ...over };
}

function worker(weeks: Array<{ weekStart: string; attendance: ExportAttendance[] }>, over: Partial<ExportWorker> = {}): ExportWorker {
  return { employeeId: "e1", fullName: "Sam Worker", payrollId: "W001", email: null, isCasual: false,
    weeks: weeks.map((w, i) => ({ timesheetId: `t${i}`, ...w })), ...over };
}

const ctx = (over: Partial<CategoriseContext> = {}): CategoriseContext => ({
  timeZone: TZ, holidays: [], sleepoverPeriodsByShift: new Map(), ...over,
});

const units = (lines: PayLine[], cat: string, date?: string) =>
  lines.filter((l) => l.category === cat && (!date || l.date === date)).reduce((s, l) => s + l.units, 0);

// 2026-07-06 is a Monday (AEST), 2026-07-11 Saturday, 2026-07-12 Sunday.
const MON = "2026-07-06";

describe("categoriseWorker: one engagement reconciles with calculateSchadsPay", () => {
  const cases: Array<{ name: string; rate: SchadsRate; date: string; start: string; end: string; worked: number; casual?: boolean; holidays?: string[] }> = [
    { name: "weekday day shift", rate: FTPT, date: MON, start: "09:00", end: "17:00", worked: 7.5 },
    { name: "weekday into evening with overtime", rate: FTPT, date: MON, start: "14:00", end: "22:00", worked: 8 },
    { name: "saturday overnight", rate: FTPT, date: "2026-07-11", start: "22:00", end: "06:00", worked: 8 },
    { name: "sunday short shift (minimum engagement)", rate: FTPT, date: "2026-07-12", start: "10:00", end: "11:30", worked: 1.5 },
    { name: "public holiday long shift (OT ladder)", rate: FTPT, date: "2026-07-07", start: "08:00", end: "20:00", worked: 12, holidays: ["2026-07-07"] },
    { name: "casual on a permanent row", rate: FTPT, date: MON, start: "18:00", end: "23:00", worked: 5, casual: true },
    { name: "casual award row (loading embedded)", rate: CASUAL_ROW, date: "2026-07-11", start: "07:00", end: "15:00", worked: 8, casual: true },
    { name: "unpaid break (worked < span)", rate: FTPT, date: MON, start: "09:00", end: "17:00", worked: 7 },
    { name: "start equals end (24h span)", rate: FTPT, date: MON, start: "00:00", end: "00:00", worked: 10 },
    { name: "casual quarter hour", rate: FTPT, date: MON, start: "12:00", end: "12:15", worked: 0.25, casual: true },
    { name: "early morning night band, level 4", rate: LEVEL4, date: MON, start: "00:30", end: "05:45", worked: 5.25 },
    { name: "evening overtime on sunday, level 4", rate: LEVEL4, date: "2026-07-12", start: "13:00", end: "22:36", worked: 9.6 },
    { name: "minute-precision times", rate: FTPT, date: MON, start: "17:13", end: "20:37", worked: 3.4 },
  ];
  for (const c of cases) {
    it(c.name, () => {
      const r = categoriseWorker(worker([{ weekStart: MON, attendance: [row(c.date, c.start, c.end, c.worked)] }], { isCasual: !!c.casual }),
        ctx({ holidays: c.holidays ?? [] }));
      expect(r.warnings).toEqual([]);
      const engine = calculateSchadsPay(c.rate, c.worked, getDayType(c.date, c.holidays ?? []), c.start, c.end, 7.6, false, false, !!c.casual);
      expect(priceLines(r.lines, c.rate, !!c.casual)).toBeCloseTo(engine.totalPay, 2);
      // Every exported line sits on the engagement's local check-in date.
      expect(new Set(r.lines.map((l) => l.date))).toEqual(new Set([c.date]));
    });
  }

  it("places hours in the category of the day type, never more than one hours line per engagement", () => {
    const r = categoriseWorker(worker([{ weekStart: MON, attendance: [row("2026-07-11", "09:00", "15:00", 6)] }]), ctx());
    expect(units(r.lines, "saturday")).toBeCloseTo(6, 10);
    expect(units(r.lines, "ordinary")).toBe(0);
    expect(units(r.lines, "sunday")).toBe(0);
  });

  it("splits overtime: first 2 hours, then after 2 hours, on top of 7.6 hours-line hours", () => {
    const r = categoriseWorker(worker([{ weekStart: MON, attendance: [row(MON, "06:00", "18:00", 12)] }]), ctx());
    expect(units(r.lines, "ordinary")).toBeCloseTo(7.6, 10);
    expect(units(r.lines, "overtime_first_2h")).toBeCloseTo(2, 10);
    expect(units(r.lines, "overtime_after_2h")).toBeCloseTo(2.4, 10);
  });

  it("adds the minimum-engagement shortfall to the hours line and reports it", () => {
    const r = categoriseWorker(worker([{ weekStart: MON, attendance: [row("2026-07-12", "10:00", "11:30", 1.5)] }]), ctx());
    expect(units(r.lines, "sunday")).toBeCloseTo(2, 10);
    expect(r.minEngagementTopUpHours).toBeCloseTo(0.5, 10);
    expect(r.workedHours).toBeCloseTo(1.5, 10);
  });

  it("loads only the clock span inside the evening and night bands", () => {
    const r = categoriseWorker(worker([{ weekStart: MON, attendance: [row(MON, "16:00", "20:00", 4)] }]), ctx());
    expect(units(r.lines, "ordinary")).toBeCloseTo(4, 10);
    expect(units(r.lines, "evening_loading")).toBeCloseTo(2, 10);
    expect(units(r.lines, "night_loading")).toBe(0);
  });
});

describe("categoriseWorker: dates are tenant-local", () => {
  it("prices a Monday 09:30 AEST check-in (Sunday 23:30 UTC) as Monday ordinary time", () => {
    const att: ExportAttendance = { shiftId: null, checkIn: "2026-07-05T23:30:00Z", checkOut: "2026-07-06T03:30:00Z",
      workedHours: 4, isSleepover: false, isBrokenShift: false };
    const r = categoriseWorker(worker([{ weekStart: MON, attendance: [att] }]), ctx());
    expect(r.lines.map((l) => [l.date, l.category])).toEqual([[MON, "ordinary"]]);
  });

  it("uses the public holiday list for the local date", () => {
    const r = categoriseWorker(worker([{ weekStart: MON, attendance: [row("2026-07-08", "09:00", "13:00", 4)] }]),
      ctx({ holidays: ["2026-07-08"] }));
    expect(units(r.lines, "public_holiday")).toBeCloseTo(4, 10);
    expect(units(r.lines, "ordinary")).toBe(0);
  });
});

describe("categoriseWorker: randomised reconciliation (fixed seed)", () => {
  // Small deterministic PRNG (mulberry32) so a failure is reproducible.
  const prng = (seed: number) => () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  it("2,000 single engagements price to the engine's pay within a cent", () => {
    const rnd = prng(20261223);
    const rates = [FTPT, CASUAL_ROW, LEVEL4];
    const holidays = ["2026-07-08", "2026-07-15"];
    let worst = 0;
    for (let i = 0; i < 2000; i++) {
      const date = addDays(MON, Math.floor(rnd() * 14)); // two AEST weeks, no DST change
      const startMin = Math.floor(rnd() * 96) * 15 + Math.floor(rnd() * 15);
      const spanMin = 15 + Math.floor(rnd() * (14 * 60));
      const breakMin = rnd() < 0.3 ? Math.min(spanMin - 5, Math.floor(rnd() * 60)) : 0;
      const worked = Math.round(((spanMin - breakMin) / 60) * 100) / 100;
      if (!(worked > 0)) continue;
      const startMs = Date.parse(at(date, "00:00")) + startMin * 60000;
      const endMs = startMs + spanMin * 60000;
      const rate = rates[Math.floor(rnd() * rates.length)];
      const casual = rate.employment_type === "casual" ? true : rnd() < 0.4;
      const att: ExportAttendance = { shiftId: null, checkIn: new Date(startMs).toISOString(), checkOut: new Date(endMs).toISOString(),
        workedHours: worked, isSleepover: false, isBrokenShift: false };
      const r = categoriseWorker(worker([{ weekStart: addDays(MON, date >= addDays(MON, 7) ? 7 : 0), attendance: [att] }], { isCasual: casual }),
        ctx({ holidays, weeklyOrdinaryHours: 1e9 }));
      const fmt = (ms: number) => new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(ms));
      const engine = calculateSchadsPay(rate, worked, getDayType(date, holidays), fmt(startMs), fmt(endMs), 7.6, false, false, casual);
      const diff = Math.abs(priceLines(r.lines, rate, casual) - engine.totalPay);
      worst = Math.max(worst, diff);
      if (diff > 0.006) throw new Error(`case ${i}: ${date} ${fmt(startMs)}-${fmt(endMs)} worked ${worked} casual ${casual} rate ${rate.employment_type}: export ${priceLines(r.lines, rate, casual)} engine ${engine.totalPay}`);
    }
    expect(worst).toBeLessThanOrEqual(0.006);
  });
});

describe("categoriseWorker: sleepovers", () => {
  const SAT = "2026-07-11";
  const shift = "s-sleep";
  const periods = [
    { start_ts: at(SAT, "23:15"), end_ts: at("2026-07-12", "00:45") },  // across midnight into Sunday
    { start_ts: at("2026-07-12", "03:00"), end_ts: at("2026-07-12", "03:20") },
    { start_ts: at("2026-07-12", "05:00"), end_ts: null },                 // open: never payable
  ];
  const sleepRow = (): ExportAttendance => ({ shiftId: shift, checkIn: at(SAT, "22:00"), checkOut: at("2026-07-12", "07:00"),
    workedHours: 9, isSleepover: true, isBrokenShift: false });

  for (const [name, rate, casual] of [["permanent", FTPT, false], ["casual on a permanent row", FTPT, true], ["casual award row", CASUAL_ROW, true]] as const) {
    it(`reconciles with calculateSleepoverPayByDate (${name})`, () => {
      const r = categoriseWorker(worker([{ weekStart: MON, attendance: [sleepRow()] }], { isCasual: casual }),
        ctx({ sleepoverPeriodsByShift: new Map([[shift, periods]]) }));
      const engine = calculateSleepoverPayByDate(rate, computeSleepoverActiveBandsByDate(periods), (d) => getDayType(d, []), casual);
      expect(priceLines(r.lines, rate, casual)).toBeCloseTo(engine.totalPay, 2);
      expect(units(r.lines, "sleepover_allowance", SAT)).toBe(1);
      // The piece after midnight is Sunday time; the 23:15 start is Saturday evening.
      expect(units(r.lines, "saturday", SAT)).toBeCloseTo(0.75, 2);
      expect(units(r.lines, "sunday", "2026-07-12")).toBeCloseTo(1.08, 2);
      expect(units(r.lines, "overtime_first_2h")).toBe(0);
    });
  }

  it("an undisturbed night is the allowance alone, never the attendance span", () => {
    const r = categoriseWorker(worker([{ weekStart: MON, attendance: [sleepRow()] }]), ctx());
    expect(r.lines.map((l) => [l.category, l.units])).toEqual([["sleepover_allowance", 1]]);
  });

  it("pays a sleepover only from its earliest attendance record, even when that record is in another file", () => {
    const r = categoriseWorker(worker([{ weekStart: MON, attendance: [sleepRow()] }]),
      ctx({ sleepoverPeriodsByShift: new Map([[shift, periods]]), sleepoverFirstCheckIn: new Map([[shift, at(addDays(SAT, -1), "22:00")]]) }));
    expect(r.lines).toEqual([]);
    expect(r.warnings.join(" ")).toMatch(/paid from its first attendance record/);
  });

  it("a Saturday shift ending at midnight has no loadings, as the engine prices it", () => {
    const r = categoriseWorker(worker([{ weekStart: MON, attendance: [row("2026-07-11", "16:00", "00:00", 8)] }]), ctx());
    expect(units(r.lines, "evening_loading") + units(r.lines, "night_loading")).toBe(0);
  });

  it("a weekend shift that crosses midnight keeps its loadings, as the engine prices it", () => {
    const r = categoriseWorker(worker([{ weekStart: MON, attendance: [row("2026-07-11", "22:00", "06:00", 8)] }]), ctx());
    expect(units(r.lines, "evening_loading")).toBeCloseTo(1.9, 10);
    expect(units(r.lines, "night_loading")).toBeCloseTo(5.7, 10);
  });

  it("a public holiday shift that crosses midnight has no loadings: 250% is the top rate", () => {
    const r = categoriseWorker(worker([{ weekStart: MON, attendance: [row("2026-07-07", "22:00", "06:00", 8)] }]), ctx({ holidays: ["2026-07-07"] }));
    expect(units(r.lines, "evening_loading") + units(r.lines, "night_loading")).toBe(0);
    expect(units(r.lines, "public_holiday")).toBeCloseTo(7.6, 10);
  });

  it("a second attendance row for the same sleepover shift does not pay the night twice", () => {
    const r = categoriseWorker(worker([{ weekStart: MON, attendance: [sleepRow(), sleepRow()] }]),
      ctx({ sleepoverPeriodsByShift: new Map([[shift, periods]]) }));
    expect(units(r.lines, "sleepover_allowance")).toBe(1);
    expect(units(r.lines, "saturday") + units(r.lines, "sunday")).toBeCloseTo(0.75 + 1.08, 2);
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0]).toMatch(/more than one attendance record/);
  });

  it("a sleepover is not a broken-shift engagement", () => {
    const r = categoriseWorker(worker([{ weekStart: MON, attendance: [
      row(SAT, "08:00", "10:00", 2), row(SAT, "14:00", "16:00", 2), sleepRow(),
    ] }]), ctx());
    expect(units(r.lines, "broken_shift_1_break")).toBe(1);
    expect(units(r.lines, "broken_shift_2_breaks")).toBe(0);
  });
});

describe("sleepover banding is in the organisation's timezone, not the browser's", () => {
  it("matches the engine's banding on ordinary nights when the two timezones are the same", () => {
    // Fixed-seed periods on nights with no clock change (the engine counts clock times, see below).
    let seed = 7;
    const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    for (let i = 0; i < 400; i++) {
      const base = Date.parse(i % 2 ? "2026-09-12T08:00:00Z" : "2026-07-10T08:00:00Z") + Math.floor(rnd() * 20 * 3600) * 1000;
      const periods = [0, 1, 2].map((k) => {
        const s = base + k * 3 * 3600000 + Math.floor(rnd() * 3600) * 1000;
        return { start_ts: new Date(s).toISOString(), end_ts: new Date(s + Math.floor(rnd() * 150 * 60) * 1000).toISOString() };
      });
      expect(Object.fromEntries(sleepoverBandsByDateInZone(periods, TZ))).toEqual(Object.fromEntries(computeSleepoverActiveBandsByDate(periods)));
    }
  });

  it("counts real elapsed time on the nights the clocks change", () => {
    const one = (start: string, end: string) => [...sleepoverBandsByDateInZone([{ start_ts: start, end_ts: end }], TZ).entries()];
    // Clocks go back, Sun 5 Apr 2026 03:00 AEDT -> 02:00 AEST. 02:40 AEDT to 02:10 AEST is 30 minutes.
    expect(one("2026-04-04T15:40:00Z", "2026-04-04T16:10:00Z")).toEqual([["2026-04-05", { nightHours: 0.5, eveningHours: 0, normalHours: 0, totalHours: 0.5 }]]);
    // 01:30 AEDT to 02:30 AEST is 2 hours, not 1.
    expect(one("2026-04-04T14:30:00Z", "2026-04-04T16:30:00Z")).toEqual([["2026-04-05", { nightHours: 2, eveningHours: 0, normalHours: 0, totalHours: 2 }]]);
    // Clocks go forward, Sun 4 Oct 2026 02:00 AEST -> 03:00 AEDT. 01:50 AEST to 03:10 AEDT is 20 minutes.
    expect(one("2026-10-03T15:50:00Z", "2026-10-03T16:10:00Z")).toEqual([["2026-10-04", { nightHours: 0.33, eveningHours: 0, normalHours: 0, totalHours: 0.33 }]]);
    // A night on the April change, 23:00 Sat AEDT to 07:00 Sun AEST: 9 real hours, split at midnight and 06:00.
    expect(one("2026-04-04T12:00:00Z", "2026-04-04T21:00:00Z")).toEqual([
      ["2026-04-04", { nightHours: 0, eveningHours: 1, normalHours: 0, totalHours: 1 }],
      ["2026-04-05", { nightHours: 7, eveningHours: 0, normalHours: 1, totalHours: 8 }],
    ]);
  });

  it("bands a Sydney night in Perth time for a Perth organisation, whatever the browser's timezone", () => {
    // 23:15 Sat to 00:45 Sun in Sydney (AEST, UTC+10) is 21:15 to 22:45 Sat in Perth (UTC+8).
    const periods = [{ start_ts: "2026-07-11T13:15:00Z", end_ts: "2026-07-11T14:45:00Z" }];
    const r = sleepoverBandsByDateInZone(periods, "Australia/Perth");
    expect([...r.entries()]).toEqual([["2026-07-11", { nightHours: 0, eveningHours: 1.5, normalHours: 0, totalHours: 1.5 }]]);
    const w = categoriseWorker(worker([{ weekStart: MON, attendance: [{ shiftId: "s", checkIn: "2026-07-11T12:00:00Z",
      checkOut: "2026-07-11T21:00:00Z", workedHours: 9, isSleepover: true, isBrokenShift: false }] }]),
      ctx({ timeZone: "Australia/Perth", sleepoverPeriodsByShift: new Map([["s", periods]]) }));
    expect(units(w.lines, "saturday")).toBeCloseTo(1.5, 10);
    expect(units(w.lines, "sunday")).toBe(0);
    // Saturday evening: the Saturday rate replaces the evening loading (SCHADS cl. 26.2)
    expect(units(w.lines, "evening_loading")).toBe(0);
  });
});

describe("categoriseWorker: broken shifts are one allowance per day", () => {
  it("two engagements with a gap over 60 minutes: one break", () => {
    const r = categoriseWorker(worker([{ weekStart: MON, attendance: [row(MON, "07:00", "09:00", 2), row(MON, "15:00", "18:00", 3)] }]), ctx());
    expect(units(r.lines, "broken_shift_1_break", MON)).toBe(1);
    expect(priceLines(r.lines.filter((l) => l.category === "broken_shift_1_break"), FTPT, false)).toBeCloseTo(21.81, 2);
  });
  it("three engagements: the two-break tier, once", () => {
    const r = categoriseWorker(worker([{ weekStart: MON, attendance: [
      row(MON, "07:00", "09:00", 2), row(MON, "11:00", "13:00", 2), row(MON, "16:00", "18:00", 2),
    ] }]), ctx());
    expect(units(r.lines, "broken_shift_2_breaks", MON)).toBe(1);
    expect(units(r.lines, "broken_shift_1_break")).toBe(0);
  });
  it("a gap of exactly 60 minutes is a meal break", () => {
    const r = categoriseWorker(worker([{ weekStart: MON, attendance: [row(MON, "07:00", "09:00", 2), row(MON, "10:00", "12:00", 2)] }]), ctx());
    expect(units(r.lines, "broken_shift_1_break")).toBe(0);
  });
  it("a shift flagged as broken guarantees the one-break tier", () => {
    const r = categoriseWorker(worker([{ weekStart: MON, attendance: [row(MON, "07:00", "09:00", 2, { isBrokenShift: true })] }]), ctx());
    expect(units(r.lines, "broken_shift_1_break", MON)).toBe(1);
  });
  it("engagements on different days are not one broken shift", () => {
    const r = categoriseWorker(worker([{ weekStart: MON, attendance: [row(MON, "07:00", "09:00", 2), row(addDays(MON, 1), "15:00", "18:00", 3)] }]), ctx());
    expect(units(r.lines, "broken_shift_1_break")).toBe(0);
  });
});

describe("categoriseWorker: weekly overtime top-up", () => {
  it("six 7-hour shifts (42h, no daily overtime) top up the 4 hours over 38 on the last day: 2 + 2 after", () => {
    const att = [0, 1, 2, 3, 4].map((d) => row(addDays(MON, d), "08:00", "15:00", 7)).concat([row(addDays(MON, 5), "08:00", "15:00", 7)]);
    const r = categoriseWorker(worker([{ weekStart: MON, attendance: att }]), ctx());
    expect(units(r.lines, "weekly_overtime_topup", addDays(MON, 5))).toBeCloseTo(2, 10);
    expect(units(r.lines, "weekly_overtime_topup_after_2h", addDays(MON, 5))).toBeCloseTo(2, 10);
  });
  it("daily overtime takes the week's first overtime hours before the weekly top-up does (as the pay run)", () => {
    // Monday 8.6 h (1 h daily overtime), then four 8.35 h days (0.75 h each)
    const att = [row(MON, "08:00", "16:36", 8.6)].concat([1, 2, 3, 4].map((d) => row(addDays(MON, d), "08:00", "16:21", 8.35)));
    const r = categoriseWorker(worker([{ weekStart: MON, attendance: att }]), ctx());
    // 8.6 + 4 x 8.35 = 42 h; daily OT 1 + 4 x 0.75 = 4 h, all at 150%; the week's excess 4 h is all daily OT,
    // but its ladder allows only 2 at 150%: the last 2 move to 200%, from the latest days (Fri 0.75, Thu 0.75,
    // Wed 0.5)
    expect(units(r.lines, "weekly_overtime_topup") + units(r.lines, "weekly_overtime_topup_after_2h")).toBe(0);
    expect(units(r.lines, "overtime_first_2h")).toBeCloseTo(2, 6);
    expect(units(r.lines, "overtime_after_2h")).toBeCloseTo(2, 6);
    expect(units(r.lines, "overtime_after_2h", addDays(MON, 4))).toBeCloseTo(0.75, 6);
    expect(units(r.lines, "overtime_first_2h", addDays(MON, 2))).toBeCloseTo(0.25, 6);
    expect(r.lines.some((l) => l.category === "overtime_first_2h" && l.date === addDays(MON, 4))).toBe(false);
    const att2 = [row(MON, "08:00", "16:36", 8.6)].concat([1, 2, 3, 4, 5].map((d) => row(addDays(MON, d), "08:00", "14:41", 6.68)));
    const r2 = categoriseWorker(worker([{ weekStart: MON, attendance: att2 }]), ctx());
    // 8.6 + 5 x 6.68 = 42 h; daily OT 1 h; top-up 3 h: 1 h left of the first 2, then 2 h after
    expect(units(r2.lines, "weekly_overtime_topup")).toBeCloseTo(1, 6);
    expect(units(r2.lines, "weekly_overtime_topup_after_2h")).toBeCloseTo(2, 6);
  });
  it("daily overtime already booked counts against the weekly excess", () => {
    const att = [0, 1, 2, 3, 4].map((d) => row(addDays(MON, d), "08:00", "16:00", 8)); // 40h, 2h daily OT
    const r = categoriseWorker(worker([{ weekStart: MON, attendance: att }]), ctx());
    expect(units(r.lines, "weekly_overtime_topup")).toBe(0);
    expect(units(r.lines, "overtime_first_2h")).toBeCloseTo(2, 10);
  });
  it("prices the weekly top-up as the pay run's weeklyOvertimeTopUp does: the premium only", () => {
    // payroll-engine.ts weeklyOvertimeTopUp: 4 h over 38 with no daily overtime = 2 h x 50% + 2 h x 100% of base.
    const att = [0, 1, 2, 3, 4, 5].map((d) => row(addDays(MON, d), "08:00", "15:00", 7));
    const r = categoriseWorker(worker([{ weekStart: MON, attendance: att }]), ctx());
    const topUp = r.lines.filter((l) => l.category === "weekly_overtime_topup" || l.category === "weekly_overtime_topup_after_2h");
    expect(priceLines(topUp, FTPT, false)).toBeCloseTo(2 * FTPT.base_hourly_rate * 0.5 + 2 * FTPT.base_hourly_rate * 1.0, 6);
  });
  it("tests 38 hours per local Monday-to-Sunday week, not per timesheet", () => {
    // One timesheet (UTC week) holding Mon-Sat 7h shifts and the NEXT Monday 09:00-17:00 local:
    // local week one has 42h (4h top-up); the Monday belongs to local week two (8h, no top-up).
    const att = [0, 1, 2, 3, 4, 5].map((d) => row(addDays(MON, d), "08:00", "15:00", 7)).concat([row(addDays(MON, 7), "09:00", "17:00", 8)]);
    const r = categoriseWorker(worker([{ weekStart: MON, attendance: att }]), ctx());
    expect(units(r.lines, "weekly_overtime_topup") + units(r.lines, "weekly_overtime_topup_after_2h")).toBeCloseTo(4, 10);
    expect(units(r.lines, "weekly_overtime_topup", addDays(MON, 5))).toBeCloseTo(2, 10);
  });
  it("is worked out per week, not netted across the period", () => {
    const heavy = [0, 1, 2, 3, 4, 5].map((d) => row(addDays(MON, d), "08:00", "15:00", 7)); // 42h, no OT
    const otWeek = [7, 8].map((d) => row(addDays(MON, d), "06:00", "18:00", 12));          // 24h, 8.8h daily OT
    const r = categoriseWorker(worker([{ weekStart: MON, attendance: heavy }, { weekStart: addDays(MON, 7), attendance: otWeek }]), ctx());
    expect(units(r.lines, "weekly_overtime_topup") + units(r.lines, "weekly_overtime_topup_after_2h")).toBeCloseTo(4, 10);
  });
});

describe("categoriseWorker: fail closed", () => {
  it("leaves out a row with an unreadable time and says so", () => {
    const bad: ExportAttendance = { shiftId: null, checkIn: "not a time", checkOut: at(MON, "10:00"), workedHours: 2, isSleepover: false, isBrokenShift: false };
    const r = categoriseWorker(worker([{ weekStart: MON, attendance: [bad, row(MON, "12:00", "14:00", 2)] }]), ctx());
    expect(r.warnings).toHaveLength(1);
    expect(units(r.lines, "ordinary")).toBeCloseTo(2, 10);
  });
  it("skips rows with no worked hours, as the pay run does", () => {
    const r = categoriseWorker(worker([{ weekStart: MON, attendance: [row(MON, "09:00", "10:00", 0)] }]), ctx());
    expect(r.lines).toEqual([]);
    expect(r.warnings).toEqual([]);
  });
});

describe("helpers", () => {
  it("roundUnits rounds hours to 2 decimals and counts to whole units", () => {
    expect(roundUnits("ordinary", 7.6049)).toBe(7.6);
    expect(roundUnits("evening_loading", 0.125)).toBe(0.13);
    expect(roundUnits("sleepover_allowance", 1)).toBe(1);
  });
  it("every category has a group from the brief and a unit", () => {
    for (const c of PAY_CATEGORY_ORDER) {
      expect(["ordinary", "penalty", "loading", "overtime", "allowance"]).toContain(PAY_CATEGORIES[c].group);
      expect(["hours", "each"]).toContain(PAY_CATEGORIES[c].unit);
    }
  });
});

// ─── Files ─────────────────────────────────────────────────────────────────────────────────────────
import {
  buildPayrollFile, defaultMapping, splitName, auDate, unitsText, EH_COLUMNS, PAYROLL_FORMATS, SOURCES,
  type PayItemMapping, type WorkerLines,
} from "@/lib/payroll-export";

const PERIOD = { start: MON, end: addDays(MON, 13) };

function sample(): WorkerLines[] {
  const a = worker([{ weekStart: MON, attendance: [
    row(MON, "07:00", "09:00", 2), row(MON, "15:00", "23:00", 8),          // broken shift, evening, OT
    row("2026-07-11", "09:00", "13:00", 4),                                // Saturday
  ] }], { employeeId: "e1", fullName: "Alex Mary Citizen", payrollId: "EMP-1" });
  const b = worker([{ weekStart: MON, attendance: [row("2026-07-12", "10:00", "11:00", 1)] }],
    { employeeId: "e2", fullName: "Jo Casual", payrollId: "EMP-2", isCasual: true });
  return [a, b].map((w) => ({ worker: w, lines: categoriseWorker(w, ctx()).lines }));
}

const ehMapping = (): PayItemMapping => {
  const m: PayItemMapping = {};
  for (const c of PAY_CATEGORY_ORDER) m[c] = { item: `PC-${c}`, casualItem: `PC-${c}-CAS` };
  return m;
};

describe("buildPayrollFile: Employment Hero timesheet upload", () => {
  it("writes one CSV line per worker, date and pay category, without a header row", () => {
    const r = buildPayrollFile("employment_hero", sample(), ehMapping(), PERIOD);
    expect(r.errors).toEqual([]);
    const lines = r.content!.trimEnd().split("\r\n");
    expect(lines).toHaveLength(r.lineCount);
    expect(lines[0].split(",")).toHaveLength(EH_COLUMNS.length);
    // Monday: 2h + the first 7.6h of the 8h shift are hours-line hours; 0.4h is overtime.
    expect(lines).toContain("EMP-1,06/07/2026,9.6,PC-ordinary,ProtectorCare: Ordinary hours (Mon-Fri)");
    expect(lines).toContain('EMP-1,06/07/2026,0.4,PC-overtime_first_2h,"ProtectorCare: Overtime, first 2 hours"');
    expect(lines).toContain("EMP-1,06/07/2026,1,PC-broken_shift_1_break,ProtectorCare: Broken shift allowance (1 unpaid break)");
    expect(lines).toContain("EMP-1,11/07/2026,4,PC-saturday,ProtectorCare: Saturday hours");
    // A casual's lines use the casual pay category; the 1h Sunday shift pays the 2h minimum engagement.
    expect(lines).toContain("EMP-2,12/07/2026,2,PC-sunday-CAS,ProtectorCare: Sunday hours");
    expect(r.content!.endsWith("\r\n")).toBe(true);
    expect(r.manualItems).toEqual([]);
  });

  it("refuses to write a file when a worker has no external ID", () => {
    const data = sample();
    data[1].worker.payrollId = "  ";
    const r = buildPayrollFile("employment_hero", data, ehMapping(), PERIOD);
    expect(r.content).toBeNull();
    expect(r.errors.join(" ")).toMatch(/Jo Casual has no Employee external ID/);
  });

  it("refuses to write a file when a used category has no pay category, and names it once", () => {
    const m = ehMapping();
    delete m.saturday;
    const r = buildPayrollFile("employment_hero", sample(), m, PERIOD);
    expect(r.content).toBeNull();
    expect(r.errors).toEqual(['No pay category external id is set for "Saturday hours".']);
  });

  it("has no defaults: external IDs are the organisation's own", () => {
    const r = buildPayrollFile("employment_hero", sample(), defaultMapping("employment_hero"), PERIOD);
    expect(r.content).toBeNull();
    expect(r.errors.length).toBeGreaterThan(0);
  });

  it("refuses an ID a spreadsheet would run as a formula, rather than changing it", () => {
    const data = sample();
    data[0].worker.payrollId = "=HYPERLINK(\"x\")";
    const r = buildPayrollFile("employment_hero", data, ehMapping(), PERIOD);
    expect(r.content).toBeNull();
    expect(r.errors.join(" ")).toMatch(/formula/);
  });

  it("refuses one pay item for an hours category and an allowance category", () => {
    const m = ehMapping();
    m.sleepover_allowance = { item: "PC-ordinary", casualItem: "PC-ordinary-CAS" };
    const w = worker([{ weekStart: MON, attendance: [row(MON, "09:00", "17:00", 8),
      { shiftId: "s1", checkIn: at(MON, "22:00"), checkOut: at(addDays(MON, 1), "07:00"), workedHours: 9, isSleepover: true, isBrokenShift: false }] }],
      { payrollId: "EMP-7" });
    const r = buildPayrollFile("employment_hero", [{ worker: w, lines: categoriseWorker(w, ctx()).lines }], m, PERIOD);
    expect(r.content).toBeNull();
    expect(r.errors.join(" ")).toMatch(/one counts hours and the other counts allowances/);
  });

  it("merges same-item lines into one, adding the units and naming both categories", () => {
    const m = ehMapping();
    m.evening_loading = { item: "LOADING" };
    m.night_loading = { item: "LOADING" };
    const w = worker([{ weekStart: MON, attendance: [row(MON, "20:00", "02:00", 6)] }], { payrollId: "EMP-8" });
    const r = buildPayrollFile("employment_hero", [{ worker: w, lines: categoriseWorker(w, ctx()).lines }], m, PERIOD);
    const lines = r.content!.split("\r\n").filter((l) => l.includes("LOADING"));
    expect(lines).toEqual(["EMP-8,06/07/2026,6,LOADING,ProtectorCare: Evening loading hours (18:00-24:00); Night loading hours (00:00-06:00)"]);
  });

  it("falls back to the permanent item when no casual item is set", () => {
    const m = ehMapping();
    m.sunday = { item: "SUN" };
    const r = buildPayrollFile("employment_hero", sample(), m, PERIOD);
    expect(r.content!.split("\r\n")).toContain("EMP-2,12/07/2026,2,SUN,ProtectorCare: Sunday hours");
  });
});

describe("buildPayrollFile: MYOB Business timesheet import", () => {
  it("writes {} in A1, the headings in row 2, then tab-separated lines; allowances go to the pay run by hand", () => {
    const r = buildPayrollFile("myob_business", sample(), defaultMapping("myob_business"), PERIOD);
    expect(r.errors).toEqual([]);
    expect(r.content!.endsWith("\r\n")).toBe(true);
    const lines = r.content!.slice(0, -2).split("\r\n"); // not trimEnd: the last field is empty
    expect(lines[0]).toBe("{}");
    expect(lines[1]).toBe("Employee Co./Last Name\tEmployee First Name\tPayroll Category\tJob\tNotes\tDate\tUnits\tEmployee Card ID\tStart/Stop Time");
    expect(lines).toHaveLength(2 + r.lineCount);
    expect(lines).toContain("Citizen\tAlex Mary\tOrdinary Hours\t\tProtectorCare: Ordinary hours (Mon-Fri)\t06/07/2026\t9.6\tEMP-1\t");
    for (const l of lines.slice(2)) expect(l.split("\t")).toHaveLength(9);
    // The broken-shift allowance is not in the file, but is listed.
    expect(r.content).not.toMatch(/Broken Shift/);
    expect(r.manualItems).toEqual([{ workerName: "Alex Mary Citizen", date: MON, category: "broken_shift_1_break",
      item: "Broken Shift Allowance", units: 1 }]);
    expect(r.totals.broken_shift_1_break).toBe(1);
  });

  it("refuses names and items over MYOB's field lengths instead of cutting them", () => {
    const m = defaultMapping("myob_business");
    m.ordinary = { item: "Ordinary hours paid at the base rate" }; // 36 > 31
    const r = buildPayrollFile("myob_business", sample(), m, PERIOD);
    expect(r.content).toBeNull();
    expect(r.errors.join(" ")).toMatch(/longer than the 31 characters/);
  });

  it("refuses a tab inside a value, which would shift every column after it", () => {
    const m = defaultMapping("myob_business");
    m.saturday = { item: "Sat\t150%" };
    const r = buildPayrollFile("myob_business", sample(), m, PERIOD);
    expect(r.content).toBeNull();
    expect(r.errors.join(" ")).toMatch(/tab or line break/);
  });

  it("needs an Employee Card ID for every worker in the file", () => {
    const data = sample();
    data[0].worker.payrollId = null;
    const r = buildPayrollFile("myob_business", data, defaultMapping("myob_business"), PERIOD);
    expect(r.content).toBeNull();
    expect(r.errors.join(" ")).toMatch(/Alex Mary Citizen has no Employee Card ID/);
  });
});

describe("buildPayrollFile: Xero entry sheet", () => {
  it("is marked as not an import file and grids units by earnings rate and day", () => {
    expect(PAYROLL_FORMATS.xero_entry_sheet.isImportFile).toBe(false);
    const r = buildPayrollFile("xero_entry_sheet", sample(), defaultMapping("xero_entry_sheet"), PERIOD);
    expect(r.errors).toEqual([]);
    const lines = r.content!.trimEnd().split("\r\n");
    const head = lines[0].split(",");
    expect(head[0]).toBe("Employee");
    expect(head[1]).toBe("Earnings rate");
    expect(head).toHaveLength(2 + 14 + 1);
    const ord = lines.find((l) => l.startsWith("Alex Mary Citizen,Ordinary Hours,"))!.split(",");
    expect(ord[2]).toBe("9.6");       // Mon 06/07: 2h + the first 7.6h of the 8h shift
    expect(ord[ord.length - 1]).toBe("9.6");
  });

  it("refuses hours outside the period instead of dropping them", () => {
    const r = buildPayrollFile("xero_entry_sheet", sample(), defaultMapping("xero_entry_sheet"), { start: MON, end: addDays(MON, 3) });
    expect(r.content).toBeNull();
    expect(r.errors.join(" ")).toMatch(/outside 06\/07\/2026-09\/07\/2026/);
  });
});

describe("buildPayrollFile: totals equal the categorised units, as rounded", () => {
  for (const f of ["employment_hero", "myob_business", "xero_entry_sheet"] as const) {
    it(f, () => {
      const data = sample();
      const m = f === "employment_hero" ? ehMapping() : defaultMapping(f);
      const r = buildPayrollFile(f, data, m, PERIOD);
      expect(r.errors).toEqual([]);
      for (const c of PAY_CATEGORY_ORDER) {
        const expected = data.flatMap((d) => d.lines).filter((l) => l.category === c)
          .reduce((s, l) => s + roundUnits(c, l.units), 0);
        expect(r.totals[c] ?? 0).toBeCloseTo(expected, 6);
      }
    });
  }
});

describe("file helpers", () => {
  it("splitName keeps everything before the last word as the first name", () => {
    expect(splitName("  Alex   Mary Citizen ")).toEqual({ first: "Alex Mary", last: "Citizen" });
    expect(splitName("Prince")).toEqual({ first: "", last: "Prince" });
    expect(splitName("")).toEqual({ first: "", last: "" });
  });
  it("auDate and unitsText", () => {
    expect(auDate("2026-07-06")).toBe("06/07/2026");
    expect(unitsText(7.6)).toBe("7.6");
    expect(unitsText(0.125)).toBe("0.13");
    expect(unitsText(1e-7)).toBe("0");
  });
  it("records where each format comes from", () => {
    for (const f of Object.keys(PAYROLL_FORMATS) as Array<keyof typeof PAYROLL_FORMATS>) {
      expect(SOURCES[f].length).toBeGreaterThan(0);
      for (const s of SOURCES[f]) expect(s).toMatch(/^https:\/\//);
    }
  });
});

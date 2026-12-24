// @vitest-environment node
/**
 * SCHADS server-port parity. Worker pay (shift_pay) is calculated in SQL by the _schads_* functions of
 * supabase/migrations/20260929050000_payroll_lock_server_pay.sql, a port of src/lib/schads-engine.ts.
 *
 * This suite is the TS half of the parity check: it runs every fixture through the TS engine and
 * asserts the results embedded in supabase/tests/schads_pay_parity_regression.sql are exactly what the
 * TS engine produces today. The SQL half (run in CI against a database built from migrations) feeds
 * the same fixtures to the SQL functions and compares within one cent. So a rule change on either side
 * without the other fails a suite.
 *
 * Regenerate the embedded fixtures after an intentional TS engine change:
 *   UPDATE_SCHADS_FIXTURES=1 npx vitest run src/test/schads-parity.test.ts
 * and then make the SQL port match.
 */
process.env.TZ = "Australia/Sydney"; // sleepover banding uses local clock time; the SQL passes the tenant tz
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  calculateSchadsPay, calculateSleepoverPayByDate, computeLoadingMinutes, computeSleepoverActiveBandsByDate,
  getDayType, type DayType, type SchadsRate, type SchadsPayResult, type SleepoverActiveBands,
} from "@/lib/schads-engine";

const SQL_FILE = path.resolve(__dirname, "../../supabase/tests/schads_pay_parity_regression.sql");
const BEGIN = "-- BEGIN SCHADS FIXTURES";
const END = "-- END SCHADS FIXTURES";
const TZ = "Australia/Sydney";

const baseRate = (over: Partial<SchadsRate>): SchadsRate => ({
  id: "fixture", classification_level: 2, pay_point: 3, description: "fixture",
  stream: "sacs", employment_type: "full_time_part_time",
  base_hourly_rate: 35.12, saturday_multiplier: 1.5, sunday_multiplier: 2, public_holiday_multiplier: 2.5,
  evening_loading: 0.125, night_loading: 0.15, overtime_first_2h_multiplier: 1.5, overtime_after_2h_multiplier: 2,
  sleepover_allowance: 60.02, broken_shift_allowance: 21.81, broken_shift_allowance_2br: 28.87,
  ...over,
});
const FTPT = baseRate({});
const CASUAL_ROW = baseRate({
  employment_type: "casual", base_hourly_rate: 43.9, saturday_multiplier: 1.2, sunday_multiplier: 1.6,
  public_holiday_multiplier: 2.0, evening_loading: 0.1, night_loading: 0.12,
});
const LEVEL4 = baseRate({ classification_level: 4, pay_point: 1, base_hourly_rate: 41.07, stream: "home_care_disability" });

type CalcInput = {
  name: string; rate: SchadsRate; worked: number; dayType: DayType; start: string; end: string;
  std?: number; sleepover?: boolean; broken?: boolean; casual?: boolean; casualLoading?: number; minEng?: number;
};
const CALC: CalcInput[] = [
  { name: "weekday day shift", rate: FTPT, worked: 7.5, dayType: "weekday", start: "09:00:00", end: "17:00:00" },
  { name: "weekday into evening with overtime", rate: FTPT, worked: 8, dayType: "weekday", start: "14:00:00", end: "22:00:00" },
  { name: "saturday overnight", rate: FTPT, worked: 8, dayType: "saturday", start: "22:00:00", end: "06:00:00" },
  { name: "public holiday overnight (no loadings)", rate: FTPT, worked: 8, dayType: "public_holiday", start: "22:00:00", end: "06:00:00" },
  { name: "saturday ending at midnight (no loadings)", rate: FTPT, worked: 8, dayType: "saturday", start: "16:00:00", end: "00:00:00" },
  { name: "sunday short shift (minimum engagement)", rate: FTPT, worked: 1.5, dayType: "sunday", start: "10:00:00", end: "11:30:00" },
  { name: "public holiday long shift (OT ladder)", rate: FTPT, worked: 12, dayType: "public_holiday", start: "08:00:00", end: "20:00:00" },
  { name: "casual on a permanent row (additive 25%)", rate: FTPT, worked: 5, dayType: "weekday", start: "18:00:00", end: "23:00:00", casual: true },
  { name: "casual award row (loading embedded)", rate: CASUAL_ROW, worked: 8, dayType: "saturday", start: "07:00:00", end: "15:00:00", casual: true },
  { name: "broken shift flag", rate: FTPT, worked: 4, dayType: "weekday", start: "06:00:00", end: "10:00:00", broken: true },
  { name: "unpaid break (worked < span)", rate: FTPT, worked: 7, dayType: "weekday", start: "09:00:00", end: "17:00:00" },
  { name: "start equals end (24h span)", rate: FTPT, worked: 10, dayType: "weekday", start: "00:00:00", end: "00:00:00" },
  { name: "sleepover flag on the span calc", rate: FTPT, worked: 1, dayType: "weekday", start: "22:00:00", end: "07:00:00", sleepover: true },
  { name: "casual quarter hour", rate: FTPT, worked: 0.25, dayType: "weekday", start: "12:00:00", end: "12:15:00", casual: true },
  { name: "early morning night band", rate: LEVEL4, worked: 5.25, dayType: "weekday", start: "00:30:00", end: "05:45:00" },
  { name: "evening overtime on sunday, level 4", rate: LEVEL4, worked: 9.6, dayType: "sunday", start: "13:00:00", end: "22:36:00" },
  { name: "minute-precision times", rate: FTPT, worked: 3.4, dayType: "weekday", start: "17:13:00", end: "20:37:00" },
];

type SleepInput = { name: string; rate: SchadsRate; bands: Record<string, SleepoverActiveBands>; holidays: string[]; casual?: boolean };
const SLEEP: SleepInput[] = [
  { name: "undisturbed night", rate: FTPT, bands: {}, holidays: [] },
  { name: "active across midnight saturday to sunday", rate: FTPT, holidays: [],
    bands: { "2026-09-26": { nightHours: 0, eveningHours: 0.75, normalHours: 0, totalHours: 0.75 },
             "2026-09-27": { nightHours: 1.5, eveningHours: 0, normalHours: 0, totalHours: 1.5 } } },
  { name: "night into a public holiday, casual on a permanent row", rate: FTPT, casual: true, holidays: ["2026-12-25"],
    bands: { "2026-12-24": { nightHours: 0, eveningHours: 1.17, normalHours: 0, totalHours: 1.17 },
             "2026-12-25": { nightHours: 0.33, eveningHours: 0, normalHours: 0, totalHours: 0.33 } } },
  { name: "casual award row, weekday", rate: CASUAL_ROW, casual: true, holidays: [],
    bands: { "2026-09-29": { nightHours: 2.25, eveningHours: 0, normalHours: 0.5, totalHours: 2.75 } } },
];

type Period = { start_ts: string; end_ts: string | null };
const BANDS: Array<{ name: string; periods: Period[] }> = [
  { name: "across local midnight", periods: [{ start_ts: "2026-09-26T23:15:00+10:00", end_ts: "2026-09-27T01:45:00+10:00" }] },
  { name: "open period ignored, sub-minute blip ignored, seconds truncated", periods: [
    { start_ts: "2026-09-28T02:10:40+10:00", end_ts: "2026-09-28T02:55:20+10:00" },
    { start_ts: "2026-09-28T03:00:10+10:00", end_ts: "2026-09-28T03:00:50+10:00" },
    { start_ts: "2026-09-28T04:00:00+10:00", end_ts: null }] },
  { name: "evening and night pieces", periods: [
    { start_ts: "2026-09-29T20:00:00+10:00", end_ts: "2026-09-29T21:30:00+10:00" },
    { start_ts: "2026-09-30T05:30:00+10:00", end_ts: "2026-09-30T06:30:00+10:00" }] },
  { name: "whole day piece", periods: [{ start_ts: "2026-09-30T23:30:00+10:00", end_ts: "2026-10-02T00:30:00+10:00" }] },
  { name: "DST start (wall clock minutes)", periods: [{ start_ts: "2026-10-04T01:30:00+10:00", end_ts: "2026-10-04T04:00:00+11:00" }] },
];

const DAYTYPE: Array<{ date: string; holidays: string[] }> = [
  { date: "2026-09-26", holidays: [] }, { date: "2026-09-27", holidays: [] }, { date: "2026-09-28", holidays: [] },
  { date: "2026-12-25", holidays: ["2026-12-25"] }, { date: "2026-12-26", holidays: ["2026-12-25", "2026-12-26"] },
  { date: "2027-01-01", holidays: ["2026-12-25"] },
];

const LOADING: Array<{ start: string; end: string }> = [
  { start: "09:00", end: "17:00" }, { start: "22:00", end: "06:00" }, { start: "05:30:00", end: "18:30:00" },
  { start: "00:00", end: "00:00" }, { start: "18:00", end: "24:00" }, { start: "23:59", end: "00:01" },
];

const PAY_KEYS: Array<keyof SchadsPayResult> = [
  "baseRate", "effectiveRate", "penaltyMultiplier", "penaltyType", "normalHours", "overtimeHours",
  "loadingAmount", "overtimeAmount", "allowanceAmount", "basePay", "totalPay", "schadsLevel",
  "paidHours", "minEngagementTopUpHours", "minEngagementTopUpAmount",
];
const r6 = (n: number) => Math.round(n * 1e6) / 1e6;
const pick = (res: SchadsPayResult) =>
  Object.fromEntries(PAY_KEYS.map((k) => [k, typeof res[k] === "number" ? r6(res[k] as number) : res[k]]));
const rateJson = (r: SchadsRate) => {
  const { id: _id, description: _d, ...rest } = r;
  return rest;
};

function buildFixtures() {
  return {
    tz: TZ,
    calc: CALC.map((c) => ({
      name: c.name, rate: rateJson(c.rate), worked: c.worked, dayType: c.dayType, start: c.start, end: c.end,
      std: c.std ?? 7.6, sleepover: !!c.sleepover, broken: !!c.broken, casual: !!c.casual,
      casualLoading: c.casualLoading ?? 0.25, minEng: c.minEng ?? 2,
      expected: pick(calculateSchadsPay(c.rate, c.worked, c.dayType, c.start, c.end, c.std ?? 7.6,
        !!c.sleepover, !!c.broken, !!c.casual, c.casualLoading ?? 0.25, c.minEng ?? 2)),
    })),
    sleepover: SLEEP.map((s) => ({
      name: s.name, rate: rateJson(s.rate), bands: s.bands, holidays: s.holidays, casual: !!s.casual,
      expected: pick(calculateSleepoverPayByDate(s.rate, new Map(Object.entries(s.bands)),
        (d) => getDayType(d, s.holidays), !!s.casual)),
    })),
    bands: BANDS.map((b) => ({
      name: b.name, periods: b.periods,
      expected: Object.fromEntries([...computeSleepoverActiveBandsByDate(b.periods).entries()].sort(([a], [z]) => a.localeCompare(z))),
    })),
    dayType: DAYTYPE.map((d) => ({ ...d, expected: getDayType(d.date, d.holidays) })),
    loading: LOADING.map((l) => ({ ...l, expected: computeLoadingMinutes(l.start, l.end) })),
  };
}

function readEmbedded(sql: string): unknown {
  const a = sql.indexOf(BEGIN);
  const b = sql.indexOf(END);
  if (a < 0 || b < a) throw new Error(`fixture markers not found in ${SQL_FILE}`);
  const block = sql.slice(a + BEGIN.length, b).trim();
  const m = block.match(/^\$fx\$([\s\S]*)\$fx\$$/);
  if (!m) throw new Error("fixture block must be a single $fx$...$fx$ literal");
  return JSON.parse(m[1]);
}

describe("SCHADS SQL port parity fixtures", () => {
  it("the fixtures embedded in the SQL regression are exactly what the TS engine computes", () => {
    const fixtures = buildFixtures();
    const sql = fs.readFileSync(SQL_FILE, "utf8");
    if (process.env.UPDATE_SCHADS_FIXTURES === "1") {
      const a = sql.indexOf(BEGIN);
      const b = sql.indexOf(END);
      const next = sql.slice(0, a + BEGIN.length) + "\n$fx$" + JSON.stringify(fixtures, null, 1) + "$fx$\n" + sql.slice(b);
      fs.writeFileSync(SQL_FILE, next);
    }
    expect(readEmbedded(fs.readFileSync(SQL_FILE, "utf8"))).toEqual(JSON.parse(JSON.stringify(fixtures)));
  });

  it("covers every pay path the server prices", () => {
    const f = buildFixtures();
    expect(f.calc.some((c) => Number(c.expected.minEngagementTopUpHours) > 0)).toBe(true);
    expect(f.calc.some((c) => Number(c.expected.overtimeHours) > 2)).toBe(true);
    expect(f.calc.some((c) => c.rate.employment_type === "casual")).toBe(true);
    expect(f.calc.some((c) => c.broken)).toBe(true);
    expect(f.sleepover.some((s) => s.expected.totalPay === s.rate.sleepover_allowance)).toBe(true);
    expect(f.dayType.map((d) => d.expected)).toEqual(
      ["saturday", "sunday", "weekday", "public_holiday", "public_holiday", "weekday"]);
  });
});

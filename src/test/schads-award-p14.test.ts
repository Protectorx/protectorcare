// @vitest-environment node
/**
 * P14: four suspected pay engine errors, checked against the SCHADS award (MA000100, consolidated to 1 Dec 2026,
 * PR814259; cl. 25, 28, 29 as varied by PR798459 from 1 Jun 2026) and fixed where the award is clear. Amounts use
 * the Level 2.1 permanent disability rate $36.22/h and the $62.87 sleepover allowance (src/lib/rates-engine.ts,
 * recorded there as verified against the FWO pay guide of 1 Sep 2026).
 *
 *   1. Weekend and public holiday rates replace the evening/night shift loadings (cl. 26.2, cl. 34.2).
 *   2. Hours over 38 in a week are paid the overtime rate IN PLACE of the ordinary rate (cl. 28.1): only the premium
 *      is added, per week (it used to add the full 150% on top: 250% in all).
 *   3. One sleepover is paid once, however many attendance records it has (cl. 25.7(d): "for each night").
 *   4. The pay period, like the timesheet week, is the organisation's own days (local midnight), not UTC days.
 */
process.env.TZ = "Australia/Sydney";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { calculateSchadsPay, calculateSleepoverPay, calculateSleepoverPayByDate, getDayType, type SchadsRate } from "@/lib/schads-engine";
import { RATES } from "@/lib/rates-engine";

const L21: SchadsRate = {
  id: "l21", classification_level: 2, pay_point: 1, description: "SACS L2.1", stream: "sacs", employment_type: "full_time_part_time",
  base_hourly_rate: RATES.schads.base["L2.1"], saturday_multiplier: 1.5, sunday_multiplier: 2, public_holiday_multiplier: 2.5,
  evening_loading: 0.125, night_loading: 0.15, overtime_first_2h_multiplier: 1.5, overtime_after_2h_multiplier: 2,
  sleepover_allowance: RATES.schads.sleepoverAllowance, broken_shift_allowance: 21.81, broken_shift_allowance_2br: 28.87,
};

describe("the award figures the tests rest on", () => {
  it("Level 2.1 permanent $36.22/h and the sleepover allowance $62.87 (FWO pay guide 1 Sep 2026)", () => {
    expect(L21.base_hourly_rate).toBe(36.22);
    expect(L21.sleepover_allowance).toBe(62.87);
  });
});

describe("1. weekend and public holiday rates replace the shift loadings (cl. 26.2, 34.2)", () => {
  it("Saturday 14:00-22:00 pays 150% with no evening loading: $434.64 (was $451.84)", () => {
    const r = calculateSchadsPay(L21, 8, "saturday", "14:00", "22:00", 7.6, false, false, false);
    expect(r.loadingAmount).toBe(0);
    // 7.6 h x 36.22 x 1.5 = 412.908, plus 0.4 h overtime x 36.22 x 1.5 = 21.732
    expect(r.totalPay).toBe(434.64);
  });
  it("the same weekday shift still carries its evening loading: $314.21", () => {
    const r = calculateSchadsPay(L21, 8, "weekday", "14:00", "22:00", 7.6, false, false, false);
    // 7.6 x 36.22 = 275.272; evening 4 h x 7.6/8 x 36.22 x 12.5% = 17.2045; overtime 21.732
    expect(r.totalPay).toBe(314.21);
  });
  it("Sunday 18:00-23:00 pays 200% with no evening loading: $362.20", () => {
    expect(calculateSchadsPay(L21, 5, "sunday", "18:00", "23:00", 7.6, false, false, false).totalPay).toBe(362.2);
  });
  it("a public holiday night 22:00-06:00 pays 250% with no evening or night loading", () => {
    const r = calculateSchadsPay(L21, 8, "public_holiday", "22:00", "06:00", 7.6, false, false, false);
    expect(r.loadingAmount).toBe(0);
    // 7.6 x 36.22 x 2.5 = 688.18, plus 0.4 h overtime at the engine's 150% (a separate owner question)
    expect(r.totalPay).toBe(709.91);
  });
  it("a Saturday shift ending at midnight has no loadings: it has no Sunday hours", () => {
    // 7.6 x 36.22 x 1.5 = 412.908 + OT 0.4 h at 150% = 21.732 -> 434.64, as Saturday 14:00-22:00
    expect(calculateSchadsPay(L21, 8, "saturday", "16:00", "00:00", 7.6, false, false, false).totalPay).toBe(434.64);
  });
  it("a Sunday-night shift into Monday keeps its loadings, as before", () => {
    // evening 1.9 h x 36.22 x 12.5% = 8.602; night 5.7 h x 36.22 x 15% = 30.968
    expect(calculateSchadsPay(L21, 8, "sunday", "22:00", "06:00", 7.6, false, false, false).loadingAmount).toBeCloseTo(39.57, 2);
  });
  it("a Saturday-night shift into Sunday keeps its loadings: $474.21, as before (its Sunday hours are already below the Sunday rate)", () => {
    // 7.6 x 36.22 x 1.5 = 412.908; evening 1.9 h x 36.22 x 12.5% = 8.602; night 5.7 h x 36.22 x 15% = 30.968; OT 21.732
    expect(calculateSchadsPay(L21, 8, "saturday", "22:00", "06:00", 7.6, false, false, false).totalPay).toBe(474.21);
  });
  it("a casual on a permanent row: Saturday 175% and still no loading", () => {
    // 4 h x 36.22 x (1.5 + 0.25) = 253.54
    expect(calculateSchadsPay(L21, 4, "saturday", "18:00", "22:00", 7.6, false, false, true).totalPay).toBe(253.54);
  });
  it("sleepover active time on Saturday evening and Sunday morning takes the day rates only: $157.95 (was $165.42)", () => {
    const bands = new Map([
      ["2026-07-11", { nightHours: 0, eveningHours: 0.75, normalHours: 0, totalHours: 0.75 }],
      ["2026-07-12", { nightHours: 0.75, eveningHours: 0, normalHours: 0, totalHours: 0.75 }],
    ]);
    const r = calculateSleepoverPayByDate(L21, bands, (d) => getDayType(d, []), false);
    // 0.75 x 36.22 x 1.5 + 0.75 x 36.22 x 2 + 62.87
    expect(r.loadingAmount).toBe(0);
    expect(r.totalPay).toBe(157.95);
  });
  it("the single-day sleepover price: a Saturday night takes 150% only ($171.53), a weekday keeps its loadings ($145.27)", () => {
    const bands = { nightHours: 1, eveningHours: 1, normalHours: 0, totalHours: 2 };
    // 2 x 36.22 x 1.5 + 62.87
    expect(calculateSleepoverPay(L21, bands, "saturday", false).totalPay).toBe(171.53);
    // 2 x 36.22 + 1 x 36.22 x 15% + 1 x 36.22 x 12.5% + 62.87 = 145.2705
    expect(calculateSleepoverPay(L21, bands, "weekday", false).totalPay).toBe(145.27);
  });
  it("a weekday sleepover keeps its night loading", () => {
    const bands = new Map([["2026-07-08", { nightHours: 1, eveningHours: 0, normalHours: 0, totalHours: 1 }]]);
    // 1 x 36.22 + 1 x 36.22 x 15% + 62.87 = 104.523
    expect(calculateSleepoverPayByDate(L21, bands, (d) => getDayType(d, []), false).totalPay).toBe(104.52);
  });
});

describe("2. weeklyOvertimeTopUp: the overtime premium only, per week (cl. 28.1)", () => {
  it("2 hours over 38 already paid at ordinary time get 50% more: $36.22 (was $108.66)", async () => {
    const { weeklyOvertimeTopUp } = await import("@/lib/payroll-engine");
    expect(weeklyOvertimeTopUp({ "2026-W28": 40 }, {}, L21, false)).toEqual([{ week: "2026-W28", missing: 2, retiered: 0, amount: 36.22 }]);
  });
  it("past the first 2 hours the premium is 100%: 4 hours over 38 = $108.66 (was $217.32)", async () => {
    const { weeklyOvertimeTopUp } = await import("@/lib/payroll-engine");
    // 2 x 36.22 x 0.5 + 2 x 36.22 x 1.0
    expect(weeklyOvertimeTopUp({ "2026-W28": 42 }, {}, L21, false)[0].amount).toBe(108.66);
  });
  it("daily overtime already booked in the week is not paid again", async () => {
    const { weeklyOvertimeTopUp } = await import("@/lib/payroll-engine");
    expect(weeklyOvertimeTopUp({ "2026-W28": 40 }, { "2026-W28": { first: 2, after: 0 } }, L21, false)).toEqual([]);
    // 42 h with 1 h of daily overtime: 3 h more. Daily overtime took 1 of the week's first 2 overtime hours, so
    // 1 h at 50% and 2 h at 100% = 18.11 + 72.44 (cl. 28.1(b): one overtime pool for the week)
    expect(weeklyOvertimeTopUp({ "2026-W28": 42 }, { "2026-W28": { first: 1, after: 0 } }, L21, false)[0])
      .toEqual({ week: "2026-W28", missing: 3, retiered: 0, amount: 90.55 });
  });
  it("two shifts that each paid 2 h at 150%: the week's ladder allows only 2, so 2 h more are raised to 200%", async () => {
    const { weeklyOvertimeTopUp } = await import("@/lib/payroll-engine");
    // 44 h, daily overtime 4 h all at 150%: 2 h over 38 still ordinary -> 2 x 36.22 x 1.0 = 72.44; and of the 4
    // daily hours at 150% only 2 fit the week's first 2, so 2 x 36.22 x (2.0 - 1.5) = 36.22. Total 108.66.
    expect(weeklyOvertimeTopUp({ "2026-W28": 44 }, { "2026-W28": { first: 4, after: 0 } }, L21, false))
      .toEqual([{ week: "2026-W28", missing: 2, retiered: 2, amount: 108.66 }]);
    // No hours left at ordinary, but 3 time-and-a-half hours beyond the week's first 2: 3 x 18.11 = 54.33
    expect(weeklyOvertimeTopUp({ "2026-W28": 43 }, { "2026-W28": { first: 5, after: 0 } }, L21, false))
      .toEqual([{ week: "2026-W28", missing: 0, retiered: 3, amount: 54.33 }]);
    // Never takes daily overtime back: 5 h at 150% in a 40-hour week is more than the week's ladder
    expect(weeklyOvertimeTopUp({ "2026-W28": 40 }, { "2026-W28": { first: 5, after: 0 } }, L21, false)).toEqual([]);
  });
  it("is worked out week by week, never netted across the pay period", async () => {
    const { weeklyOvertimeTopUp } = await import("@/lib/payroll-engine");
    const r = weeklyOvertimeTopUp({ "2026-W28": 40, "2026-W29": 30 }, { "2026-W29": { first: 2, after: 1 } }, L21, false);
    expect(r).toEqual([{ week: "2026-W28", missing: 2, retiered: 0, amount: 36.22 }]);
  });
  it("a casual on a permanent row already had 125%: the premium to 150% is 25%", async () => {
    const { weeklyOvertimeTopUp } = await import("@/lib/payroll-engine");
    // 2 x 36.22 x (1.5 - 1.25) = 18.11
    expect(weeklyOvertimeTopUp({ "2026-W28": 40 }, {}, L21, true)[0].amount).toBe(18.11);
  });
  it("a casual award row (loading in the base, overtime 1.40 of it): the premium is 40% of the casual base", async () => {
    const { weeklyOvertimeTopUp } = await import("@/lib/payroll-engine");
    const casual: SchadsRate = { ...L21, employment_type: "casual", base_hourly_rate: 45.28, overtime_first_2h_multiplier: 1.4, overtime_after_2h_multiplier: 1.8 };
    // 2 x 45.28 x 0.40 = 36.224
    expect(weeklyOvertimeTopUp({ "2026-W28": 40 }, {}, casual, true)[0].amount).toBe(36.22);
  });
});

describe("4. localMidnightMs: the instant a local day begins", () => {
  it("is local midnight on ordinary days, in each Australian zone", async () => {
    const { localMidnightMs } = await import("@/lib/payroll-export");
    expect(new Date(localMidnightMs("2026-07-06", "Australia/Sydney")).toISOString()).toBe("2026-07-05T14:00:00.000Z");
    expect(new Date(localMidnightMs("2026-07-06", "Australia/Perth")).toISOString()).toBe("2026-07-05T16:00:00.000Z");
    expect(new Date(localMidnightMs("2026-12-24", "Australia/Adelaide")).toISOString()).toBe("2026-12-23T13:30:00.000Z");
  });
  it("is right on the days the clocks change (they change at 02:00/03:00, after midnight)", async () => {
    const { localMidnightMs } = await import("@/lib/payroll-export");
    // Sun 4 Oct 2026 begins on AEST (+10); the clocks go forward at 02:00.
    expect(new Date(localMidnightMs("2026-10-04", "Australia/Sydney")).toISOString()).toBe("2026-10-03T14:00:00.000Z");
    // Sun 5 Apr 2026 begins on AEDT (+11); the clocks go back at 03:00.
    expect(new Date(localMidnightMs("2026-04-05", "Australia/Sydney")).toISOString()).toBe("2026-04-04T13:00:00.000Z");
  });
});

// ─── The pay run itself (dry run) ─────────────────────────────────────────────────────────────────

type Call = { prop: string; args: unknown[] };
const st = vi.hoisted(() => ({
  attendance: [] as Record<string, unknown>[],
  sleepover: [] as Record<string, unknown>[],
  sleepAll: [] as Record<string, unknown>[],
  earlierRuns: [] as Record<string, unknown>[],
  calls: {} as Record<string, Call[][]>,
}));

vi.mock("@/integrations/supabase/client", () => {
  const respond = (table: string, calls: Call[], single: boolean) => {
    const rate = {
      id: "l21", classification_level: 2, pay_point: 1, description: "SACS L2.1", stream: "sacs", employment_type: "full_time_part_time",
      base_hourly_rate: 36.22, saturday_multiplier: 1.5, sunday_multiplier: 2, public_holiday_multiplier: 2.5, evening_loading: 0.125,
      night_loading: 0.15, overtime_first_2h_multiplier: 1.5, overtime_after_2h_multiplier: 2, sleepover_allowance: 62.87,
      broken_shift_allowance: 21.81, broken_shift_allowance_2br: 28.87, is_active: true,
    };
    const range = calls.find((c) => c.prop === "range")?.args as [number, number] | undefined;
    const page = (rows: unknown[]) => (range && range[0] > 0 ? [] : rows);
    switch (table) {
      case "tenants": return { data: { timezone: "Australia/Sydney" }, error: null };
      case "schads_pay_rates": return { data: single ? rate : [rate], error: null };
      case "client_attendance":
        // the all-time look-up of a sleepover shift's records (filtered by shift, not by period)
        if (calls.some((c) => c.prop === "in" && c.args[0] === "shift_id")) return { data: st.sleepAll.length ? st.sleepAll : st.attendance, error: null };
        return { data: page(st.attendance), error: null };
      case "payroll_runs":
        if (calls.some((c) => c.prop === "select" && String(c.args[0]).includes("covered_to"))) return { data: st.earlierRuns, error: null };
        return { data: single ? null : [], error: null };
      case "sleepover_periods": return { data: st.sleepover, error: null };
      case "employees":
        if (calls.some((c) => c.prop === "not")) return { data: [], error: null }; // subcontractor check
        return { data: [{ id: "emp-1", voluntary_super_pct: 0 }], error: null };
      default: return { data: single ? null : page([]), error: null };
    }
  };
  const builder = (table: string) => {
    const calls: Call[] = [];
    (st.calls[table] ??= []).push(calls);
    let single = false;
    const p: unknown = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve(respond(table, calls, single)).then(res, rej);
        return (...args: unknown[]) => {
          calls.push({ prop: String(prop), args });
          if (prop === "single" || prop === "maybeSingle") single = true;
          return p;
        };
      },
    });
    return p;
  };
  return {
    supabase: {
      from: (t: string) => builder(t),
      rpc: vi.fn(async () => ({ data: [], error: null })),
      functions: { invoke: vi.fn() },
      auth: { onAuthStateChange: vi.fn(), getUser: vi.fn(async () => ({ data: { user: null } })), getSession: vi.fn(async () => ({ data: { session: null } })) },
    },
  };
});
vi.mock("@/lib/event-bus", () => ({ emitEvent: vi.fn(async () => undefined) }));
vi.mock("@/lib/audit-log", () => ({ logAuditAction: vi.fn() }));
vi.mock("@/lib/workflow-trigger", () => ({ triggerWorkflow: vi.fn() }));

const emp = { full_name: "Ann Worker", schads_level: 2, schads_pay_point: 1, schads_employment_type: "full_time_part_time" };
/** A care attendance row at Sydney local times (AEST, +10:00, in July). */
const row = (date: string, from: string, to: string, hours: number, over: Record<string, unknown> = {}) => ({
  employee_id: "emp-1", shift_id: null, check_in: new Date(`${date}T${from}:00+10:00`).toISOString(),
  check_out: new Date(`${date}T${to}:00+10:00`).toISOString(), worked_hours: hours, is_demo_data: false,
  client_shifts: { is_sleepover: false, is_broken_shift: false }, employees: emp, ...over,
});

beforeEach(() => { st.attendance = []; st.sleepover = []; st.sleepAll = []; st.earlierRuns = []; st.calls = {}; });

describe("the pay run (dry run) with the fixes", () => {
  it("2. Mon-Fri, two 4-hour shifts a day (40 h, no daily overtime): $1,485.02, the award amount (was $1,557.46)", async () => {
    const { generateSchadsPayrollRun } = await import("@/lib/payroll-engine");
    for (const d of ["2026-07-06", "2026-07-07", "2026-07-08", "2026-07-09", "2026-07-10"]) {
      st.attendance.push(row(d, "07:00", "11:00", 4), row(d, "11:30", "15:30", 4));
    }
    const r = await generateSchadsPayrollRun("t", "u", "2026-07-06", "2026-07-12", { allowLegacyRates: true, dryRun: true });
    const e = r.entries[0];
    // 38 h x 36.22 + 2 h x 36.22 x 150% = 1376.36 + 108.66
    expect(e.grossPay).toBe(1485.02);
    const shifts = (e.breakdownJson.shifts as Array<Record<string, unknown>>);
    expect(shifts.filter((s) => s.adjustment === "weekly_38h_ot_topup")).toEqual([
      { adjustment: "weekly_38h_ot_topup", week: "2026-W28", missing_ot_hours: 2, topup_amount: 36.22 },
    ]);
  });

  it("2. daily overtime earlier in the week counts against the weekly excess: $1,629.90, the award amount", async () => {
    const { generateSchadsPayrollRun } = await import("@/lib/payroll-engine");
    // Monday 10 h (2.4 h daily overtime), then two 4-hour shifts Tuesday to Friday: 42 h in the week.
    st.attendance.push(row("2026-07-06", "07:00", "17:00", 10));
    for (const d of ["2026-07-07", "2026-07-08", "2026-07-09", "2026-07-10"]) {
      st.attendance.push(row(d, "07:00", "11:00", 4), row(d, "11:30", "15:30", 4));
    }
    const r = await generateSchadsPayrollRun("t", "u", "2026-07-06", "2026-07-12", { allowLegacyRates: true, dryRun: true });
    const e = r.entries[0];
    // Monday 7.6 x 36.22 + 2 x 36.22 x 1.5 + 0.4 x 36.22 x 2 = 412.908; the rest 32 x 36.22 = 1159.04;
    // weekly: 4 h over 38 less 2.4 h already overtime = 1.6 h, and daily overtime already used the week's first
    // 2 overtime hours, so all 1.6 h at 100% = 57.952. Award: 38 + 2 x 1.5 + 2 x 2 = 45 x 36.22 = 1629.90.
    expect((e.breakdownJson.shifts as Array<Record<string, unknown>>).filter((s) => s.adjustment === "weekly_38h_ot_topup"))
      .toEqual([{ adjustment: "weekly_38h_ot_topup", week: "2026-W28", missing_ot_hours: 1.6, topup_amount: 57.95 }]);
    expect(e.grossPay).toBe(1629.9);
  });

  it("2. two 9.6-hour days in a 44-hour week: the week's overtime ladder (2 h at 150%, 4 h at 200%), $1,774.77 to the cent per shift", async () => {
    const { generateSchadsPayrollRun } = await import("@/lib/payroll-engine");
    st.attendance.push(row("2026-07-06", "07:00", "16:36", 9.6), row("2026-07-07", "07:00", "16:36", 9.6));
    for (const d of ["2026-07-08", "2026-07-09", "2026-07-10"]) st.attendance.push(row(d, "07:00", "14:36", 7.6));
    st.attendance.push(row("2026-07-10", "15:00", "17:00", 2)); // a 24-minute break: not a broken shift
    const r = await generateSchadsPayrollRun("t", "u", "2026-07-06", "2026-07-12", { allowLegacyRates: true, dryRun: true });
    const e = r.entries[0];
    // Days: 40 h ordinary + 4 h daily overtime at 150% = 46 x 36.22. Week: 6 h over 38, 2 of them at 150% and 4
    // at 200% = 38 + 3 + 8 = 49 x 36.22 = 1774.78 (round 1 paid 48 x 36.22). Each shift is paid to the cent, and
    // a 7.6-hour day is 275.272 -> 275.27, so the five shifts at 7.6 h ordinary come to 1 cent less: 1774.77.
    expect((e.breakdownJson.shifts as Array<Record<string, unknown>>).filter((s) => s.adjustment === "weekly_38h_ot_topup"))
      .toEqual([{ adjustment: "weekly_38h_ot_topup", week: "2026-W28", missing_ot_hours: 2, retiered_ot_hours: 2, topup_amount: 108.66 }]);
    expect(e.grossPay).toBe(1774.77);
  });

  it("3. a sleepover shift with two attendance records pays one allowance: $62.87 (was $125.74)", async () => {
    const { generateSchadsPayrollRun } = await import("@/lib/payroll-engine");
    const sleep = { shift_id: "sl-1", client_shifts: { is_sleepover: true, is_broken_shift: false } };
    st.attendance.push(row("2026-07-08", "22:00", "23:59", 2, sleep), { ...row("2026-07-09", "00:00", "07:00", 7, sleep) });
    const r = await generateSchadsPayrollRun("t", "u", "2026-07-06", "2026-07-12", { allowLegacyRates: true, dryRun: true });
    expect(r.entries[0].grossPay).toBe(62.87);
    expect((r.entries[0].breakdownJson.duplicate_sleepover_records as unknown[]).length).toBe(1);
  });

  it("3. two records of one sleepover with the same check-in (entered twice) still pay one allowance", async () => {
    const { generateSchadsPayrollRun } = await import("@/lib/payroll-engine");
    const sleep = { shift_id: "sl-3", client_shifts: { is_sleepover: true, is_broken_shift: false } };
    st.attendance.push(row("2026-07-08", "22:00", "23:59", 2, sleep), row("2026-07-08", "22:00", "23:59", 2, sleep));
    const r = await generateSchadsPayrollRun("t", "u", "2026-07-06", "2026-07-12", { allowLegacyRates: true, dryRun: true });
    expect(r.entries[0].grossPay).toBe(62.87);
    expect((r.entries[0].breakdownJson.duplicate_sleepover_records as unknown[]).length).toBe(1);
  });

  it("3. a mistaken 0-hour record before the real one does not stop the night being paid", async () => {
    const { generateSchadsPayrollRun } = await import("@/lib/payroll-engine");
    const sleep = { shift_id: "sl-4", client_shifts: { is_sleepover: true, is_broken_shift: false } };
    const tap = row("2026-07-08", "21:58", "21:58", 0, sleep);   // checked in and out by mistake
    const real = row("2026-07-08", "21:59", "23:59", 2, sleep);
    st.attendance.push(tap, real);
    st.sleepAll.push(tap, real, { ...row("2026-07-08", "21:57", "21:57", 3, sleep), check_out: null },   // still open
      { ...row("2026-07-08", "21:56", "22:56", 1, sleep), is_demo_data: true });                        // demo data
    const r = await generateSchadsPayrollRun("t", "u", "2026-07-06", "2026-07-12", { allowLegacyRates: true, dryRun: true });
    expect(r.entries[0].grossPay).toBe(62.87);
    expect(r.entries[0].breakdownJson.duplicate_sleepover_records).toBeUndefined();
  });

  it("3. a sleepover whose first record fell in the previous period is not paid again in this one", async () => {
    const { generateSchadsPayrollRun } = await import("@/lib/payroll-engine");
    const sleep = { shift_id: "sl-2", client_shifts: { is_sleepover: true, is_broken_shift: false } };
    const first = row("2026-07-05", "22:00", "23:59", 2, sleep);   // Sunday: the previous period
    const second = row("2026-07-06", "00:00", "07:00", 7, sleep);  // Monday: this period
    st.attendance.push(second);
    st.sleepAll.push(first, second);
    const r = await generateSchadsPayrollRun("t", "u", "2026-07-06", "2026-07-12", { allowLegacyRates: true, dryRun: true });
    expect(r.entries[0].grossPay).toBe(0);
    expect((r.entries[0].breakdownJson.duplicate_sleepover_records as unknown[]).length).toBe(1);
  });

  it("4. the first run after the change starts where an old-rule run ended (no Monday shift paid twice)", async () => {
    const { generateSchadsPayrollRun } = await import("@/lib/payroll-engine");
    st.attendance.push(row("2026-07-06", "11:00", "15:00", 4));
    st.earlierRuns.push({ period_end: "2026-07-05", covered_to: null }); // made before covered_to existed
    await generateSchadsPayrollRun("t", "u", "2026-07-06", "2026-07-12", { allowLegacyRates: true, dryRun: true });
    const calls = st.calls.client_attendance[0];
    // The old run covered up to 2026-07-05 23:59:59 UTC (Monday 09:59:59 in Sydney): this run starts after it.
    expect(calls.find((c) => c.prop === "gte" && c.args[0] === "check_in")?.args[1]).toBe("2026-07-06T00:00:00.000Z");
  });

  it("4. a run records the instants it covered (local midnight to local midnight), for the next run to start from", async () => {
    const { generateSchadsPayrollRun } = await import("@/lib/payroll-engine");
    st.attendance.push(row("2026-07-06", "11:00", "15:00", 4));
    // Not a dry run: the fake returns no run row, so it stops right after the insert, which is all this needs.
    await generateSchadsPayrollRun("t", "u", "2026-07-06", "2026-07-12", { allowLegacyRates: true }).catch(() => undefined);
    const ins = st.calls.payroll_runs.flat().find((c) => c.prop === "insert")?.args[0];
    expect(ins).toMatchObject({ covered_from: "2026-07-05T14:00:00.000Z", covered_to: "2026-07-12T14:00:00.000Z" });
  });

  it("4. after a run that recorded its window, the next starts exactly at its end", async () => {
    const { generateSchadsPayrollRun } = await import("@/lib/payroll-engine");
    st.attendance.push(row("2026-07-06", "11:00", "15:00", 4));
    st.earlierRuns.push({ period_end: "2026-07-05", covered_to: "2026-07-05T14:00:00.000Z" });
    await generateSchadsPayrollRun("t", "u", "2026-07-06", "2026-07-12", { allowLegacyRates: true, dryRun: true });
    expect(st.calls.client_attendance[0].find((c) => c.prop === "gte" && c.args[0] === "check_in")?.args[1]).toBe("2026-07-05T14:00:00.000Z");
  });

  it("1. a Saturday 14:00-22:00 shift in the pay run: $434.64, no evening loading", async () => {
    const { generateSchadsPayrollRun } = await import("@/lib/payroll-engine");
    st.attendance.push(row("2026-07-11", "14:00", "22:00", 8));
    const r = await generateSchadsPayrollRun("t", "u", "2026-07-06", "2026-07-12", { allowLegacyRates: true, dryRun: true });
    expect(r.entries[0].grossPay).toBe(434.64);
  });

  it("4. the period is the organisation's own days: local midnight to local midnight, in UTC", async () => {
    const { generateSchadsPayrollRun } = await import("@/lib/payroll-engine");
    st.attendance.push(row("2026-07-06", "07:00", "11:00", 4));
    await generateSchadsPayrollRun("t", "u", "2026-07-06", "2026-07-12", { allowLegacyRates: true, dryRun: true });
    for (const table of ["client_attendance", "attendances"]) {
      const calls = st.calls[table][0];
      // Monday 6 Jul 00:00 and Monday 13 Jul 00:00 in Sydney (AEST)
      expect(calls.find((c) => c.prop === "gte" && c.args[0] === "check_in")?.args[1]).toBe("2026-07-05T14:00:00.000Z");
      expect(calls.find((c) => c.prop === "lt" && c.args[0] === "check_in")?.args[1]).toBe("2026-07-12T14:00:00.000Z");
      expect(calls.some((c) => c.prop === "lte" && c.args[0] === "check_in")).toBe(false);
    }
  });
});

import { describe, it, expect } from "vitest";
import {
  shiftSpanHours,
  pickRate,
  computeShiftProfit,
  totals,
  groupBy,
  leakage,
  type ProfitShiftInput,
} from "@/lib/profitability";

/** A rate shaped like schads_pay_rates, verified unless stated otherwise. */
const rate = (over: Partial<Record<string, unknown>> = {}) =>
  ({
    classification_level: 2,
    pay_point: 1,
    base_hourly_rate: 40,
    saturday_multiplier: 1.5,
    sunday_multiplier: 2.0,
    public_holiday_multiplier: 2.5,
    evening_loading: 0,
    night_loading: 0,
    overtime_first_2h_multiplier: 1.5,
    overtime_after_2h_multiplier: 2.0,
    sleepover_allowance: 0,
    broken_shift_allowance: 0,
    is_active: true,
    source: "award_default",
    verified_at: "2026-07-01T00:00:00Z",
    ...over,
  }) as any;

const shift = (over: Partial<ProfitShiftInput> = {}): ProfitShiftInput => ({
  id: "s1",
  shift_date: "2026-08-12", // a Wednesday
  start_time: "09:00",
  end_time: "17:00",
  employee_id: "e1",
  client_id: "c1",
  unit_price: 70,
  schads_level: 2,
  day_type: null,
  is_sleepover: false,
  is_broken_shift: false,
  service_type: "personal_care",
  segment: "ndis",
  ...over,
});

describe("shiftSpanHours", () => {
  it("measures a normal span", () => {
    expect(shiftSpanHours("09:00", "17:00")).toBe(8);
  });

  it("adds 24h only when the end is STRICTLY before the start (overnight)", () => {
    expect(shiftSpanHours("22:00", "06:00")).toBe(8);
  });

  // The bug this guards: `end <= start` would make an equal-times row a 24-hour shift, which is how
  // one bad row bills 24x. The SQL money path uses strict `<`; reporting must agree or the two
  // surfaces disagree about the same shift.
  it("treats equal start and end as ZERO hours, never 24", () => {
    expect(shiftSpanHours("09:00", "09:00")).toBe(0);
  });

  it("is 0 when either time is missing or unparseable", () => {
    expect(shiftSpanHours(null, "17:00")).toBe(0);
    expect(shiftSpanHours("09:00", null)).toBe(0);
    expect(shiftSpanHours("nonsense", "17:00")).toBe(0);
  });
});

describe("pickRate", () => {
  it("prefers the matching classification level", () => {
    const r = pickRate([rate({ classification_level: 1, base_hourly_rate: 30 }), rate({ classification_level: 3, base_hourly_rate: 50 })], 3);
    expect(r?.base_hourly_rate).toBe(50);
  });

  it("falls back to the lowest active level when there is no exact match", () => {
    const r = pickRate([rate({ classification_level: 4, base_hourly_rate: 60 }), rate({ classification_level: 2, base_hourly_rate: 40 })], 9);
    expect(r?.base_hourly_rate).toBe(40);
  });

  it("ignores inactive rates and returns null when none are active", () => {
    expect(pickRate([rate({ is_active: false })], 2)).toBeNull();
  });
});

describe("computeShiftProfit", () => {
  it("computes revenue as hours x unit_price, matching bill_completed_shift", () => {
    const r = computeShiftProfit(shift(), [rate()]);
    expect(r.hours).toBe(8);
    expect(r.revenue).toBe(560); // 8 x 70
  });

  it("prefers recorded attendance hours over the rostered span", () => {
    const r = computeShiftProfit(shift({ worked_hours: 6 }), [rate()]);
    expect(r.hours).toBe(6);
    expect(r.revenue).toBe(420);
    expect(r.flags).not.toContain("rostered_hours");
  });

  it("flags when the duration came from the roster rather than attendance", () => {
    expect(computeShiftProfit(shift(), [rate()]).flags).toContain("rostered_hours");
  });

  it("applies the weekend penalty to cost, cutting margin", () => {
    const weekday = computeShiftProfit(shift({ shift_date: "2026-08-12" }), [rate()]);
    const sunday = computeShiftProfit(shift({ shift_date: "2026-08-16" }), [rate()]); // Sunday
    expect(sunday.dayType).toBe("sunday");
    expect(sunday.cost).toBeGreaterThan(weekday.cost);
    expect(sunday.margin).toBeLessThan(weekday.margin);
  });

  it("honours an explicitly stored day_type over the derived one", () => {
    const r = computeShiftProfit(shift({ day_type: "public_holiday" }), [rate()]);
    expect(r.dayType).toBe("public_holiday");
  });

  it("marks a shift with no unit price as unbillable and yields zero revenue", () => {
    const r = computeShiftProfit(shift({ unit_price: 0 }), [rate()]);
    expect(r.revenue).toBe(0);
    expect(r.flags).toContain("no_unit_price");
    expect(r.margin).toBeLessThan(0); // cost was still incurred
  });

  it("flags below-cost work", () => {
    const r = computeShiftProfit(shift({ unit_price: 10 }), [rate()]);
    expect(r.flags).toContain("below_cost");
  });

  it("does NOT flag below_cost on a zero-hour shift, where both figures are 0", () => {
    const r = computeShiftProfit(shift({ start_time: "09:00", end_time: "09:00" }), [rate()]);
    expect(r.flags).toContain("zero_hours");
    expect(r.flags).not.toContain("below_cost");
    expect(r.revenue).toBe(0);
    expect(r.cost).toBe(0);
  });

  // Margin honesty: an unverified rate must be visible, because a margin built on an invented
  // placeholder rate is indistinguishable from a real one otherwise.
  it("reports rate provenance and flags an unverified rate", () => {
    const verified = computeShiftProfit(shift(), [rate()]);
    expect(verified.rateVerified).toBe(true);
    expect(verified.flags).not.toContain("unverified_rate");

    const legacy = computeShiftProfit(shift(), [rate({ source: "legacy", verified_at: null })]);
    expect(legacy.rateVerified).toBe(false);
    expect(legacy.rateSource).toBe("legacy");
    expect(legacy.flags).toContain("unverified_rate");
  });

  it("flags a missing rate rather than silently costing the shift at zero", () => {
    const r = computeShiftProfit(shift(), []);
    expect(r.flags).toContain("no_rate");
    expect(r.cost).toBe(0);
  });

  it("adds non-labour cost (e.g. km reimbursement) to the shift cost", () => {
    const base = computeShiftProfit(shift(), [rate()]);
    const withKm = computeShiftProfit(shift({ extra_cost: 25 }), [rate()]);
    expect(withKm.cost).toBe(Math.round((base.cost + 25) * 100) / 100);
  });

  it("returns null margin percent when revenue is zero, not 0%", () => {
    expect(computeShiftProfit(shift({ unit_price: 0 }), [rate()]).marginPct).toBeNull();
  });
});

describe("totals and grouping", () => {
  const rows = [
    computeShiftProfit(shift({ id: "a", employee_id: "e1", unit_price: 70 }), [rate()]),
    computeShiftProfit(shift({ id: "b", employee_id: "e2", unit_price: 10 }), [rate()]),
    computeShiftProfit(shift({ id: "c", employee_id: "e1", unit_price: 70 }), [rate({ verified_at: null, source: "legacy" })]),
  ];

  it("sums revenue, cost and margin consistently", () => {
    const t = totals(rows);
    expect(t.shifts).toBe(3);
    expect(t.revenue).toBe(Math.round((560 + 80 + 560) * 100) / 100);
    expect(t.margin).toBe(Math.round((t.revenue - t.cost) * 100) / 100);
  });

  it("counts shifts whose margin rests on an unverified rate", () => {
    expect(totals(rows).unverifiedShifts).toBe(1);
  });

  it("groups worst-margin-first, because the list exists to find problems", () => {
    const g = groupBy(rows, (r) => r.employeeId);
    expect(g[0].margin).toBeLessThanOrEqual(g[g.length - 1].margin);
    expect(g.find((x) => x.key === "e1")?.shifts).toBe(2);
  });

  it("buckets a null dimension rather than dropping the row", () => {
    const g = groupBy([computeShiftProfit(shift({ employee_id: null }), [rate()])], (r) => r.employeeId);
    expect(g[0].key).toBe("(unassigned)");
  });
});

describe("leakage", () => {
  it("reports unbillable work as the cost of delivering it", () => {
    const rows = [computeShiftProfit(shift({ unit_price: 0 }), [rate()])];
    const l = leakage(rows).find((x) => x.kind === "no_unit_price");
    expect(l?.shifts).toBe(1);
    expect(l?.amount).toBeGreaterThan(0);
  });

  it("reports below-cost work as a positive amount lost", () => {
    const rows = [computeShiftProfit(shift({ unit_price: 10 }), [rate()])];
    const l = leakage(rows).find((x) => x.kind === "below_cost");
    expect(l?.amount).toBeGreaterThan(0);
  });

  it("omits leak kinds with no shifts, and orders by amount", () => {
    // A healthy shift still carries `rostered_hours`, which is not a leak kind — so a clean set
    // yields no leaks at all rather than zero-count rows.
    const clean = leakage([computeShiftProfit(shift(), [rate()])]);
    expect(clean.every((l) => l.shifts > 0)).toBe(true);
    expect(clean.some((l) => l.kind === "below_cost")).toBe(false);

    const mixed = leakage([
      computeShiftProfit(shift({ id: "x", unit_price: 0 }), [rate()]),
      computeShiftProfit(shift({ id: "y", unit_price: 10 }), [rate()]),
    ]);
    for (let i = 1; i < mixed.length; i++) {
      expect(mixed[i - 1].amount).toBeGreaterThanOrEqual(mixed[i].amount);
    }
  });
});

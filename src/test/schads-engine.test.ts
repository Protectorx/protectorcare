/**
 * SCHADS Award Rate Engine Tests
 * Tests the core pay calculation logic — these calculations generate real revenue
 * and must be correct before any billing or payroll goes live.
 *
 * Rates based on SCHADS Award FY2025-26 (effective 1 July 2025)
 */
import { describe, it, expect } from "vitest";
import {
  getDayType,
  getTimeband,
  calculateSchadsPay,
  calculateSleepoverPay,
  calculateSleepoverPayByDate,
  computeSleepoverActiveBands,
  computeSleepoverActiveBandsByDate,
  computeBrokenShiftTier,
  brokenShiftAllowanceFor,
  computeRateReadiness,
  payrollBlockedMessage,
  type SchadsRate,
} from "@/lib/schads-engine";

// ─── Test fixture: Level 2.1 SCHADS rate (most common classification) ───────
const LEVEL_2_1_RATE: SchadsRate = {
  id: "test-l2-1",
  classification_level: 2,
  pay_point: 1,
  description: "Level 2.1 - Home Care Worker",
  base_hourly_rate: 30.58,
  saturday_multiplier: 1.5,
  sunday_multiplier: 2.0,
  public_holiday_multiplier: 2.5,
  evening_loading: 0.15,  // 15% on base
  night_loading: 0.30,    // 30% on base
  overtime_first_2h_multiplier: 1.5,
  overtime_after_2h_multiplier: 2.0,
  sleepover_allowance: 58.71,
  broken_shift_allowance: 18.68,
};

// ─── getDayType ───────────────────────────────────────────────────────────────

describe("getDayType", () => {
  it("identifies weekdays correctly", () => {
    expect(getDayType("2025-07-07")).toBe("weekday"); // Monday
    expect(getDayType("2025-07-09")).toBe("weekday"); // Wednesday
    expect(getDayType("2025-07-11")).toBe("weekday"); // Friday
  });

  it("identifies Saturday correctly", () => {
    expect(getDayType("2025-07-12")).toBe("saturday");
  });

  it("identifies Sunday correctly", () => {
    expect(getDayType("2025-07-13")).toBe("sunday");
  });

  it("identifies public holidays", () => {
    const pubHols = ["2025-12-25", "2026-01-01", "2025-04-25"];
    expect(getDayType("2025-12-25", pubHols)).toBe("public_holiday"); // Christmas
    expect(getDayType("2026-01-01", pubHols)).toBe("public_holiday"); // New Year
    expect(getDayType("2025-04-25", pubHols)).toBe("public_holiday"); // ANZAC Day
    // 2025-12-25 is a Thursday, which is a weekday for award purposes.
    expect(getDayType("2025-12-25")).toBe("weekday");
  });
});

// ─── getTimeband ─────────────────────────────────────────────────────────────

describe("getTimeband", () => {
  it("normal daytime shifts", () => {
    expect(getTimeband("08:00", "16:00")).toBe("normal");
    expect(getTimeband("09:00", "17:00")).toBe("normal");
    expect(getTimeband("07:00", "15:00")).toBe("normal");
  });

  it("evening shifts (start or end after 18:00)", () => {
    expect(getTimeband("18:00", "22:00")).toBe("evening");
    expect(getTimeband("14:00", "21:00")).toBe("evening");
  });

  it("night shifts (hours before 06:00)", () => {
    expect(getTimeband("00:00", "06:00")).toBe("night");
    expect(getTimeband("02:00", "10:00")).toBe("night");
    expect(getTimeband("05:00", "13:00")).toBe("night");
  });
});

// ─── calculateSchadsPay — weekday standard ────────────────────────────────────

describe("calculateSchadsPay — standard weekday shift", () => {
  it("calculates base pay for 7.6h standard shift correctly", () => {
    const result = calculateSchadsPay(
      LEVEL_2_1_RATE,
      7.6,
      "weekday",
      "09:00",
      "17:00",
      7.6
    );
    expect(result).not.toBeNull();
    // 7.6h × $30.58 = $232.41
    expect(result!.basePay).toBeCloseTo(232.41, 1);
    expect(result!.penaltyMultiplier).toBe(1.0);
    expect(result!.overtimeHours).toBe(0);
    expect(result!.totalPay).toBeCloseTo(232.41, 1);
  });

  it("calculates overtime: first 2h at 1.5x, remainder at 2x", () => {
    // 10h shift = 7.6h normal + 2.4h OT
    const result = calculateSchadsPay(
      LEVEL_2_1_RATE,
      10,
      "weekday",
      "07:00",
      "17:00",
      7.6
    );
    expect(result).not.toBeNull();
    expect(result!.normalHours).toBe(7.6);
    expect(result!.overtimeHours).toBeCloseTo(2.4, 1);

    const base = 7.6 * 30.58;               // normal hours
    const ot1 = 2 * 30.58 * 1.5;           // first 2h OT at 1.5x
    const ot2 = 0.4 * 30.58 * 2.0;         // remaining 0.4h at 2x
    const expected = base + ot1 + ot2;
    expect(result!.totalPay).toBeCloseTo(expected, 1);
  });

  it("zero hours returns zero pay", () => {
    const result = calculateSchadsPay(LEVEL_2_1_RATE, 0, "weekday", "09:00", "09:00", 7.6);
    expect(result!.totalPay).toBe(0);
  });
});

// ─── calculateSchadsPay — weekend and public holiday penalties ────────────────

describe("calculateSchadsPay — penalty rates", () => {
  it("applies 1.5x Saturday multiplier", () => {
    const weekday = calculateSchadsPay(LEVEL_2_1_RATE, 4, "weekday", "09:00", "13:00", 7.6);
    const saturday = calculateSchadsPay(LEVEL_2_1_RATE, 4, "saturday", "09:00", "13:00", 7.6);
    expect(saturday!.effectiveRate).toBeCloseTo(30.58 * 1.5, 2);
    expect(saturday!.totalPay).toBeCloseTo(weekday!.totalPay * 1.5, 1);
  });

  it("applies 2.0x Sunday multiplier", () => {
    const sunday = calculateSchadsPay(LEVEL_2_1_RATE, 4, "sunday", "09:00", "13:00", 7.6);
    expect(sunday!.effectiveRate).toBeCloseTo(30.58 * 2.0, 2);
    expect(sunday!.penaltyType).toBe("sunday");
  });

  it("applies 2.5x public holiday multiplier", () => {
    const ph = calculateSchadsPay(LEVEL_2_1_RATE, 4, "public_holiday", "09:00", "13:00", 7.6);
    expect(ph!.effectiveRate).toBeCloseTo(30.58 * 2.5, 2);
    expect(ph!.penaltyType).toBe("public_holiday");
  });
});

// ─── calculateSchadsPay — allowances ─────────────────────────────────────────

describe("calculateSchadsPay — allowances", () => {
  it("adds sleepover allowance when flagged", () => {
    const without = calculateSchadsPay(LEVEL_2_1_RATE, 7.6, "weekday", "09:00", "17:00", 7.6, false, false);
    const with_ = calculateSchadsPay(LEVEL_2_1_RATE, 7.6, "weekday", "09:00", "17:00", 7.6, true, false);
    expect(with_!.allowanceAmount).toBeCloseTo(58.71, 2);
    expect(with_!.totalPay - without!.totalPay).toBeCloseTo(58.71, 2);
  });

  it("adds broken shift allowance when flagged", () => {
    const result = calculateSchadsPay(LEVEL_2_1_RATE, 7.6, "weekday", "09:00", "17:00", 7.6, false, true);
    expect(result!.allowanceAmount).toBeCloseTo(18.68, 2);
  });

  it("stacks sleepover + broken shift allowances", () => {
    const result = calculateSchadsPay(LEVEL_2_1_RATE, 7.6, "weekday", "09:00", "17:00", 7.6, true, true);
    expect(result!.allowanceAmount).toBeCloseTo(58.71 + 18.68, 2);
  });
});

// ─── calculateSchadsPay — time loading ────────────────────────────────────────

describe("calculateSchadsPay — time-of-day loadings", () => {
  it("applies 15% evening loading", () => {
    const result = calculateSchadsPay(LEVEL_2_1_RATE, 4, "weekday", "18:00", "22:00", 7.6);
    const expectedLoading = 4 * 30.58 * 0.15;
    expect(result!.loadingAmount).toBeCloseTo(expectedLoading, 2);
  });

  it("applies 30% night loading", () => {
    const result = calculateSchadsPay(LEVEL_2_1_RATE, 4, "weekday", "01:00", "05:00", 7.6);
    const expectedLoading = 4 * 30.58 * 0.30;
    expect(result!.loadingAmount).toBeCloseTo(expectedLoading, 2);
  });

  it("no loading for standard daytime shift", () => {
    const result = calculateSchadsPay(LEVEL_2_1_RATE, 7.6, "weekday", "09:00", "17:00", 7.6);
    expect(result!.loadingAmount).toBe(0);
  });
});

// ─── breakdown string ─────────────────────────────────────────────────────────

describe("calculateSchadsPay — breakdown string", () => {
  it("includes level and hours in breakdown", () => {
    const result = calculateSchadsPay(LEVEL_2_1_RATE, 7.6, "weekday", "09:00", "17:00", 7.6);
    expect(result!.breakdown).toContain("L2.1");
    expect(result!.breakdown).toContain("7.6h");
  });

  it("includes penalty type in breakdown for weekend", () => {
    const result = calculateSchadsPay(LEVEL_2_1_RATE, 4, "sunday", "09:00", "13:00", 7.6);
    expect(result!.breakdown).toContain("sunday");
  });

  it("includes OT in breakdown when applicable", () => {
    const result = calculateSchadsPay(LEVEL_2_1_RATE, 10, "weekday", "07:00", "17:00", 7.6);
    expect(result!.breakdown).toContain("OT");
  });
});

// ─── casual-stream award rates: 25% is embedded, must NOT be re-applied ────────
describe("calculateSchadsPay — casual loading not double-counted", () => {
  // A real casual-stream award row: base already = FT × 1.25, multipliers de-rated.
  const SACS_L1_CASUAL: SchadsRate = {
    id: "test-sacs-l1-casual",
    classification_level: 1,
    pay_point: 1,
    description: "Level 1 - pay point 1",
    stream: "sacs",
    employment_type: "casual",
    base_hourly_rate: 34.44, // = 27.55 FT × 1.25
    saturday_multiplier: 1.4, sunday_multiplier: 1.8, public_holiday_multiplier: 2.2,
    evening_loading: 0.10, night_loading: 0.12,
    overtime_first_2h_multiplier: 1.4, overtime_after_2h_multiplier: 1.8,
    sleepover_allowance: 62.87, broken_shift_allowance: 21.81,
  };

  it("weekday pay uses the embedded casual base, not base +25% again", () => {
    // isCasual=true would, on an FT rate, add 25%. On a casual-stream rate it must be a no-op.
    const r = calculateSchadsPay(SACS_L1_CASUAL, 7.6, "weekday", "09:00", "17:00", 7.6, false, false, true, 0.25);
    expect(r!.effectiveRate).toBeCloseTo(34.44, 2);          // NOT 34.44 × 1.25
    expect(r!.basePay).toBeCloseTo(34.44 * 7.6, 2);
    expect(r!.breakdown).toContain("award rate");
    expect(r!.breakdown).not.toContain("+25%");
  });

  it("Saturday uses the de-rated casual multiplier once (≈ FT base × 1.75)", () => {
    const r = calculateSchadsPay(SACS_L1_CASUAL, 4, "saturday", "09:00", "13:00", 7.6, false, false, true, 0.25);
    // 34.44 × 1.40 = 48.216 ≈ the guide's casual Saturday cell 48.21 (= 27.55 FT × 1.75)
    expect(r!.effectiveRate).toBeCloseTo(48.22, 1);
  });
});

// ─── payroll guard: never run pay on provisional (invented) legacy rates ───────
describe("calculateSchadsPay — minimum engagement (SCHADS disability 2h)", () => {
  // The handoff's worked example (INTEGRATION-ARCHITECTURE §3.1): a 1:45 escort
  // shift still pays 2:00 — 2h × casual L2.1 = $90.55 wage. Raw-multiplier
  // path: FT base 36.22 × (1.0 + 0.25 casual) = 45.275/h.
  const FT_L21_AWARD: SchadsRate = {
    ...LEVEL_2_1_RATE,
    base_hourly_rate: 36.22,
    employment_type: "full_time_part_time",
  };

  it("pays the 2h floor for a 1:45 casual weekday engagement ($90.55)", () => {
    const r = calculateSchadsPay(FT_L21_AWARD, 1.75, "weekday", "10:00", "11:45", 7.6, false, false, true);
    expect(r.paidHours).toBe(2);
    expect(r.minEngagementTopUpHours).toBe(0.25);
    expect(r.totalPay).toBeCloseTo(90.55, 2); // 2 × 45.275
  });

  it("prices the top-up at the day-type ordinary rate (Saturday example)", () => {
    const r = calculateSchadsPay(FT_L21_AWARD, 1, "saturday", "10:00", "11:00", 7.6, false, false, true);
    // casual Saturday = base × (1.5 + 0.25) = 63.385/h; floor 2h
    expect(r.totalPay).toBeCloseTo(2 * 36.22 * 1.75, 2);
  });

  it("does not apply at or above the floor", () => {
    const r = calculateSchadsPay(LEVEL_2_1_RATE, 2, "weekday", "10:00", "12:00");
    expect(r.minEngagementTopUpHours).toBe(0);
    expect(r.paidHours).toBe(2);
  });

  it("does not apply to sleepovers (allowance-based engagement)", () => {
    const r = calculateSchadsPay(LEVEL_2_1_RATE, 1, "weekday", "22:00", "23:00", 7.6, true);
    expect(r.minEngagementTopUpHours).toBe(0);
  });

  it("does not invent pay for a zero-hour record", () => {
    const r = calculateSchadsPay(LEVEL_2_1_RATE, 0, "weekday", "10:00", "10:00");
    expect(r.minEngagementTopUpHours).toBe(0);
    expect(r.totalPay).toBe(0);
  });

  it("can be disabled explicitly with a 0 floor", () => {
    const r = calculateSchadsPay(LEVEL_2_1_RATE, 1, "weekday", "10:00", "11:00", 7.6, false, false, false, 0.25, 0);
    expect(r.minEngagementTopUpHours).toBe(0);
    expect(r.totalPay).toBeCloseTo(30.58, 2);
  });
});

describe("sleepover active periods — device-logged, never reconstructed", () => {
  // Timestamps WITHOUT a zone suffix parse as local time, keeping band maths
  // deterministic across test machines.
  const P = (start: string, end: string | null) => ({ start_ts: start, end_ts: end });

  it("splits logged periods into loading bands, crossing midnight", () => {
    const bands = computeSleepoverActiveBands([
      P("2026-09-04T23:30:00", "2026-09-05T00:30:00"), // 30m evening + 30m night
      P("2026-09-05T02:00:00", "2026-09-05T03:15:00"), // 75m night
    ]);
    expect(bands.eveningHours).toBeCloseTo(0.5, 2);
    expect(bands.nightHours).toBeCloseTo(1.75, 2);
    expect(bands.totalHours).toBeCloseTo(2.25, 2);
  });

  it("ignores open periods — only a closed start/stop pair is payable evidence", () => {
    const bands = computeSleepoverActiveBands([P("2026-09-05T02:00:00", null)]);
    expect(bands.totalHours).toBe(0);
  });

  it("an undisturbed night pays the allowance alone", () => {
    const r = calculateSleepoverPay(LEVEL_2_1_RATE, computeSleepoverActiveBands([]), "weekday");
    expect(r.totalPay).toBeCloseTo(LEVEL_2_1_RATE.sleepover_allowance, 2);
    expect(r.paidHours).toBe(0);
  });

  it("prices active hours at the day rate plus the band loading", () => {
    // 1h of night activity: base 30.58 + night loading 30% of base + allowance
    const bands = computeSleepoverActiveBands([P("2026-09-05T02:00:00", "2026-09-05T03:00:00")]);
    const r = calculateSleepoverPay(LEVEL_2_1_RATE, bands, "weekday");
    expect(r.totalPay).toBeCloseTo(30.58 + 30.58 * 0.30 + 58.71, 2);
  });

  it("does not re-apply casual loading on a casual award row", () => {
    const casualRow: SchadsRate = { ...LEVEL_2_1_RATE, employment_type: "casual", base_hourly_rate: 38.23 };
    const bands = computeSleepoverActiveBands([P("2026-09-05T02:00:00", "2026-09-05T03:00:00")]);
    const r = calculateSleepoverPay(casualRow, bands, "weekday", true);
    expect(r.effectiveRate).toBeCloseTo(38.23, 2); // embedded — no extra 25%
  });
});

describe("sleepover pay per calendar date — the pay side of the anchor-day fix", () => {
  const P = (start: string, end: string | null) => ({ start_ts: start, end_ts: end });

  it("a Sunday sleepover's post-midnight activity pays Monday rates, not Sunday", () => {
    // 2026-09-06 is a Sunday. Activity 23:00 Sun → 00:30 Mon:
    //   Sun 23:00–24:00 = 1.0h EVENING band at ×2.0; Mon 00:00–00:30 = 0.5h night at ×1.0.
    const byDate = computeSleepoverActiveBandsByDate([
      P("2026-09-06T23:00:00", "2026-09-07T00:30:00"),
    ]);
    const r = calculateSleepoverPayByDate(LEVEL_2_1_RATE, byDate, (d) => getDayType(d, []));
    const expected =
      1.0 * 30.58 * 2.0 +           // Sunday hour
      0.5 * 30.58 * 1.0 +           // Monday half-hour (weekday — the fix)
      1.0 * 30.58 * 0.15 +          // evening loading on the pre-midnight hour
      0.5 * 30.58 * 0.30 +          // night loading on the post-midnight piece
      58.71;                        // one allowance
    expect(r.totalPay).toBeCloseTo(expected, 2);
    // The pre-fix (anchor-day) figure priced the Monday piece at Sunday ×2.0.
    const anchorDayFigure = expected + 0.5 * 30.58; // +$15.29 over-pay
    expect(r.totalPay).not.toBeCloseTo(anchorDayFigure, 2);
  });

  it("the night INTO a public holiday pays the PH penalty from midnight", () => {
    const byDate = computeSleepoverActiveBandsByDate([
      P("2026-09-06T23:00:00", "2026-09-07T01:00:00"),
    ]);
    const r = calculateSleepoverPayByDate(
      LEVEL_2_1_RATE, byDate,
      (d) => (d === "2026-09-07" ? "public_holiday" : getDayType(d, [])),
    );
    const expected =
      1.0 * 30.58 * 2.0 +           // Sunday hour (evening band)
      1.0 * 30.58 * 2.5 +           // public-holiday hour after midnight (night band)
      1.0 * 30.58 * 0.15 +          // evening loading pre-midnight
      1.0 * 30.58 * 0.30 +          // night loading post-midnight
      58.71;
    expect(r.totalPay).toBeCloseTo(expected, 2);
  });

  it("pays exactly ONE allowance no matter how many dates the activity touches", () => {
    const byDate = computeSleepoverActiveBandsByDate([
      P("2026-09-06T23:00:00", "2026-09-07T01:00:00"),
    ]);
    const r = calculateSleepoverPayByDate(LEVEL_2_1_RATE, byDate, () => "weekday");
    expect(r.allowanceAmount).toBeCloseTo(58.71, 2);
  });

  it("an undisturbed night pays the allowance alone", () => {
    const r = calculateSleepoverPayByDate(LEVEL_2_1_RATE, new Map(), () => "weekday");
    expect(r.totalPay).toBeCloseTo(58.71, 2);
    expect(r.paidHours).toBe(0);
  });

  it("matches the single-day function when nothing crosses midnight", () => {
    const periods = [P("2026-09-05T02:00:00", "2026-09-05T03:00:00")];
    const single = calculateSleepoverPay(LEVEL_2_1_RATE, computeSleepoverActiveBands(periods), "weekday");
    const byDate = calculateSleepoverPayByDate(
      LEVEL_2_1_RATE, computeSleepoverActiveBandsByDate(periods), () => "weekday",
    );
    expect(byDate.totalPay).toBeCloseTo(single.totalPay, 2);
  });
});

describe("broken shifts — day-level tier (one allowance per worker-day)", () => {
  const eng = (start: string, end: string) => ({
    startMs: Date.parse(`2026-09-07T${start}:00`),
    endMs: Date.parse(`2026-09-07T${end}:00`),
  });

  it("a single engagement is not a broken shift", () => {
    expect(computeBrokenShiftTier([eng("09:00", "17:00")])).toBe(0);
  });

  it("a gap of up to 60 minutes is a meal break, not a broken shift", () => {
    expect(computeBrokenShiftTier([eng("09:00", "12:00"), eng("12:45", "17:00")])).toBe(0);
  });

  it("one >60-min break = tier 1; two = tier 2", () => {
    expect(computeBrokenShiftTier([eng("07:00", "09:00"), eng("12:00", "14:00")])).toBe(1);
    expect(computeBrokenShiftTier([
      eng("07:00", "09:00"), eng("12:00", "14:00"), eng("17:00", "19:00"),
    ])).toBe(2);
  });

  it("overlapping records merge into one engagement", () => {
    expect(computeBrokenShiftTier([eng("09:00", "13:00"), eng("12:00", "17:00")])).toBe(0);
  });

  it("allowance comes from the rate row, tier 2 falls back to the canonical $28.87", () => {
    expect(brokenShiftAllowanceFor(LEVEL_2_1_RATE, 1)).toBeCloseTo(18.68, 2); // legacy fixture cell
    expect(brokenShiftAllowanceFor(LEVEL_2_1_RATE, 2)).toBeCloseTo(28.87, 2); // no 2br cell → engine
    expect(brokenShiftAllowanceFor({ ...LEVEL_2_1_RATE, broken_shift_allowance_2br: 30 }, 2)).toBe(30);
    expect(brokenShiftAllowanceFor(LEVEL_2_1_RATE, 0)).toBe(0);
  });
});

describe("computeRateReadiness — payroll cutover guard", () => {
  it("blocks while any legacy rate is still active", () => {
    const r = computeRateReadiness([
      { source: "legacy", is_active: true },
      { source: "award_default", is_active: false },
    ]);
    expect(r.cutOver).toBe(false);
    expect(r.legacyActive).toBe(1);
  });

  it("is ready once award rows are active and no legacy remain", () => {
    const r = computeRateReadiness([
      { source: "legacy", is_active: false },
      { source: "award_default", is_active: true },
      { source: "award_default", is_active: true },
    ]);
    expect(r.cutOver).toBe(true);
    expect(r.awardActive).toBe(2);
  });

  it("blocks when there are no active award rates at all", () => {
    const r = computeRateReadiness([{ source: "award_default", is_active: false }]);
    expect(r.cutOver).toBe(false);
  });
});

// E2E #13: the payroll guard used to say "re-run with allowLegacyRates" — an internal option no screen
// can set. The message now names the problem and the step the person can take in the app.
describe("payrollBlockedMessage — actionable, never an internal option", () => {
  const cases = {
    none: computeRateReadiness([]),
    legacy: computeRateReadiness([{ source: "legacy", is_active: true }, { source: "award_default", is_active: false }]),
    dormant: computeRateReadiness([{ source: "award_default", is_active: false }]),
  };

  it("never mentions allowLegacyRates (or any option name)", () => {
    for (const r of Object.values(cases)) {
      const m = payrollBlockedMessage(r);
      expect(m).not.toMatch(/allowLegacyRates|re-run with/i);
      expect(m).toMatch(/^Payroll can't run yet: /);
    }
  });

  it("no award rates: points to Load award rates in Payroll → Award Cutover", () => {
    expect(cases.none.awardLoaded).toBe(0);
    const m = payrollBlockedMessage(cases.none);
    expect(m).toMatch(/no SCHADS award rates are loaded/);
    expect(m).toMatch(/Payroll → Award Cutover/);
    expect(m).toMatch(/Load award rates/);
  });

  it("legacy or dormant award rates: points to confirming workers and the cutover", () => {
    expect(payrollBlockedMessage(cases.legacy)).toMatch(/provisional \(non-award\) rates.*Cut over to award rates/);
    expect(payrollBlockedMessage(cases.dormant)).toMatch(/loaded but not switched on.*Cut over to award rates/);
  });

  it("readiness counts loaded award rows separately from active ones", () => {
    expect(cases.dormant).toMatchObject({ cutOver: false, awardActive: 0, awardLoaded: 1 });
  });
});

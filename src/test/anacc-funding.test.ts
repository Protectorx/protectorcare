import { describe, it, expect } from "vitest";
import {
  calculateDailySubsidy,
  recalcOnReassessment,
  type AnaccRates,
} from "@/lib/anacc-funding";

// Test rate set. The AN-ACC price is the verified live value ($295.64 from
// 1 Oct 2025); the per-class NWAU weights here are TEST values (real weights load
// from the AN-ACC Funding Guide into an_acc_class_nwau — not invented in code).
const rates: AnaccRates = {
  pricePerNwauPerDay: 295.64,
  baseCareTariffNwau: 0.5,
  classNwau: {
    1: 0.50,
    2: 1.00,
    5: 1.25,
    9: 1.90,
    13: 2.40,
  },
};

describe("calculateDailySubsidy", () => {
  it("computes a valid class → daily subsidy from the loaded rate table", () => {
    const r = calculateDailySubsidy(2, rates); // class 2: nwau 1.00
    expect(r.valid).toBe(true);
    // variable = 1.00 × 295.64 = 295.64 ; BCT = 0.5 × 295.64 = 147.82
    expect(r.breakdown.variable).toBeCloseTo(295.64, 2);
    expect(r.breakdown.baseCareTariff).toBeCloseTo(147.82, 2);
    expect(r.dailySubsidy).toBeCloseTo(443.46, 2);
  });

  it("applies supplements on top of variable + BCT", () => {
    const r = calculateDailySubsidy(5, rates, [
      { code: "oxygen", dailyAmount: 12.5 },
      { code: "enteral", dailyAmount: 20 },
    ]);
    expect(r.valid).toBe(true);
    // variable = 1.25 × 295.64 = 369.55 ; BCT = 147.82 ; supp = 32.5
    expect(r.breakdown.supplements).toBeCloseTo(32.5, 2);
    expect(r.dailySubsidy).toBeCloseTo(369.55 + 147.82 + 32.5, 2);
  });

  it("rejects an unknown / out-of-range classification (no silent default)", () => {
    expect(calculateDailySubsidy(0, rates).valid).toBe(false);
    expect(calculateDailySubsidy(14, rates).valid).toBe(false);
    expect(calculateDailySubsidy(2.5, rates).valid).toBe(false);
    const noRate = calculateDailySubsidy(3, rates); // class 3 has no loaded weight
    expect(noRate.valid).toBe(false);
    expect(noRate.dailySubsidy).toBe(0);
    expect(noRate.error).toMatch(/class 3/i);
  });

  it("rejects when the AN-ACC price is not loaded", () => {
    const r = calculateDailySubsidy(2, { ...rates, pricePerNwauPerDay: 0 });
    expect(r.valid).toBe(false);
    expect(r.error).toMatch(/price/i);
  });

  it("treats a missing BCT as zero (not an error)", () => {
    const r = calculateDailySubsidy(2, { ...rates, baseCareTariffNwau: null });
    expect(r.valid).toBe(true);
    expect(r.breakdown.baseCareTariff).toBe(0);
    expect(r.dailySubsidy).toBeCloseTo(295.64, 2);
  });
});

describe("recalcOnReassessment", () => {
  it("recomputes the daily subsidy and delta when a resident's class changes", () => {
    const rr = recalcOnReassessment(2, 9, rates); // 1.00 → 1.90 NWAU
    expect(rr.from.valid && rr.to.valid).toBe(true);
    expect(rr.to.dailySubsidy).toBeGreaterThan(rr.from.dailySubsidy);
    expect(rr.dailyDelta).toBeCloseTo(rr.to.dailySubsidy - rr.from.dailySubsidy, 2);
    // delta = (1.90 − 1.00) × 295.64 = 266.076
    expect(rr.dailyDelta).toBeCloseTo(266.08, 2);
  });

  it("flags an invalid side when reassessed into an unloaded class", () => {
    const rr = recalcOnReassessment(2, 7, rates); // class 7 not loaded
    expect(rr.from.valid).toBe(true);
    expect(rr.to.valid).toBe(false);
  });
});

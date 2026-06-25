import { describe, it, expect } from "vitest";
import { calculateAnnualTax, calculatePAYGTax } from "@/lib/payg-tax";

type PayPeriod = "weekly" | "fortnightly" | "monthly";
const PERIODS: Record<PayPeriod, number> = { weekly: 52, fortnightly: 26, monthly: 12 };
const calculatePaygWithholding = (grossPay: number, period: PayPeriod) =>
  calculatePAYGTax(grossPay, PERIODS[period]);

// ATO FY2025-26 tax brackets:
//   $0        – $18,200:  0%
//   $18,200   – $45,000:  16%  ($0 base)
//   $45,000   – $135,000: 30%  ($4,288 base)
//   $135,000  – $190,000: 37%  ($31,288 base)
//   $190,000+:            45%  ($51,638 base)

describe("calculateAnnualTax", () => {
  it("returns 0 for income under the tax-free threshold ($18,200)", () => {
    expect(calculateAnnualTax(0)).toBe(0);
    expect(calculateAnnualTax(18_200)).toBe(0);
    expect(calculateAnnualTax(10_000)).toBe(0);
  });

  it("calculates correctly in the 16% bracket ($18,200–$45,000)", () => {
    // $30,000: base 0 + (30,000 - 18,200) × 0.16 = $1,888
    expect(calculateAnnualTax(30_000)).toBeCloseTo(1_888, 0);
  });

  it("calculates correctly at the top of the 16% bracket ($45,000)", () => {
    // (45,000 - 18,200) × 0.16 = $4,288
    expect(calculateAnnualTax(45_000)).toBeCloseTo(4_288, 0);
  });

  it("calculates correctly in the 30% bracket ($45,000–$135,000)", () => {
    // $80,000: base $4,288 + (80,000 - 45,000) × 0.30 = $4,288 + $10,500 = $14,788
    expect(calculateAnnualTax(80_000)).toBeCloseTo(14_788, 0);
  });

  it("calculates correctly in the 37% bracket ($135,000–$190,000)", () => {
    // $150,000: base $31,288 + (150,000 - 135,000) × 0.37 = $31,288 + $5,550 = $36,838
    expect(calculateAnnualTax(150_000)).toBeCloseTo(36_838, 0);
  });

  it("calculates correctly in the 45% bracket ($190,000+)", () => {
    // $200,000: base $51,638 + (200,000 - 190,000) × 0.45 = $51,638 + $4,500 = $56,138
    expect(calculateAnnualTax(200_000)).toBeCloseTo(56_138, 0);
  });

  it("tax is progressive — higher income always means higher tax", () => {
    expect(calculateAnnualTax(50_000)).toBeGreaterThan(calculateAnnualTax(40_000));
    expect(calculateAnnualTax(100_000)).toBeGreaterThan(calculateAnnualTax(80_000));
    expect(calculateAnnualTax(200_000)).toBeGreaterThan(calculateAnnualTax(150_000));
  });

  it("handles negative income gracefully", () => {
    expect(calculateAnnualTax(-1000)).toBe(0);
  });
});

describe("calculatePaygWithholding", () => {
  it("returns weekly withholding for a given gross weekly pay", () => {
    // A weekly gross of $1,500 × 52 = $78,000 annual
    // Annual tax on $78,000 ≈ $4,288 + (78,000 - 45,000) × 0.30 = $4,288 + $9,900 = $14,188
    // Weekly withholding ≈ $14,188 / 52 ≈ $272.85 (may vary by Medicare levy inclusion)
    const result = calculatePaygWithholding(1_500, "weekly");
    expect(result).toBeGreaterThan(200);
    expect(result).toBeLessThan(500);
  });

  it("returns fortnightly withholding (roughly 2× weekly for same gross)", () => {
    const weekly = calculatePaygWithholding(1_500, "weekly");
    const fortnightly = calculatePaygWithholding(3_000, "fortnightly");
    // Fortnightly withholding should be approximately 2× weekly
    expect(fortnightly).toBeCloseTo(weekly * 2, 0);
  });

  it("zero gross pay produces zero withholding", () => {
    expect(calculatePaygWithholding(0, "weekly")).toBe(0);
  });

  it("withholding is always less than gross pay", () => {
    const withholding = calculatePaygWithholding(2_000, "weekly");
    expect(withholding).toBeLessThan(2_000);
  });

  it("higher earners have higher withholding rate (effective rate increases)", () => {
    const lowWithholding = calculatePaygWithholding(500, "weekly");
    const highWithholding = calculatePaygWithholding(4_000, "weekly");
    const lowEffectiveRate = lowWithholding / 500;
    const highEffectiveRate = highWithholding / 4_000;
    expect(highEffectiveRate).toBeGreaterThan(lowEffectiveRate);
  });
});

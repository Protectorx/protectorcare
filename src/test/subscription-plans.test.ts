import { describe, it, expect } from "vitest";
import {
  planCodeSchema, billingCycleSchema, formatAud, billableQuantity, estimateBillCents, MIN_BILLABLE_WORKERS,
} from "@/lib/plan-schemas";

describe("plan-schemas", () => {
  it("accepts the five valid plan codes", () => {
    for (const code of ["starter", "professional", "business", "multi_segment", "enterprise"]) {
      expect(planCodeSchema.safeParse(code).success).toBe(true);
    }
  });

  it("rejects unknown plan codes", () => {
    expect(planCodeSchema.safeParse("pro").success).toBe(false);
    expect(planCodeSchema.safeParse("").success).toBe(false);
    expect(planCodeSchema.safeParse(null).success).toBe(false);
  });

  it("validates billing cycle enum", () => {
    expect(billingCycleSchema.safeParse("monthly").success).toBe(true);
    expect(billingCycleSchema.safeParse("annual").success).toBe(true);
    expect(billingCycleSchema.safeParse("yearly").success).toBe(false);
  });

  describe("formatAud", () => {
    it("returns Custom for null", () => {
      expect(formatAud(null)).toBe("Custom");
    });
    it("formats whole dollars without decimals", () => {
      expect(formatAud(14900)).toBe("$149");
      expect(formatAud(64900)).toBe("$649");
    });
    it("formats partial dollars with two decimals", () => {
      expect(formatAud(14999)).toBe("$149.99");
    });
    it("uses en-AU thousands separator", () => {
      expect(formatAud(1490000)).toBe("$14,900");
    });
  });

  // Pricing v4 (2026-09-23): per-worker billing, price × max(5, workers).
  describe("per-worker billing", () => {
    const starter = { billing_unit: "worker" as const, min_seats: 5, monthly_price_cents: 700, annual_price_cents: 7000 };
    const legacyFlat = { billing_unit: "tenant" as const, min_seats: 1, monthly_price_cents: 99900, annual_price_cents: 849150 };
    const enterprise = { billing_unit: "worker" as const, min_seats: 5, monthly_price_cents: null, annual_price_cents: null };

    it("never bills fewer than the plan minimum", () => {
      expect(MIN_BILLABLE_WORKERS).toBe(5);
      expect(billableQuantity(0, 5)).toBe(5);
      expect(billableQuantity(3, 5)).toBe(5);
      expect(billableQuantity(5, 5)).toBe(5);
      expect(billableQuantity(12, 5)).toBe(12);
    });

    it("ignores fractional and invalid worker counts", () => {
      expect(billableQuantity(7.9, 5)).toBe(7);
      expect(billableQuantity(Number.NaN, 5)).toBe(5);
      expect(billableQuantity(-4, 5)).toBe(5);
    });

    it("prices Starter at A$7 per worker with the 5-worker floor", () => {
      expect(estimateBillCents(starter, 0)).toBe(3500); // floor: 5 × A$7
      expect(estimateBillCents(starter, 8)).toBe(5600); // 8 × A$7
      expect(estimateBillCents(starter, 8, "annual")).toBe(56000); // 8 × A$70 (two months free)
    });

    it("leaves the retired flat tier as a flat price", () => {
      expect(estimateBillCents(legacyFlat, 40)).toBe(99900);
    });

    it("returns null (contact sales) when the tier has no public price", () => {
      expect(estimateBillCents(enterprise, 40)).toBeNull();
    });
  });
});

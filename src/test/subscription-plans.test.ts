import { describe, it, expect } from "vitest";
import { planCodeSchema, billingCycleSchema, formatAud } from "@/lib/plan-schemas";

describe("plan-schemas", () => {
  it("accepts the four valid plan codes", () => {
    for (const code of ["starter", "professional", "multi_segment", "enterprise"]) {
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
});

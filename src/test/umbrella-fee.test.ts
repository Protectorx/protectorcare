import { describe, it, expect } from "vitest";
import {
  classifyFeeTier,
  buildFeeSchedule,
  resolveUmbrellaFee,
  asFeeTier,
  DEFAULT_UMBRELLA_FEE_SCHEDULE,
  COMPLEX_RP_LEVY,
} from "@/lib/umbrella-fee";

describe("classifyFeeTier", () => {
  it("classifies support coordination (category 07)", () => {
    expect(classifyFeeTier("07_001_0106_8_3")).toBe("coordination");
    expect(classifyFeeTier(null, "Support coordination — level 2")).toBe("coordination");
  });
  it("classifies group / centre-based (registration group 0136)", () => {
    expect(classifyFeeTier("04_102_0136_6_1")).toBe("group");
    expect(classifyFeeTier(null, "Centre-based day program")).toBe("group");
  });
  it("classifies SIL (800-series daily living)", () => {
    expect(classifyFeeTier("01_801_0115_1_1")).toBe("sil");
    expect(classifyFeeTier(null, "Supported Independent Living")).toBe("sil");
  });
  it("classifies sleepover / active night from description", () => {
    expect(classifyFeeTier("01_010_0115_1_1", "Sleepover assistance")).toBe("sleepover");
    expect(classifyFeeTier(null, "Active night support")).toBe("sleepover");
  });
  it("defaults unknown/standard core items to direct (never over-charges)", () => {
    expect(classifyFeeTier("01_011_0107_1_1")).toBe("direct");
    expect(classifyFeeTier(null, null)).toBe("direct");
    expect(classifyFeeTier("")).toBe("direct");
  });
});

describe("buildFeeSchedule", () => {
  it("returns published defaults when nothing configured", () => {
    expect(buildFeeSchedule(null, null)).toEqual(DEFAULT_UMBRELLA_FEE_SCHEDULE);
  });
  it("legacy flat percent overrides only the direct tier", () => {
    const s = buildFeeSchedule(null, 0.15);
    expect(s.direct).toBe(0.15);
    expect(s.sil).toBe(0.2);
  });
  it("jsonb overrides apply per tier; invalid values ignored", () => {
    const s = buildFeeSchedule({ sil: 0.22, group: 0, coordination: "x" }, null);
    expect(s.sil).toBe(0.22);
    expect(s.group).toBe(0.2); // 0 is out of range → ignored
    expect(s.coordination).toBe(0.15); // NaN → ignored
  });
});

describe("resolveUmbrellaFee", () => {
  const schedule = buildFeeSchedule(null, null);
  it("direct support → 17%", () => {
    expect(resolveUmbrellaFee({ itemNumber: "01_011_0107_1_1", schedule }).feeFraction).toBeCloseTo(0.17);
  });
  it("SIL → 20%", () => {
    expect(resolveUmbrellaFee({ itemNumber: "01_801_0115_1_1", schedule }).feeFraction).toBeCloseTo(0.2);
  });
  it("coordination → 15%", () => {
    expect(resolveUmbrellaFee({ itemNumber: "07_001_0106_8_3", schedule }).feeFraction).toBeCloseTo(0.15);
  });
  it("complex/RP participant adds the +2% levy on top of the tier", () => {
    const r = resolveUmbrellaFee({ itemNumber: "01_801_0115_1_1", schedule, isComplex: true });
    expect(r.feeFraction).toBeCloseTo(0.2 + COMPLEX_RP_LEVY);
    expect(r.leviedComplex).toBe(true);
    expect(r.tier).toBe("sil");
  });
  it("explicitTier (stored service_type) wins over item-number classification", () => {
    // item number would classify as 'direct', but the stored tier says group → 20%
    const r = resolveUmbrellaFee({ itemNumber: "01_011_0107_1_1", explicitTier: "group", schedule });
    expect(r.tier).toBe("group");
    expect(r.feeFraction).toBeCloseTo(0.2);
  });
  it("invalid explicitTier falls back to classification", () => {
    const r = resolveUmbrellaFee({ itemNumber: "07_001_0106_8_3", explicitTier: "bogus", schedule });
    expect(r.tier).toBe("coordination");
  });
});

describe("asFeeTier", () => {
  it("accepts valid tiers, rejects everything else", () => {
    expect(asFeeTier("sil")).toBe("sil");
    expect(asFeeTier("coordination")).toBe("coordination");
    expect(asFeeTier("bogus")).toBeNull();
    expect(asFeeTier(null)).toBeNull();
    expect(asFeeTier("")).toBeNull();
  });
});

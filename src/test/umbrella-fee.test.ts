import { describe, it, expect } from "vitest";
import {
  classifyFeeTier,
  buildFeeSchedule,
  resolveUmbrellaFee,
  asFeeTier,
  DEFAULT_UMBRELLA_FEE_SCHEDULE,
  UMBRELLA_FEE_FRACTION,
  COMPLEX_RP_LEVY,
} from "@/lib/umbrella-fee";

// The fee is a FLAT 18% (operator ruling 2026-08-10), superseding the previous tiered schedule
// (17/20/20/20/15 + a 2% complex levy). Tier classification is retained but is now DESCRIPTIVE only —
// it labels the remittance for reporting and does not change the rate.

describe("classifyFeeTier (labelling only — does not affect the fee)", () => {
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
  it("defaults unknown/standard core items to direct", () => {
    expect(classifyFeeTier("01_011_0107_1_1")).toBe("direct");
    expect(classifyFeeTier(null, null)).toBe("direct");
    expect(classifyFeeTier("")).toBe("direct");
  });
});

describe("flat fee schedule", () => {
  it("every tier resolves to the same 18%", () => {
    expect(UMBRELLA_FEE_FRACTION).toBe(0.18);
    for (const v of Object.values(DEFAULT_UMBRELLA_FEE_SCHEDULE)) expect(v).toBe(0.18);
  });
  it("the complexity levy is retired", () => {
    expect(COMPLEX_RP_LEVY).toBe(0);
  });
  it("tenant overrides no longer influence pricing (flat means flat)", () => {
    // Previously a legacy flat percent overrode 'direct' and jsonb overrode each tier. Both are now
    // deliberately ignored so a config edit cannot silently change what a subcontractor is paid.
    expect(buildFeeSchedule(null, 0.15)).toEqual(DEFAULT_UMBRELLA_FEE_SCHEDULE);
    expect(buildFeeSchedule({ sil: 0.22, coordination: 0.1 }, 0.05)).toEqual(DEFAULT_UMBRELLA_FEE_SCHEDULE);
  });
});

describe("resolveUmbrellaFee", () => {
  it("charges 18% regardless of service type", () => {
    for (const item of [
      "01_011_0107_1_1", // direct
      "01_801_0115_1_1", // SIL
      "07_001_0106_8_3", // coordination
      "04_102_0136_6_1", // group
    ]) {
      expect(resolveUmbrellaFee({ itemNumber: item }).feeFraction).toBeCloseTo(0.18);
    }
  });
  it("charges 18% for a complex / restrictive-practice participant (no uplift)", () => {
    const r = resolveUmbrellaFee({ itemNumber: "01_801_0115_1_1", isComplex: true });
    expect(r.feeFraction).toBeCloseTo(0.18);
    expect(r.leviedComplex).toBe(false);
  });
  it("leaves the subcontractor 82%", () => {
    expect(1 - resolveUmbrellaFee({ itemNumber: "01_011_0107_1_1" }).feeFraction).toBeCloseTo(0.82);
  });
  it("still reports the tier so the remittance can be labelled", () => {
    expect(resolveUmbrellaFee({ itemNumber: "07_001_0106_8_3" }).tier).toBe("coordination");
    // an explicit service_type set at roster time still wins for the LABEL
    expect(resolveUmbrellaFee({ itemNumber: "01_011_0107_1_1", explicitTier: "group" }).tier).toBe("group");
    // an invalid explicit tier falls back to classification
    expect(resolveUmbrellaFee({ itemNumber: "07_001_0106_8_3", explicitTier: "bogus" }).tier).toBe("coordination");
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

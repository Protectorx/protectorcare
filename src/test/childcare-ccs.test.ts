import { describe, it, expect } from "vitest";
import {
  calculateCcsForSession,
  computeActivityBand,
  lookupRateBand,
  ACTIVITY_BAND_HOURS,
} from "@/lib/childcare-ccs";

describe("childcare CCS — activity band", () => {
  it("maps fortnightly hours into bands", () => {
    expect(computeActivityBand(0)).toBe("0-8");
    expect(computeActivityBand(7.99)).toBe("0-8");
    expect(computeActivityBand(8)).toBe("8-16");
    expect(computeActivityBand(15.5)).toBe("8-16");
    expect(computeActivityBand(16)).toBe("16-48");
    expect(computeActivityBand(47.99)).toBe("16-48");
    expect(computeActivityBand(48)).toBe("48+");
    expect(computeActivityBand(120)).toBe("48+");
  });
});

describe("childcare CCS — rate band lookup", () => {
  it("returns 90% band for very low income LDC", () => {
    const band = lookupRateBand("ldc", 5_000_000);
    expect(band?.ccsPercent).toBe(90);
    expect(band?.hourlyCapCents).toBe(1466);
  });

  it("returns 50% band for middle income LDC", () => {
    const band = lookupRateBand("ldc", 40_000_000);
    expect(band?.ccsPercent).toBe(50);
  });

  it("returns 0% band above the cut-off", () => {
    const band = lookupRateBand("ldc", 70_000_000);
    expect(band?.ccsPercent).toBe(0);
  });

  it("uses OSHC cap for OSHC service type", () => {
    const band = lookupRateBand("oshc", 5_000_000);
    expect(band?.hourlyCapCents).toBe(1283);
  });

  it("returns null for unsupported service type with no rows", () => {
    expect(lookupRateBand("fdc", 5_000_000)).toBeNull();
  });
});

describe("childcare CCS — session calculation", () => {
  const baseInput = {
    serviceType: "ldc" as const,
    combinedFamilyIncomeCents: 5_000_000, // 90% band
    sessionHours: 10,
    sessionFeeCents: 13_000, // $130 fee, $13/hr (under $14.66 cap)
    fortnightHoursUsed: 0,
    activityBand: "16-48" as const, // 72 hrs entitlement
  };

  it("calculates 90% subsidy for full session under cap", () => {
    const r = calculateCcsForSession(baseInput);
    // subsidy = 1300 c/hr * 10 hrs * 0.90 = 11,700c
    expect(r.subsidyCents).toBe(11_700);
    expect(r.familyGapCents).toBe(1_300);
    expect(r.appliedPercent).toBe(90);
    expect(r.subsidisedHours).toBe(10);
    expect(r.unsubsidisedHours).toBe(0);
    expect(r.cappedHourlyRateCents).toBe(1_300);
  });

  it("caps hourly rate when fee exceeds the LDC cap", () => {
    const r = calculateCcsForSession({
      ...baseInput,
      sessionFeeCents: 20_000, // $20/hr — above $14.66 cap
    });
    // capped at 1466c/hr * 10 hrs * 0.90 = 13,194c
    expect(r.cappedHourlyRateCents).toBe(1_466);
    expect(r.subsidyCents).toBe(13_194);
    expect(r.familyGapCents).toBe(20_000 - 13_194);
    expect(r.reason).toBe("fee_above_hourly_cap");
  });

  it("returns zero subsidy when income is above threshold", () => {
    const r = calculateCcsForSession({ ...baseInput, combinedFamilyIncomeCents: 70_000_000 });
    expect(r.subsidyCents).toBe(0);
    expect(r.familyGapCents).toBe(13_000);
    expect(r.appliedPercent).toBe(0);
    expect(r.reason).toBe("income_above_threshold");
  });

  it("returns zero subsidy when fortnight cap already exhausted", () => {
    const r = calculateCcsForSession({
      ...baseInput,
      activityBand: "8-16", // 36 hrs cap
      fortnightHoursUsed: 36,
    });
    expect(r.subsidyCents).toBe(0);
    expect(r.subsidisedHours).toBe(0);
    expect(r.unsubsidisedHours).toBe(10);
    expect(r.reason).toBe("fortnight_cap_exhausted");
  });

  it("partially subsidises when session straddles the fortnight cap", () => {
    const r = calculateCcsForSession({
      ...baseInput,
      activityBand: "8-16", // 36 hrs cap
      fortnightHoursUsed: 30,
    });
    // 6 hrs left of entitlement, 4 hrs unsubsidised
    expect(r.subsidisedHours).toBe(6);
    expect(r.unsubsidisedHours).toBe(4);
    // subsidy = 1300 * 6 * 0.90 = 7,020
    expect(r.subsidyCents).toBe(7_020);
    expect(r.familyGapCents).toBe(13_000 - 7_020);
    expect(r.reason).toBe("partial_fortnight_cap");
  });

  it("0-8 activity band yields zero subsidised hours", () => {
    const r = calculateCcsForSession({ ...baseInput, activityBand: "0-8" });
    expect(r.subsidyCents).toBe(0);
    expect(r.subsidisedHours).toBe(0);
    expect(r.reason).toBe("fortnight_cap_exhausted");
  });

  it("guards against invalid input", () => {
    const r = calculateCcsForSession({ ...baseInput, sessionHours: 0 });
    expect(r.subsidyCents).toBe(0);
    expect(r.reason).toBe("invalid_input");
  });

  it("activity band hour map matches AU policy", () => {
    expect(ACTIVITY_BAND_HOURS["0-8"]).toBe(0);
    expect(ACTIVITY_BAND_HOURS["8-16"]).toBe(36);
    expect(ACTIVITY_BAND_HOURS["16-48"]).toBe(72);
    expect(ACTIVITY_BAND_HOURS["48+"]).toBe(100);
  });
});

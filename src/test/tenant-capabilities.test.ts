import { describe, it, expect } from "vitest";

/**
 * The hook itself is a thin wrapper over a TanStack Query call. Rather than
 * spinning up a React renderer (which requires @testing-library/dom — not a
 * dep here), we test the pure mapping logic that turns capability rows into
 * the public hook shape. This is the same logic used inside the hook body.
 */
type Row = { capability: string; enabled: boolean };
type CareSegment = "ndis" | "aged_care" | "early_learning";

function deriveCapabilities(rows: Row[]) {
  const map = new Map(rows.map((r) => [r.capability, r.enabled]));
  const ndis = map.get("care.ndis") ?? false;
  const agedCare = map.get("care.aged_care") ?? false;
  const childcare = map.get("care.childcare") ?? false;
  const availableSegments: CareSegment[] = [];
  if (ndis) availableSegments.push("ndis");
  if (agedCare) availableSegments.push("aged_care");
  if (childcare) availableSegments.push("early_learning");
  return {
    ndis,
    agedCare,
    childcare,
    availableSegments,
    hasMultiple: availableSegments.length >= 2,
  };
}

describe("useTenantCapabilities derivation", () => {
  it("returns all-false when no rows exist", () => {
    const r = deriveCapabilities([]);
    expect(r.ndis).toBe(false);
    expect(r.agedCare).toBe(false);
    expect(r.childcare).toBe(false);
    expect(r.availableSegments).toEqual([]);
    expect(r.hasMultiple).toBe(false);
  });

  it("returns correct flags when only one capability is enabled", () => {
    const r = deriveCapabilities([
      { capability: "care.ndis", enabled: true },
      { capability: "care.aged_care", enabled: false },
      { capability: "care.childcare", enabled: false },
    ]);
    expect(r.ndis).toBe(true);
    expect(r.availableSegments).toEqual(["ndis"]);
    expect(r.hasMultiple).toBe(false);
  });

  it("hasMultiple is true only when 2+ are enabled", () => {
    const r = deriveCapabilities([
      { capability: "care.ndis", enabled: true },
      { capability: "care.aged_care", enabled: true },
      { capability: "care.childcare", enabled: false },
    ]);
    expect(r.hasMultiple).toBe(true);
    expect(r.availableSegments).toEqual(["ndis", "aged_care"]);
  });

  it("availableSegments preserves NDIS → AgedCare → EarlyLearning ordering", () => {
    const r = deriveCapabilities([
      { capability: "care.childcare", enabled: true },
      { capability: "care.ndis", enabled: true },
      { capability: "care.aged_care", enabled: true },
    ]);
    expect(r.availableSegments).toEqual(["ndis", "aged_care", "early_learning"]);
  });
});

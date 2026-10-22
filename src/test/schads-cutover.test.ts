// E2E #15 — Payroll → Award Cutover for tenants created after 24 Jul 2026.
import { describe, it, expect } from "vitest";
import { cutoverView, mappingMissingFields, parseWholeNumber } from "@/lib/schads-cutover";
import { computeRateReadiness } from "@/lib/schads-engine";

const onAward = computeRateReadiness([{ source: "award_default", is_active: true }]);
const legacy = computeRateReadiness([
  { source: "legacy", is_active: true },
  { source: "award_default", is_active: false },
]);
const dormantAward = computeRateReadiness([{ source: "award_default", is_active: false }]);
const nothing = computeRateReadiness([]);

describe("mappingMissingFields — a provisional row is never completed for the admin", () => {
  it("names every empty field of a fresh provisional row (stream never on the employee record)", () => {
    expect(mappingMissingFields({ stream: null, classification_level: null, pay_point: 1, employment_type: null }))
      .toEqual(["award stream", "level", "employment type"]);
  });
  it("a row copied from a complete employee record still needs the stream", () => {
    expect(mappingMissingFields({ stream: null, classification_level: 2, pay_point: 1, employment_type: "casual" }))
      .toEqual(["award stream"]);
  });
  it("complete when every coordinate is set", () => {
    expect(mappingMissingFields({ stream: "sacs", classification_level: 2, pay_point: 1, employment_type: "casual" })).toEqual([]);
  });
  it("a zero / missing pay point or level is missing, not defaulted", () => {
    expect(mappingMissingFields({ stream: "sacs", classification_level: 0, pay_point: null, employment_type: "casual" }))
      .toEqual(["level", "pay point"]);
  });
});

describe("parseWholeNumber", () => {
  it("empty input is null (Set level), never 1", () => {
    expect(parseWholeNumber("")).toBeNull();
    expect(parseWholeNumber("  ")).toBeNull();
  });
  it("only whole numbers ≥ 1", () => {
    expect(parseWholeNumber("3")).toBe(3);
    expect(parseWholeNumber("2.5")).toBeNull();
    expect(parseWholeNumber("0")).toBeNull();
    expect(parseWholeNumber("x")).toBeNull();
  });
});

describe("cutoverView — the screen tells the truth about the tenant's state", () => {
  it("the E2E state: 8 active workers, 0 rows — the gap is reported (not 'No active workers')", () => {
    const v = cutoverView(onAward, 0, 0, 8);
    expect(v.missingRows).toBe(8);
  });

  it("a tenant already on the award gets no cutover button (nothing to cut over)", () => {
    const v = cutoverView(onAward, 8, 0, 8);
    expect(v.mode).toBe("on_award");
    expect(v.showCutover).toBe(false);
    expect(v.detail).toMatch(/no cutover is needed/);
  });

  it("a tenant on legacy rates can cut over only when every active worker is confirmed", () => {
    expect(cutoverView(legacy, 8, 7, 8).canCutover).toBe(false);
    expect(cutoverView(legacy, 7, 7, 8).canCutover).toBe(false); // a worker without a row blocks it
    const v = cutoverView(legacy, 8, 8, 8);
    expect(v.mode).toBe("needs_cutover");
    expect(v.showCutover && v.canCutover).toBe(true);
  });

  it("dormant award rows also go through the cutover (it activates them)", () => {
    expect(cutoverView(dormantAward, 1, 1, 1).mode).toBe("needs_cutover");
  });

  it("no award schedule at all: says so and offers loading it, never a disabled cutover", () => {
    const v = cutoverView(nothing, 2, 0, 2);
    expect(v.mode).toBe("no_award_rates");
    expect(v.showCutover).toBe(false);
    expect(v.headline).toMatch(/No SCHADS award rates loaded/);
  });
});

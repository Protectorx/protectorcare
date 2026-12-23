import { describe, it, expect } from "vitest";
import { categoryForTypeOn, categoryChanges, type SahServiceTypePeriod } from "@/lib/sah-service-types";

// Mirrors the seed in 20261223140100_sah_contribution_category_by_service_date.sql for two types.
const periods: SahServiceTypePeriod[] = [
  { service_type: "personal_care", contribution_category: "independence", effective_from: "2025-11-01", effective_to: "2026-09-30" },
  { service_type: "personal_care", contribution_category: "clinical", effective_from: "2026-10-01", effective_to: null },
  { service_type: "domestic_assistance", contribution_category: "everyday_living", effective_from: "2025-11-01", effective_to: null },
];

describe("categoryForTypeOn", () => {
  it("personal care is Independence on 30 Sep 2026 and Clinical from 1 Oct 2026", () => {
    expect(categoryForTypeOn(periods, "personal_care", "2026-09-30")).toBe("independence");
    expect(categoryForTypeOn(periods, "personal_care", "2026-10-01")).toBe("clinical");
    expect(categoryForTypeOn(periods, "personal_care", "2026-12-23")).toBe("clinical");
  });
  it("has no category before Support at Home, for no type, or for an unknown type", () => {
    expect(categoryForTypeOn(periods, "personal_care", "2025-10-31")).toBeNull();
    expect(categoryForTypeOn(periods, null, "2026-10-01")).toBeNull();
    expect(categoryForTypeOn(periods, "nope", "2026-10-01")).toBeNull();
  });
});

describe("categoryChanges", () => {
  it("lists personal care's move on 1 Oct 2026 and nothing for an unchanged type", () => {
    expect(categoryChanges(periods, "personal_care")).toEqual([{ from: "2026-10-01", category: "clinical" }]);
    expect(categoryChanges(periods, "domestic_assistance")).toEqual([]);
  });
});

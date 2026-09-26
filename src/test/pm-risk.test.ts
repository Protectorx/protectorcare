import { describe, expect, it } from "vitest";
import { manifestLine, riskTag } from "@/lib/pm-risk";

describe("riskTag", () => {
  it("suggests a hold from 50 and calls lower scores low", () => {
    expect(riskTag(82)).toEqual({ label: "Hold suggested", tone: "accent" });
    expect(riskTag(50).label).toBe("Hold suggested");
    expect(riskTag(49).label).toBe("Low");
    expect(riskTag(34).label).toBe("Low");
    expect(riskTag(10)).toEqual({ label: "Low", tone: "neutral" });
  });
});

describe("manifestLine", () => {
  it("lists the heaviest evidence first", () => {
    expect(manifestLine([
      { code: "new_provider", weight: 10, text: "new provider relationship (first 90 days)" },
      { code: "over_cap", weight: 35, text: "rate 8.3% above the NDIS price limit" },
      { code: "within_caps", weight: 0, text: "all line items within the price limits" },
    ])).toBe("Manifest: rate 8.3% above the NDIS price limit · new provider relationship (first 90 days) · all line items within the price limits.");
    expect(manifestLine([])).toBe("Manifest: no signals.");
  });
});

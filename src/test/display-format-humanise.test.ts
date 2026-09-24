import { describe, it, expect } from "vitest";
import { humanise, ellipsise, HUMANISED_LABELS } from "@/lib/display-format";

// The contract: no raw enum, snake_case value or internal codename may reach a screen a
// coordinator, participant or family member reads.

describe("humanise", () => {
  it("turns snake_case into a sentence", () => {
    expect(humanise("property_damage")).toBe("Property damage");
    expect(humanise("investigating")).toBe("Investigating");
    expect(humanise("follow_up_required")).toBe("Follow up required");
  });

  it("uses the curated label for values whose plain form is wrong or is jargon", () => {
    expect(humanise("pending_review")).toBe("Awaiting review");
    expect(humanise("needs_triage")).toBe("Needs triage");
    expect(humanise("restrictive_practice")).toBe("Restrictive practice");
    expect(humanise("tier_c_handoff")).toBe("Specialist clinic handoff");
    expect(humanise("aged_care")).toBe("Aged care");
  });

  it("keeps care-sector acronyms upper-case, wherever they sit", () => {
    expect(humanise("ndis")).toBe("NDIS");
    expect(humanise("ndis_plan_review")).toBe("NDIS plan review");
    expect(humanise("awaiting_ndia_response")).toBe("Awaiting NDIA response");
    expect(humanise("sirs")).toBe("SIRS");
  });

  it("never emits Title Case mid-sentence (only the first word is capitalised)", () => {
    expect(humanise("under_review_by_manager")).toBe("Under review by manager");
  });

  it("handles camelCase, kebab-case and dotted keys", () => {
    expect(humanise("planStartDate")).toBe("Plan start date");
    expect(humanise("near-miss")).toBe("Near miss");
    expect(humanise("incident.follow_up")).toBe("Incident follow up");
  });

  it("is case-insensitive about the stored value", () => {
    expect(humanise("PENDING_REVIEW")).toBe("Awaiting review");
    expect(humanise("Open")).toBe("Open");
  });

  it("renders an em dash for empty values, and honours a custom fallback", () => {
    expect(humanise(null)).toBe("—");
    expect(humanise(undefined)).toBe("—");
    expect(humanise("")).toBe("—");
    expect(humanise("   ")).toBe("—");
    expect(humanise(null, "report")).toBe("report");
  });

  it("leaves an already-human label alone", () => {
    expect(humanise("Needs triage")).toBe("Needs triage");
  });

  it("curated labels never contain an underscore (they are the user-facing copy)", () => {
    for (const label of Object.values(HUMANISED_LABELS)) {
      expect(label).not.toMatch(/_/);
    }
  });
});

describe("ellipsise", () => {
  it("leaves short labels untouched", () => {
    expect(ellipsise("Core supports", 24)).toBe("Core supports");
    expect(ellipsise("exactly-ten", 11)).toBe("exactly-ten");
  });

  it("truncates long labels to the budget, ellipsis included", () => {
    const out = ellipsise("Assistance with social and community participation", 24);
    expect(out.length).toBeLessThanOrEqual(24);
    expect(out.endsWith("…")).toBe(true);
    expect(out).toBe("Assistance with social…");
  });

  it("does not leave a dangling space before the ellipsis", () => {
    expect(ellipsise("Improved daily living", 9)).toBe("Improved…");
  });

  it("copes with empty and degenerate input", () => {
    expect(ellipsise(null, 10)).toBe("");
    expect(ellipsise("anything", 0)).toBe("");
  });
});

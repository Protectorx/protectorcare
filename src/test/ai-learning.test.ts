import { describe, it, expect } from "vitest";
import { buildCorrectionHint, shouldAutoApprove, type AiFlowStats } from "@/lib/ai-learning";

const stats = (over: Partial<AiFlowStats>): AiFlowStats => ({
  flow: "care_plan_extraction",
  samples: 0, approved: 0, rejected: 0, auto_approved: 0,
  approval_rate: null, is_trained: false, recent_corrections: [],
  ...over,
});

describe("buildCorrectionHint", () => {
  it("returns empty string when there are no corrections", () => {
    expect(buildCorrectionHint(null)).toBe("");
    expect(buildCorrectionHint(stats({ recent_corrections: [] }))).toBe("");
  });
  it("formats recent corrections as a numbered do-not-repeat list", () => {
    const hint = buildCorrectionHint(stats({ recent_corrections: ["end date was wrong", "missing pricing"] }));
    expect(hint).toContain("LEARN FROM PAST REVIEWER CORRECTIONS");
    expect(hint).toContain("1. end date was wrong");
    expect(hint).toContain("2. missing pricing");
  });
  it("uppercases a custom label", () => {
    const hint = buildCorrectionHint(stats({ recent_corrections: ["x"] }), "hcp price fixes");
    expect(hint).toContain("LEARN FROM HCP PRICE FIXES");
  });
});

describe("shouldAutoApprove", () => {
  it("requires the flow to be trained", () => {
    expect(shouldAutoApprove(stats({ is_trained: false }), 0.99)).toBe(false);
  });
  it("requires confidence at or above the threshold", () => {
    expect(shouldAutoApprove(stats({ is_trained: true }), 0.89)).toBe(false);
    expect(shouldAutoApprove(stats({ is_trained: true }), 0.9)).toBe(true);
    expect(shouldAutoApprove(stats({ is_trained: true }), 0.95)).toBe(true);
  });
  it("handles missing confidence and null stats safely", () => {
    expect(shouldAutoApprove(stats({ is_trained: true }), null)).toBe(false);
    expect(shouldAutoApprove(stats({ is_trained: true }), undefined)).toBe(false);
    expect(shouldAutoApprove(null, 0.99)).toBe(false);
  });
  it("respects a custom minimum confidence", () => {
    expect(shouldAutoApprove(stats({ is_trained: true }), 0.8, 0.75)).toBe(true);
    expect(shouldAutoApprove(stats({ is_trained: true }), 0.7, 0.75)).toBe(false);
  });
});

import { describe, it, expect } from "vitest";
import {
  buildCorrectionHint,
  shouldAutoApprove,
  trainingProgress,
  type AiFlowStats,
} from "@/lib/ai-learning";

const stats = (over: Partial<AiFlowStats>): AiFlowStats => ({
  flow: "care_plan_extraction",
  samples: 0, approved: 0, rejected: 0, auto_approved: 0,
  approval_rate: null, is_trained: false, recent_corrections: [],
  confirmed_clean: 0, confirmations_required: 500, top_corrected_fields: [],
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
  it("prefers the per-field correction log, naming the field and the right answer", () => {
    const hint = buildCorrectionHint(stats({
      recent_corrections: ["some free text"],
      top_corrected_fields: [
        { field: "total_budget", corrections: 3, example_ai: "50000", example_human: "52000" },
        { field: "medications", corrections: 1 },
      ],
    }));
    expect(hint).toContain("FIELDS YOU HAVE GOT WRONG BEFORE");
    expect(hint).toContain("total_budget");
    expect(hint).toContain('the correct value was "52000"');
    expect(hint).toContain("medications");
    // the sharper per-field hint replaces the vaguer free-text one
    expect(hint).not.toContain("some free text");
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
  it("NEVER auto-approves when clinical fields are present, however confident or trained", () => {
    expect(shouldAutoApprove(stats({ is_trained: true }), 1, 0.9, true)).toBe(false);
    expect(shouldAutoApprove(stats({ is_trained: true }), 0.99, 0.5, true)).toBe(false);
  });
});

describe("trainingProgress", () => {
  it("reports progress toward the 500-confirmation gate", () => {
    const p = trainingProgress(stats({ confirmed_clean: 312 }));
    expect(p).toMatchObject({ done: 312, required: 500 });
    expect(p.label).toContain("312 of 500");
  });
  it("says the flow is trained once the gate is reached, but flags the clinical carve-out", () => {
    const p = trainingProgress(stats({ confirmed_clean: 500, is_trained: true }));
    expect(p.label).toContain("Trained");
    expect(p.label).toContain("clinical");
  });
  it("treats missing stats as no progress", () => {
    expect(trainingProgress(null)).toMatchObject({ done: 0, required: 500 });
  });
});

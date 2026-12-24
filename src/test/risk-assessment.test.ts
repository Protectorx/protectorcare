import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  ASSESSMENT_TYPES, HAZARD_CATEGORIES, AT_RISK, ALL_REVIEW_REASONS, REVIEW_REASONS, riskRating, overallRating,
  hazardProblems, hazardsPayload, reviewState, defaultReviewDue, addDays, emptyHazard, DUE_SOON_DAYS, MAX_HAZARDS,
} from "@/lib/risk-assessment";

/**
 * The risk-assessment screen rates hazards and offers choices before the database sees them. If the two
 * disagree, the screen shows a rating the database will not store, or offers a value it will refuse. These
 * tests read the migration and pin the TypeScript vocabulary and matrix to the SQL.
 */
const MIGRATION = readFileSync(
  join(process.cwd(), "supabase", "migrations", "20261223120000_client_risk_assessments.sql"), "utf8");

/** The quoted values of the `check (<column> in (...))` list for a column. */
function checkList(column: string): string[] {
  const m = MIGRATION.match(new RegExp(`${column} text not null default '[a-z_]+' check \\(${column} in \\(([^)]*)\\)\\)`, "s"));
  expect(m, `could not find the check list of ${column}`).not.toBeNull();
  return [...m![1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]);
}

describe("risk assessment vocabulary mirrors the database", () => {
  it("assessment types", () => {
    expect(ASSESSMENT_TYPES.map((t) => t.value)).toEqual(checkList("assessment_type"));
  });
  it("hazard categories", () => {
    expect(HAZARD_CATEGORIES.map((t) => t.value)).toEqual(checkList("category"));
  });
  it("review reasons (a review can start for any but 'initial')", () => {
    expect(ALL_REVIEW_REASONS.map((t) => t.value)).toEqual(checkList("review_reason"));
    expect(REVIEW_REASONS.map((r) => r.value)).not.toContain("initial");
    const startReview = MIGRATION.match(/coalesce\(_reason, ''\) not in \(([^)]*)\)/);
    expect(startReview).not.toBeNull();
    expect([...startReview![1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1])).toEqual(REVIEW_REASONS.map((r) => r.value));
  });
  it("who is at risk", () => {
    expect(MIGRATION).toContain(`at_risk <@ array[${AT_RISK.map((a) => `'${a.value}'`).join(", ")}]::text[]`);
  });
  it("the alert window and the hazard limit", () => {
    expect(MIGRATION).toContain(`continue when v_days > ${DUE_SOON_DAYS};`);
    expect(MIGRATION).toContain(`jsonb_array_length(_hazards) > ${MAX_HAZARDS}`);
  });
  it("the matrix thresholds", () => {
    expect(MIGRATION).toMatch(/when _score <= 4 then 'low'\s+when _score <= 9 then 'medium'\s+when _score <= 16 then 'high'\s+else 'extreme'/);
    // the generated residual_rating column uses the same thresholds
    expect(MIGRATION).toMatch(/residual_consequence <= 4 then 'low'\s+when residual_likelihood \* residual_consequence <= 9 then 'medium'\s+when residual_likelihood \* residual_consequence <= 16 then 'high'\s+else 'extreme'/);
  });
});

describe("riskRating", () => {
  it("rates every product of the 5 x 5 matrix", () => {
    const got: Record<number, string | null> = {};
    for (let l = 1; l <= 5; l++) for (let c = 1; c <= 5; c++) got[l * c] = riskRating(l * c);
    expect(got).toEqual({
      1: "low", 2: "low", 3: "low", 4: "low", 5: "medium", 6: "medium", 8: "medium", 9: "medium",
      10: "high", 12: "high", 15: "high", 16: "high", 20: "extreme", 25: "extreme",
    });
  });
  it("refuses scores outside the matrix", () => {
    expect(riskRating(0)).toBeNull();
    expect(riskRating(26)).toBeNull();
    expect(riskRating(2.5)).toBeNull();
  });
});

describe("overallRating", () => {
  it("is the worst residual rating", () => {
    expect(overallRating([
      { residual_likelihood: 2, residual_consequence: 3 },
      { residual_likelihood: 4, residual_consequence: 4 },
      { residual_likelihood: 1, residual_consequence: 1 },
    ])).toBe("high");
  });
  it("is null with no hazards", () => {
    expect(overallRating([])).toBeNull();
  });
});

describe("hazardProblems", () => {
  it("accepts a complete hazard", () => {
    expect(hazardProblems({ ...emptyHazard(), hazard: "Falls in the shower" })).toEqual([]);
  });
  it("needs words, someone at risk, and no worse risk after controls", () => {
    expect(hazardProblems({ ...emptyHazard(), hazard: " " })).toContain("Describe the hazard.");
    expect(hazardProblems({ ...emptyHazard(), hazard: "x", at_risk: [] })).toContain("Say who is at risk.");
    expect(hazardProblems({ ...emptyHazard(), hazard: "x", likelihood: 1, consequence: 2, residual_likelihood: 2, residual_consequence: 2 }))
      .toContain("The risk after controls cannot be higher than before.");
    expect(hazardProblems({ ...emptyHazard(), hazard: "x", likelihood: 7 })).toContain("Likelihood and consequence are each 1 to 5.");
  });
});

describe("hazardsPayload", () => {
  it("trims text and sends blanks as null", () => {
    expect(hazardsPayload([{ ...emptyHazard(), hazard: "  Falls ", controls: " ", responsible: " Team leader " }])).toEqual([
      { hazard: "Falls", category: "other", at_risk: ["client"], likelihood: 3, consequence: 3, controls: null,
        residual_likelihood: 2, residual_consequence: 3, responsible: "Team leader" },
    ]);
  });
});

describe("review dates", () => {
  it("adds months as the database does, clamping to the month's end", () => {
    expect(defaultReviewDue("2026-12-23", 12)).toBe("2027-12-23");
    expect(defaultReviewDue("2027-01-31", 1)).toBe("2027-02-28");
    expect(defaultReviewDue("2028-01-31", 1)).toBe("2028-02-29");
    expect(defaultReviewDue("2026-08-31", 6)).toBe("2027-02-28");
  });
  it("tells overdue, due within the alert window, and later apart", () => {
    expect(reviewState("2026-12-22", "2026-12-23")).toBe("overdue");
    expect(reviewState("2026-12-23", "2026-12-23")).toBe("due_soon");
    expect(reviewState(addDays("2026-12-23", 14), "2026-12-23")).toBe("due_soon");
    expect(reviewState(addDays("2026-12-23", 15), "2026-12-23")).toBe("ok");
    expect(reviewState(null, "2026-12-23")).toBe("none");
  });
});

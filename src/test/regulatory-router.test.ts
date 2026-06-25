/**
 * Unit tests for regulatory routing logic — pure functions only.
 * Trigger-level integration is exercised by the existing in-DB constraint
 * checks; this file documents the priority + SLA matrix.
 */
import { describe, it, expect } from "vitest";

type Program = "childcare" | "ndis" | "aged_care";
type Regulator = "acecqa" | "ndis_commission" | "sirs";

const REPORTABLE_TYPES = new Set([
  "death", "serious_injury", "abuse", "neglect", "assault",
  "missing_child", "missing_person", "sexual_misconduct",
  "restrictive_practice", "medication_error", "unauthorised_use_of_restraint",
]);
const SERIOUS_SEVERITIES = new Set(["high", "critical", "serious"]);
const P1_TYPES = new Set([
  "death", "serious_injury", "abuse", "assault",
  "missing_child", "missing_person", "sexual_misconduct",
]);

function isReportable(type: string, severity: string): boolean {
  return SERIOUS_SEVERITIES.has(severity) || REPORTABLE_TYPES.has(type);
}

function regulatorFor(program: Program): Regulator {
  return program === "childcare" ? "acecqa"
       : program === "ndis"      ? "ndis_commission"
       : "sirs";
}

function priorityFor(type: string, severity: string): 1 | 2 {
  if (severity === "critical" || severity === "serious") return 1;
  if (P1_TYPES.has(type)) return 1;
  return 2;
}

function dueOffsetHours(priority: 1 | 2, program: Program): number {
  if (priority === 1) return 24;
  return program === "aged_care" ? 30 * 24 : 7 * 24;
}

describe("regulatory router", () => {
  it("flags death as reportable regardless of severity", () => {
    expect(isReportable("death", "low")).toBe(true);
  });

  it("flags critical severity even for 'other' incidents", () => {
    expect(isReportable("other", "critical")).toBe(true);
  });

  it("ignores routine low-severity incidents", () => {
    expect(isReportable("other", "low")).toBe(false);
  });

  it("routes childcare → ACECQA, NDIS → NDIS Commission, aged_care → SIRS", () => {
    expect(regulatorFor("childcare")).toBe("acecqa");
    expect(regulatorFor("ndis")).toBe("ndis_commission");
    expect(regulatorFor("aged_care")).toBe("sirs");
  });

  it("treats death/serious_injury/abuse/missing as P1", () => {
    expect(priorityFor("death", "low")).toBe(1);
    expect(priorityFor("missing_child", "medium")).toBe(1);
    expect(priorityFor("abuse", "low")).toBe(1);
  });

  it("treats medication_error / restrictive_practice as P2 unless critical/serious severity", () => {
    expect(priorityFor("medication_error", "high")).toBe(2);     // 'high' is not critical/serious
    expect(priorityFor("medication_error", "critical")).toBe(1); // critical severity → P1
    expect(priorityFor("medication_error", "medium")).toBe(2);
    expect(priorityFor("restrictive_practice", "low")).toBe(2);
  });

  it("computes correct SLA hours per program & priority", () => {
    expect(dueOffsetHours(1, "childcare")).toBe(24);
    expect(dueOffsetHours(1, "ndis")).toBe(24);
    expect(dueOffsetHours(1, "aged_care")).toBe(24);

    expect(dueOffsetHours(2, "childcare")).toBe(168);   // 7 days
    expect(dueOffsetHours(2, "ndis")).toBe(168);        // 7 days
    expect(dueOffsetHours(2, "aged_care")).toBe(720);   // 30 days
  });
});

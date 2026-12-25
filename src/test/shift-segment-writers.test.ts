// C17C: the onboarding wizard files the client and their first shift under the chosen plan type. The database also sets
// an aged care client's shift that a writer leaves as NDIS (supabase/tests/shift_segment_follows_client_regression.sql);
// this pins the wizard's own writes.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { planTypeSegment } from "@/lib/segment-config";
import { join } from "node:path";

const wizard = readFileSync(join(process.cwd(), "src/components/onboarding/GuidedOnboardingWizard.tsx"), "utf8");

describe("the onboarding wizard's shift segment", () => {
  it("files the wizard's plan types under the right programme", () => {
    expect(planTypeSegment("hcp")).toBe("aged_care");
    expect(planTypeSegment("Support at Home")).toBe("aged_care");
    expect(planTypeSegment("ndis")).toBe("ndis");
    expect(planTypeSegment("private")).toBe("ndis");   // a private plan is not aged care
    expect(wizard).toContain(`const planSegment = planTypeSegment(planType);`);
  });
  it("files the client under the plan type's programme before the plan is written", () => {
    const step = wizard.slice(wizard.indexOf("const handleCarePlan"));
    const update = step.indexOf(`if (planType !== "private") await updateMutation("clients", createdClientId, { segment: planSegment });`);
    expect(update).toBeGreaterThan(0);
    expect(update).toBeLessThan(step.indexOf(`insertMutation("care_plans"`));
  });
  it("gives the plan and the first shift the same programme", () => {
    const insert = wizard.slice(wizard.indexOf(`from("client_shifts").insert({`));
    expect(insert.slice(0, insert.indexOf("});"))).toMatch(/\n\s+segment: planSegment,/);
    const plan = wizard.slice(wizard.indexOf(`insertMutation("care_plans"`));
    expect(plan.slice(0, plan.indexOf("});"))).toMatch(/\n\s+segment: planSegment,/);
  });
});

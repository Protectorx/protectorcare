import { describe, it, expect } from "vitest";
import { carePlanWriteFields, statedManagementType, UNSET_MANAGEMENT } from "@/lib/care-plan-form";

// E2E #14: the plan's billing classification is recorded from its programme + management type, so the
// manual form must write segment with plan_type and never invent a management type.
describe("care plan form → care_plans columns", () => {
  it("writes segment together with a claimable plan type", () => {
    expect(carePlanWriteFields("aged_care", UNSET_MANAGEMENT)).toEqual({ plan_type: "aged_care", segment: "aged_care", management_type: null });
    expect(carePlanWriteFields("ndis", "plan_managed")).toEqual({ plan_type: "ndis", segment: "ndis", management_type: "plan_managed" });
  });

  it("leaves the segment alone for a non-programme plan type", () => {
    expect(carePlanWriteFields("private", "plan_managed")).toEqual({ plan_type: "private", management_type: null });
  });

  it("never sends an unset or unknown management type, and only for NDIS", () => {
    expect(carePlanWriteFields("ndis", UNSET_MANAGEMENT).management_type).toBeNull();
    expect(carePlanWriteFields("ndis", "agency_managed").management_type).toBeNull();
    expect(carePlanWriteFields("ndis", null).management_type).toBeNull();
    expect(carePlanWriteFields("aged_care", "self_managed").management_type).toBeNull();
  });

  it("pre-fills a management type only when the document states one", () => {
    expect(statedManagementType("Plan managed by Acme Plan Partners")).toBe("plan_managed");
    expect(statedManagementType(null, "Funding is self-managed by the participant")).toBe("self_managed");
    expect(statedManagementType("NDIA managed")).toBe("ndia_managed");
    expect(statedManagementType("Agency-managed core supports")).toBe("ndia_managed");
    // A plan manager's name alone is not a statement of the management type.
    expect(statedManagementType("Acme Plan Partners")).toBe(UNSET_MANAGEMENT);
    // Mixed plans are left for the person to choose.
    expect(statedManagementType("Core is plan managed; capacity building is self managed")).toBe(UNSET_MANAGEMENT);
    expect(statedManagementType(undefined, "")).toBe(UNSET_MANAGEMENT);
  });
});

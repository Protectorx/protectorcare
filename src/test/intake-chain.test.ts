import { describe, it, expect } from "vitest";
import { approvalError, billingBlockLabel, billingWarnings, inviteText, summariseApprovals } from "@/lib/intake-chain";

describe("intake chain", () => {
  it("summarises a batch approval", () => {
    const s = summariseApprovals([
      { care_plan_id: "a", ok: true, shifts_activated: 3, service_agreement_id: "sa1",
        portal_invites: [{ kind: "client", record_id: "c1", name: "Ann", phone: "0400" }] },
      { care_plan_id: "b", ok: true, shifts_activated: 2, service_agreement_id: null, portal_invites: [] },
      { care_plan_id: "c", ok: false, error: "not_pending_review" },
    ]);
    expect(s).toMatchObject({ approved: 2, failed: 1, shifts: 5, agreements: 1 });
    expect(s.invites.map((i) => i.record_id)).toEqual(["c1"]);
  });

  it("maps approval errors", () => {
    expect(approvalError("approver_role_required")).toMatch(/manager or company admin/);
    expect(approvalError("something odd")).toBe("something odd");
    expect(approvalError(undefined)).toBe("Approval failed.");
  });

  it("writes a short invite text without AI wording", () => {
    const t = inviteText("Harbour Care", "Thomas Brown");
    expect(t).toMatch(/^Hi Thomas, Harbour Care/);
    expect(t).not.toMatch(/\bAI\b/);
    expect(inviteText(null, null)).toMatch(/^Your care provider/);
  });

  // E2E #14: an approved plan whose shifts can't be invoiced says what to fill in.
  it("turns the approval's billing readiness into warnings", () => {
    const w = billingWarnings([
      { care_plan_id: "a", ok: true, billing: { care_plan_id: "a", ready: true, config_key: "ndis.plan_managed" } },
      { care_plan_id: "b", ok: true, billing: { care_plan_id: "b", ready: false, missing: ["management_type"],
        message: "Set the NDIS plan management type (NDIA-managed, plan-managed or self-managed) on Sam's care plan" } },
      { care_plan_id: "c", ok: false, error: "not_pending_review", billing: { care_plan_id: "c", ready: false, message: "x" } },
      { care_plan_id: "d", ok: true, billing: { care_plan_id: "d", ready: false, message: null } },
      { care_plan_id: "e", ok: true },
    ]);
    expect(w).toHaveLength(2);
    expect(w[0]).toMatch(/plan management type/);
    expect(w[1]).toMatch(/can't be invoiced yet/);
  });

  it("labels a plan that can't be invoiced by what is missing", () => {
    expect(billingBlockLabel({ ready: true })).toBeNull();
    expect(billingBlockLabel(null)).toBeNull();
    expect(billingBlockLabel({ ready: false, missing: ["management_type"] })).toMatch(/plan management/);
    expect(billingBlockLabel({ ready: false, missing: ["programme"] })).toMatch(/programme/);
    expect(billingBlockLabel({ ready: false, missing: ["approval"] })).toBeNull();
    expect(billingBlockLabel({ ready: false, missing: [] })).toBe("Can't invoice shifts");
  });
});

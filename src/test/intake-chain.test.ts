import { describe, it, expect } from "vitest";
import { approvalError, inviteText, summariseApprovals } from "@/lib/intake-chain";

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
});

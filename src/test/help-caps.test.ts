// help-caps.ts: the help assistant's firm caps must be the workspace's own (EntityPortal / AppSidebar), so a
// guide is never offered for a section or action the person's workspace hides.
import { describe, expect, it } from "vitest";
import { helpEntityCaps, helpEntitySectionIds } from "@/lib/help/help-caps";
import { entitySections } from "@/lib/entity-sections";

const m = (entity_type: string, status: string, member_role: string) => ({ entity_type, status, member_role });

describe("helpEntityCaps", () => {
  it("pmAdmin needs an owner or admin of an ACTIVE plan-management firm", () => {
    expect(helpEntityCaps([m("plan_management", "active", "owner")])).toEqual({ hasPM: true, hasSC: false, pmAdmin: true, owner: true });
    expect(helpEntityCaps([m("plan_management", "active", "admin")]).pmAdmin).toBe(true);
    expect(helpEntityCaps([m("plan_management", "active", "member")])).toEqual({ hasPM: true, hasSC: false, pmAdmin: false, owner: false });
    expect(helpEntityCaps([m("plan_management", "onboarding", "owner")])).toEqual({ hasPM: true, hasSC: false, pmAdmin: false, owner: false });
    // An admin of a support-coordination firm administers a firm, but not a plan-management one.
    expect(helpEntityCaps([m("support_coordination", "active", "admin")])).toEqual({ hasPM: false, hasSC: true, pmAdmin: false, owner: true });
  });

  it("owner: any active firm administered, or a provider space owned (get_my_space)", () => {
    expect(helpEntityCaps([], { spaceOwner: true }).owner).toBe(true);
    expect(helpEntityCaps([], { spaceOwner: false }).owner).toBe(false);
    expect(helpEntityCaps([]).owner).toBe(false);
    // A missing member_role (an older row shape) is not an admin.
    expect(helpEntityCaps([{ entity_type: "plan_management", status: "active" }]).owner).toBe(false);
  });
});

describe("helpEntitySectionIds", () => {
  it("is the workspace's own section list for a firm member", () => {
    const rows = [m("plan_management", "active", "member")];
    const caps = helpEntityCaps(rows);
    expect(helpEntitySectionIds(rows, caps)).toEqual(entitySections(caps).map((s) => s.id));
    expect(helpEntitySectionIds(rows, caps)).toContain("claims");
    expect(helpEntitySectionIds(rows, caps)).not.toContain("invoices");
  });

  it("is empty for someone with no plan-management or support-coordination membership", () => {
    expect(helpEntitySectionIds([], helpEntityCaps([]))).toEqual([]);
    const provider = [m("provider", "active", "owner")];
    expect(helpEntitySectionIds(provider, helpEntityCaps(provider))).toEqual([]);
  });
});

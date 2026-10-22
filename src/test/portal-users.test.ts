import { describe, expect, it } from "vitest";
import { clientRows, coordinatorRows, entityRow, familyRows, familyScope, portalStats, workerRows } from "@/lib/portal-users";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const now = new Date("2026-09-25T00:00:00Z");

describe("portal users", () => {
  it("workers: active login, live invite, deactivated, never invited", () => {
    const rows = workerRows([
      { id: "a", full_name: "Alice", position: "Support worker", schads_level: "3.2", user_id: "u1", is_active: true },
      { id: "b", full_name: "Bob", position: null, user_id: null, is_active: true },
      { id: "c", full_name: "Carol", position: null, user_id: "u3", is_active: false },
      { id: "d", full_name: "Dana", position: null, user_id: null, is_active: true },
    ], [
      { employee_id: "b", created_at: "2026-09-20T00:00:00Z", used_at: null, expires_at: "2026-10-01T00:00:00Z" },
      { employee_id: "d", created_at: "2026-08-01T00:00:00Z", used_at: null, expires_at: "2026-08-08T00:00:00Z" }, // expired
    ], now);
    expect(rows.map((r) => r.status)).toEqual(["Active", "Invited", "Suspended", "No access"]);
    expect(rows[0].role).toBe("Support worker · SCHADS 3.2");
    expect(portalStats(rows)).toEqual({ active: 1, invited: 1, paused: 1, noAccess: 1 });
  });

  it("workers: a worker with no email on file says so (an invite needs one)", () => {
    const rows = workerRows([
      { id: "e", full_name: "Eve", position: null, user_id: null, is_active: true, email: null },
      { id: "f", full_name: "Finn", position: null, user_id: null, is_active: true, email: "f@x" },
    ], [], now);
    expect(rows.map((r) => r.access)).toEqual(["No email on file — add one to invite", "Not invited yet"]);
  });

  it("clients: login, no email, inactive", () => {
    const rows = clientRows([
      { id: "1", name: "Sarah", segment: "ndis", plan_management_type: "plan_managed", user_id: "u", email: "s@x", status: "active" },
      { id: "2", name: "James", segment: "ndis", plan_management_type: null, user_id: null, email: null, status: "active" },
      { id: "3", name: "Maria", segment: "aged_care", plan_management_type: null, user_id: null, email: "m@x", status: "inactive" },
    ], new Map([["1", 2]]));
    expect(rows.map((r) => r.status)).toEqual(["Active", "No access", "Suspended"]);
    expect(rows[0].access).toContain("2 family members");
    expect(rows[0].role).toBe("NDIS · plan-managed");
    expect(rows[1].access).toMatch(/No email/);
  });

  it("family: approval pending, revoked, active", () => {
    const rows = familyRows([
      { id: "f1", client_id: "1", name: "Karen", relationship: "Daughter", user_id: "u", is_active: true, approval_status: "approved", revoked_at: null, verified_at: null, access_scope: "full", access_scope_set_at: "2026-10-01T00:00:00Z" },
      { id: "f2", client_id: "1", name: "Wendy", relationship: null, user_id: null, is_active: true, approval_status: "pending", revoked_at: null, verified_at: null, access_scope: "care", access_scope_set_at: null },
      { id: "f3", client_id: "2", name: "Luis", relationship: "Son", user_id: null, is_active: true, approval_status: null, revoked_at: "2026-09-01T00:00:00Z", verified_at: null, access_scope: "care", access_scope_set_at: null },
    ], new Map([["1", "Sarah"]]));
    expect(rows.map((r) => r.status)).toEqual(["Active", "Pending", "Suspended"]);
    expect(rows[0].role).toBe("Daughter of Sarah");
  });

  // E2E #10: full-access and care-only contacts both read "Consented access to care updates".
  it("family: shows the participant's real sharing choice (full / care only / not chosen yet)", () => {
    const fam = (id: string, scope: string, setAt: string | null, user: string | null = "u") => ({
      id, client_id: "1", name: id, relationship: "Mother", user_id: user, is_active: true, approval_status: "approved",
      revoked_at: null, verified_at: null, access_scope: scope, access_scope_set_at: setAt,
    });
    const [karen, ben, ann, invited] = familyRows([
      fam("Karen", "full", "2026-10-01T00:00:00Z"),
      fam("Ben", "care", "2026-10-01T00:00:00Z"),
      fam("Ann", "care", null),
      fam("Iris", "full", "2026-10-02T00:00:00Z", null),
    ], new Map([["1", "Pat"]]));
    expect(karen.access).toBe("Full access — care updates, budget, statements, invoices & approvals");
    expect(ben.access).toBe("Care updates only — visits, care notes & wellbeing (no budget or invoices)");
    expect(karen.access).not.toBe(ben.access);
    expect(ann.access).toBe("Visits only — the participant hasn't chosen what to share yet");
    expect(invited.status).toBe("Invited");
    expect(invited.access).toBe("Access link sent — not yet opened · full access agreed");
    for (const r of [karen, ben, ann, invited]) expect(r.access).not.toMatch(/Consented access to care updates/);
  });

  it("familyScope: the choice counts only once it has been made", () => {
    expect(familyScope({ access_scope: "full", access_scope_set_at: "2026-10-01" })).toBe("full");
    expect(familyScope({ access_scope: "care", access_scope_set_at: "2026-10-01" })).toBe("care");
    // Defaults to 'care' before the participant decides — family then see visits only (server: _mportal_notes_shared).
    expect(familyScope({ access_scope: "care", access_scope_set_at: null })).toBe("undecided");
    expect(familyScope({ access_scope: null, access_scope_set_at: null })).toBe("undecided");
  });

  it("the Portals family read selects the scope columns", () => {
    const src = readFileSync(resolve(__dirname, "../hooks/use-portal-users.ts"), "utf8");
    expect(src).toMatch(/from\("family_portal_users"\)\s*\.select\("[^"]*access_scope, access_scope_set_at"\)/);
  });

  it("entities follow onboarding status, not just the active flag", () => {
    const base = { id: "e", name: "Firm", entity_type: "plan_management", status: "active", engaged: 2 };
    expect(entityRow({ ...base, onboarding_status: "invited" }, "PM", "x").status).toBe("Invited");
    expect(entityRow({ ...base, onboarding_status: "submitted" }, "PM", "x").status).toBe("Pending");
    const active = entityRow({ ...base, onboarding_status: "active" }, "PM", "Claims");
    expect(active.status).toBe("Active");
    expect(active.access).toBe("Claims · 2 participants");
    expect(entityRow({ ...base, engaged: -1, onboarding_status: "active" }, "Sub", "Own clients").access).toBe("Own clients");
    expect(coordinatorRows([{ user_id: "u", full_name: "Grace", clients: 14 }], [])[0].role).toBe("Support coordinator · caseload 14");
  });
});

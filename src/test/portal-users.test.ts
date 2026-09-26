import { describe, expect, it } from "vitest";
import { clientRows, coordinatorRows, entityRow, familyRows, portalStats, workerRows } from "@/lib/portal-users";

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
      { id: "f1", client_id: "1", name: "Karen", relationship: "Daughter", user_id: "u", is_active: true, approval_status: "approved", revoked_at: null, verified_at: null },
      { id: "f2", client_id: "1", name: "Wendy", relationship: null, user_id: null, is_active: true, approval_status: "pending", revoked_at: null, verified_at: null },
      { id: "f3", client_id: "2", name: "Luis", relationship: "Son", user_id: null, is_active: true, approval_status: null, revoked_at: "2026-09-01T00:00:00Z", verified_at: null },
    ], new Map([["1", "Sarah"]]));
    expect(rows.map((r) => r.status)).toEqual(["Active", "Pending", "Suspended"]);
    expect(rows[0].role).toBe("Daughter of Sarah");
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

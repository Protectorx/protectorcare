import { describe, it, expect } from "vitest";
import {
  bulkResultSummary, coordinationErrorMessage, employeeHomeRoute, filterCaseload, planStatusLabel,
  showsCoordinationNav, sortAlerts, sortCaseload, validateAssignmentForm, formatWindow, type CaseloadRow,
} from "@/lib/coordination";
import { landingRouteForRoles } from "@/pages/Login";

function row(p: Partial<CaseloadRow>): CaseloadRow {
  return {
    client_id: "c", client_name: "Client", preferred_name: null, segment: "ndis", assignment_id: "a",
    assignment_status: "current", start_date: "2026-09-01", end_date: null, plan_id: "p", plan_status: "active",
    plan_review_status: "active", plan_start_date: "2026-01-01", plan_end_date: "2027-01-01", days_to_plan_end: 200,
    goals_active: 2, goals_achieved: 0, active_medications: 0, open_incidents: 0, last_note_at: null, alerts: [], ...p,
  };
}

describe("landing route for coordinators", () => {
  it("sends a coordinator who does not deliver shifts to /coordination", () => {
    expect(landingRouteForRoles(["employee"], { active_assignments: 3, is_support_worker: false })).toBe("/coordination");
    expect(employeeHomeRoute({ active_assignments: 1, is_support_worker: false })).toBe("/coordination");
  });
  it("keeps support workers (even when they also coordinate) on the worker portal", () => {
    expect(landingRouteForRoles(["employee"], { active_assignments: 3, is_support_worker: true })).toBe("/worker");
  });
  it("keeps employees without assignments — or with an unknown lookup — on /worker", () => {
    expect(landingRouteForRoles(["employee"], { active_assignments: 0, is_support_worker: false })).toBe("/worker");
    expect(landingRouteForRoles(["employee"], null)).toBe("/worker");
    expect(landingRouteForRoles(["employee"])).toBe("/worker");
  });
  it("never changes the home of managers, admins or portal roles", () => {
    const coord = { active_assignments: 5, is_support_worker: false };
    expect(landingRouteForRoles(["manager"], coord)).toBe("/dashboard");
    expect(landingRouteForRoles(["company_admin", "employee"], coord)).toBe("/dashboard");
    expect(landingRouteForRoles(["family"], coord)).toBe("/family");
    expect(landingRouteForRoles(["auditor"], coord)).toBe("/auditor");
  });
});

describe("sidebar entry", () => {
  it("shows Coordination only with an active assignment", () => {
    expect(showsCoordinationNav({ active_assignments: 1 })).toBe(true);
    expect(showsCoordinationNav({ active_assignments: 0 })).toBe(false);
    expect(showsCoordinationNav(undefined)).toBe(false);
    expect(showsCoordinationNav(null)).toBe(false);
  });
});

describe("caseload ordering and filtering", () => {
  it("orders alerts most severe first", () => {
    const out = sortAlerts([
      { code: "a", severity: "low", label: "l" },
      { code: "b", severity: "high", label: "h" },
      { code: "c", severity: "medium", label: "m" },
    ]);
    expect(out.map((a) => a.severity)).toEqual(["high", "medium", "low"]);
  });

  it("puts current before upcoming, then high alerts, then by name", () => {
    const rows = [
      row({ client_id: "1", client_name: "Zed" }),
      row({ client_id: "2", client_name: "Amy", assignment_status: "upcoming" }),
      row({ client_id: "3", client_name: "Bob", alerts: [{ code: "no_active_plan", severity: "high", label: "No active care plan" }] }),
      row({ client_id: "4", client_name: "Cat" }),
    ];
    expect(sortCaseload(rows).map((r) => r.client_name)).toEqual(["Bob", "Cat", "Zed", "Amy"]);
  });

  it("filters by name, preferred name and alert text", () => {
    const rows = [
      row({ client_id: "1", client_name: "Sarah Mitchell", preferred_name: "Sal" }),
      row({ client_id: "2", client_name: "Peter Plan", alerts: [{ code: "plan_ending", severity: "medium", label: "Plan ends in 12 days" }] }),
    ];
    expect(filterCaseload(rows, "sal").map((r) => r.client_id)).toEqual(["1"]);
    expect(filterCaseload(rows, "ends in").map((r) => r.client_id)).toEqual(["2"]);
    expect(filterCaseload(rows, "  ")).toHaveLength(2);
  });

  it("words the plan status from real fields", () => {
    expect(planStatusLabel({ plan_id: null, plan_status: null, days_to_plan_end: null })).toBe("No active plan");
    expect(planStatusLabel({ plan_id: "p", plan_status: "active", days_to_plan_end: -3 })).toBe("Plan ended");
    expect(planStatusLabel({ plan_id: "p", plan_status: "active", days_to_plan_end: 30 })).toBe("Review due");
    expect(planStatusLabel({ plan_id: "p", plan_status: "active", days_to_plan_end: 200 })).toBe("Active");
  });
});

describe("assignment form + results", () => {
  it("validates like the server", () => {
    expect(validateAssignmentForm({ userId: "", startDate: "", endDate: "", notes: "" })).toEqual({
      userId: "Choose a coordinator.", startDate: "Choose a start date.",
    });
    expect(validateAssignmentForm({ userId: "u", startDate: "2026-10-02", endDate: "2026-10-01", notes: "" }).endDate).toBeTruthy();
    expect(validateAssignmentForm({ userId: "u", startDate: "2026-10-01", endDate: "2026-10-01", notes: "" })).toEqual({});
    expect(validateAssignmentForm({ userId: "u", startDate: "2026-10-01", endDate: "", notes: "x".repeat(1001) }).notes).toBeTruthy();
  });

  it("summarises a bulk assignment honestly, naming what was skipped", () => {
    const names: Record<string, string> = { a: "Amy", b: "Bob", c: "Cat" };
    const s = bulkResultSummary(
      { assigned: [{ client_id: "a" }], skipped: [{ client_id: "b", reason: "coordinator_already_assigned" }, { client_id: "c", reason: "client_not_found" }] },
      (id) => names[id],
    );
    expect(s).toEqual({ assigned: 1, skipped: 2, message: "1 participant assigned · already coordinated: Bob · not found: Cat" });
    expect(bulkResultSummary({ assigned: [], skipped: [] }, () => "").message).toBe("0 participants assigned");
  });

  it("maps server refusals to sentences", () => {
    expect(coordinationErrorMessage({ message: "not_an_eligible_coordinator" })).toMatch(/marked as a coordinator/);
    expect(coordinationErrorMessage({ message: "not_your_participant" })).toMatch(/isn't on your caseload/);
    expect(coordinationErrorMessage({ message: "coordinator_has_open_assignments" })).toMatch(/End those first/);
    expect(coordinationErrorMessage({ message: "care_plan_review_requires_manager" })).toMatch(/manager approves/);
    // Unknown errors fall through to the shared save-error wording (never blank).
    expect(coordinationErrorMessage({ message: "something odd happened" }).length).toBeGreaterThan(0);
  });

  it("formats an assignment window", () => {
    expect(formatWindow("2026-10-01", null)).toMatch(/^From 1 Oct 2026$/);
    expect(formatWindow("2026-10-01", "2026-12-31")).toBe("1 Oct 2026 – 31 Dec 2026");
  });
});

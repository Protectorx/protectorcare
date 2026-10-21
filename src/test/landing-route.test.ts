import { describe, it, expect } from "vitest";
import { landingRouteForRoles } from "@/pages/Login";

// Regression: auditor QA on 2026-07-26 — a logged-in auditor landed on /dashboard instead of
// /auditor. Root cause was the post-login role-loading race + a missing DashboardHome backstop, but
// this locks the underlying role→route table so a reorder can never send a portal role to the ops
// dashboard. Report: .gstack/qa-reports (portal QA sweep).

describe("landingRouteForRoles", () => {
  it("routes each portal-only role to its own portal, never the ops dashboard", () => {
    expect(landingRouteForRoles(["auditor"])).toBe("/auditor");
    expect(landingRouteForRoles(["family"])).toBe("/family");
    expect(landingRouteForRoles(["client"])).toBe("/client");
    expect(landingRouteForRoles(["partner"])).toBe("/entity");
    expect(landingRouteForRoles(["provider"])).toBe("/provider-portal");
    expect(landingRouteForRoles(["employee"])).toBe("/worker");
  });

  it("sends staff/admin roles to the dashboard", () => {
    expect(landingRouteForRoles(["platform_admin"])).toBe("/dashboard");
    expect(landingRouteForRoles(["company_admin"])).toBe("/dashboard");
    expect(landingRouteForRoles(["manager"])).toBe("/dashboard");
  });

  it("prefers staff access when a user is BOTH staff and a portal role (dual-role)", () => {
    // A company_admin who is also a family guardian must keep the full app, not be bounced to /family.
    expect(landingRouteForRoles(["company_admin", "family"])).toBe("/dashboard");
  });

  it("sends an approved subcontractor owner to the provider portal, PM/SC partners to /entity (E2E #2)", () => {
    // BR-1: an approved care-provider subcontractor works in its PRTCAS-managed space. A login approved
    // before the role fix can still carry the applicant-stage 'partner' next to 'provider'.
    expect(landingRouteForRoles(["partner", "provider"])).toBe("/provider-portal");
    expect(landingRouteForRoles(["provider", "partner"])).toBe("/provider-portal");
    // PM / SC firm members (and applicants still onboarding) only hold 'partner'.
    expect(landingRouteForRoles(["partner"])).toBe("/entity");
  });

  it("falls back to /dashboard while roles are still loading (empty set)", () => {
    // The known race: Login fires before roles resolve. DashboardHome is the backstop that
    // re-routes auditor/employee once roles arrive.
    expect(landingRouteForRoles([])).toBe("/dashboard");
  });
});

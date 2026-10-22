// E2E bug #19: a signed-in admin / PM / SC / PRTCAS admin reloading a back-office page on a phone was
// sent to the worker PIN login, because the phone redirect ran before the session was restored.
import { describe, expect, it } from "vitest";
import { mobileRedirectTarget, type MobileRedirectInput } from "@/lib/mobile-redirect";

const phone = (over: Partial<MobileRedirectInput>): MobileRedirectInput => ({
  path: "/dashboard",
  isMobile: true,
  forceDesktop: false,
  authLoading: false,
  signedIn: true,
  roles: [],
  loadError: false,
  hasPinSession: false,
  ...over,
});

describe("mobileRedirectTarget (bug #19)", () => {
  it("decides nothing while the session is being restored (the reload race)", () => {
    // On a reload user is null and roles are [] until the auth bootstrap finishes.
    expect(mobileRedirectTarget(phone({ authLoading: true, signedIn: false }))).toBeNull();
    expect(mobileRedirectTarget(phone({ authLoading: true, signedIn: true, roles: [] }))).toBeNull();
    expect(mobileRedirectTarget(phone({ authLoading: true, signedIn: false, hasPinSession: true }))).toBeNull();
  });

  it.each([
    ["company_admin", "/dashboard"],
    ["manager", "/planning"],
    ["platform_admin", "/admin"],
    ["platform_admin", "/prtcas-approvals"],
    ["partner", "/client-management"],
    ["viewer", "/reporting"],
  ])("keeps a signed-in %s on %s at phone width", (role, path) => {
    expect(mobileRedirectTarget(phone({ path, roles: [role] }))).toBeNull();
    // Staff who are also rostered as workers are still staff.
    expect(mobileRedirectTarget(phone({ path, roles: [role, "employee"], hasPinSession: true }))).toBeNull();
  });

  it("keeps a signed-in user with no role yet (onboarding) on the back office", () => {
    expect(mobileRedirectTarget(phone({ roles: [] }))).toBeNull();
  });

  it("does not guess when the roles could not be loaded", () => {
    expect(mobileRedirectTarget(phone({ roles: [], loadError: true }))).toBeNull();
  });

  it("moves a worker: PIN session → worker app, browser login only → responsive /worker", () => {
    expect(mobileRedirectTarget(phone({ roles: ["employee"], hasPinSession: true }))).toBe("/m/today");
    expect(mobileRedirectTarget(phone({ roles: ["employee"] }))).toBe("/worker");
    expect(mobileRedirectTarget(phone({ path: "/worker", roles: ["employee"] }))).toBeNull();
    expect(mobileRedirectTarget(phone({ path: "/worker/shifts", roles: ["employee"] }))).toBeNull();
  });

  it("logged out: a worker device or a worker link opens the worker sign-in", () => {
    expect(mobileRedirectTarget(phone({ signedIn: false, hasPinSession: true }))).toBe("/m/today");
    expect(mobileRedirectTarget(phone({ signedIn: false, path: "/worker" }))).toBe("/m/today");
  });

  it("logged out on a back-office link: left to the page guard (staff sign-in), not the worker PIN login", () => {
    expect(mobileRedirectTarget(phone({ signedIn: false, path: "/dashboard" }))).toBeNull();
    expect(mobileRedirectTarget(phone({ signedIn: false, path: "/settings" }))).toBeNull();
  });

  it("never redirects on desktop, with ?desktop=1, or on exempt paths", () => {
    expect(mobileRedirectTarget(phone({ isMobile: false, roles: ["employee"], hasPinSession: true }))).toBeNull();
    expect(mobileRedirectTarget(phone({ forceDesktop: true, roles: ["employee"], hasPinSession: true }))).toBeNull();
    for (const path of ["/m/today", "/login", "/compliance-docs", "/entity", "/provider-portal", "/coordination",
      "/knowledge/some-article", "/sign/abc", "/accept-invite", "/family", "/auditor"]) {
      expect(mobileRedirectTarget(phone({ path, roles: ["employee"], hasPinSession: true })), path).toBeNull();
    }
  });
});

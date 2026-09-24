import { describe, it, expect } from "vitest";
import { isBestNavMatch, navRoutePath } from "@/components/NavLink";

// The sidebar highlighted two items at once: react-router's NavLink marks a link active on a plain
// path PREFIX, so /settings lit up beside /settings/integrations. Only the longest matching
// destination may win.
const SIDEBAR = [
  "/dashboard",
  "/client-management",
  "/settings",
  "/settings/care-services",
  "/settings/integrations",
  "/settings/ai-connection",
  "/hr",
  "/hr/onboarding-approvals",
  "/hr/referrals",
  "/app-store",
  "/admin/timesheet-approvals",
  "/admin/submissions",
];

describe("navRoutePath", () => {
  it("strips the query and hash the dev-bypass links carry", () => {
    expect(navRoutePath("/settings?dev_bypass=true")).toBe("/settings");
    expect(navRoutePath("/requests#top")).toBe("/requests");
  });

  it("strips a trailing slash but keeps the root", () => {
    expect(navRoutePath("/hr/")).toBe("/hr");
    expect(navRoutePath("/")).toBe("/");
  });
});

describe("isBestNavMatch", () => {
  it("activates exactly one item on a nested route", () => {
    const active = SIDEBAR.filter((r) => isBestNavMatch("/settings/integrations", r, SIDEBAR));
    expect(active).toEqual(["/settings/integrations"]);
  });

  it("no longer lights the parent alongside the child", () => {
    expect(isBestNavMatch("/settings/integrations", "/settings", SIDEBAR)).toBe(false);
    expect(isBestNavMatch("/hr/onboarding-approvals", "/hr", SIDEBAR)).toBe(false);
    expect(isBestNavMatch("/settings/ai-connection", "/settings", SIDEBAR)).toBe(false);
  });

  it("keeps the parent active on its own page and on deeper pages that are not nav items", () => {
    expect(isBestNavMatch("/settings", "/settings", SIDEBAR)).toBe(true);
    // /settings/subscription is a real page but not a sidebar destination — "Settings" stays lit.
    expect(isBestNavMatch("/settings/subscription", "/settings", SIDEBAR)).toBe(true);
    expect(isBestNavMatch("/client-management/abc-123", "/client-management", SIDEBAR)).toBe(true);
  });

  it("matches on segment boundaries, never on a shared string prefix", () => {
    expect(isBestNavMatch("/hr-analytics", "/hr", SIDEBAR)).toBe(false);
    expect(isBestNavMatch("/settings-old", "/settings", SIDEBAR)).toBe(false);
  });

  it("ignores the ?dev_bypass=true suffix on both sides", () => {
    expect(isBestNavMatch("/hr/referrals", "/hr/referrals?dev_bypass=true", SIDEBAR)).toBe(true);
    expect(isBestNavMatch("/hr/referrals", "/hr?dev_bypass=true", SIDEBAR)).toBe(false);
  });

  it("leaves everything inactive on a route no nav item covers", () => {
    expect(SIDEBAR.filter((r) => isBestNavMatch("/login", r, SIDEBAR))).toEqual([]);
  });

  it("activates at most one item for every sidebar route", () => {
    for (const path of SIDEBAR) {
      const active = SIDEBAR.filter((r) => isBestNavMatch(path, r, SIDEBAR));
      expect(active).toEqual([path]);
    }
  });
});

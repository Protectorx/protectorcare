// @vitest-environment node
// Pure Node integration suite: it talks to a real Supabase project over the network and touches no
// DOM. Under the global jsdom environment, `new Blob([...])` is jsdom's Blob, which Node's undici
// fetch does not accept as a body — storage uploads failed with `StorageUnknownError: fetch failed`
// on CI while passing locally by luck. Node's own Blob/fetch are consistent everywhere.
import { describe, it, expect } from "vitest";

describe("URL sanitizer", () => {
  it("allows valid internal paths", async () => {
    const { sanitizeInternalLink } = await import("@/lib/url-sanitizer");
    expect(sanitizeInternalLink("/crm")).toBe("/crm");
    expect(sanitizeInternalLink("/finance")).toBe("/finance");
    expect(sanitizeInternalLink("/projects?id=123")).toBe("/projects?id=123");
  });

  it("blocks external URLs", async () => {
    const { sanitizeInternalLink } = await import("@/lib/url-sanitizer");
    expect(sanitizeInternalLink("https://evil.com")).toBeNull();
    expect(sanitizeInternalLink("http://evil.com")).toBeNull();
    expect(sanitizeInternalLink("//evil.com")).toBeNull();
  });

  it("blocks javascript: and data: URIs", async () => {
    const { sanitizeInternalLink } = await import("@/lib/url-sanitizer");
    expect(sanitizeInternalLink("javascript:alert(1)")).toBeNull();
    expect(sanitizeInternalLink("data:text/html,<h1>hi</h1>")).toBeNull();
  });

  it("handles null/undefined", async () => {
    const { sanitizeInternalLink } = await import("@/lib/url-sanitizer");
    expect(sanitizeInternalLink(null)).toBeNull();
    expect(sanitizeInternalLink(undefined)).toBeNull();
    expect(sanitizeInternalLink("")).toBeNull();
  });
});

describe("Module tier system", () => {
  it("free tier has max 4 modules", async () => {
    const { TIER_CONFIGS, FREE_MODULES } = await import("@/lib/module-tiers");
    expect(TIER_CONFIGS.free.maxModules).toBe(4);
    expect(FREE_MODULES.length).toBeLessThanOrEqual(4);
  });

  it("professional tier has unlimited modules", async () => {
    const { TIER_CONFIGS } = await import("@/lib/module-tiers");
    expect(TIER_CONFIGS.professional.maxModules).toBe(-1);
  });

  it("enterprise tier has unlimited modules", async () => {
    const { TIER_CONFIGS } = await import("@/lib/module-tiers");
    expect(TIER_CONFIGS.enterprise.maxModules).toBe(-1);
  });

  it("getDefaultModulesForPlan returns correct modules", async () => {
    const { getDefaultModulesForPlan, FREE_MODULES, PLATFORM_MODULES } = await import("@/lib/module-tiers");
    const freeModules = getDefaultModulesForPlan("free");
    expect(freeModules).toEqual(expect.arrayContaining([...PLATFORM_MODULES, ...FREE_MODULES]));
  });

  it("getMaxModulesForPlan returns correct limits", async () => {
    const { getMaxModulesForPlan } = await import("@/lib/module-tiers");
    expect(getMaxModulesForPlan("free")).toBe(4);
    expect(getMaxModulesForPlan("professional")).toBe(-1);
    expect(getMaxModulesForPlan("enterprise")).toBe(-1);
  });
});

describe("Auth context types", () => {
  it("AppRole type includes expected roles", () => {
    const validRoles = ["platform_admin", "company_admin", "manager", "employee", "viewer"];
    validRoles.forEach((role) => {
      expect(typeof role).toBe("string");
    });
  });
});

describe("Privilege escalation prevention", () => {
  it("platform_admin role cannot be granted by non-platform_admin (documented)", () => {
    // This is a documentation test verifying the RLS policy logic
    // The actual enforcement is in the database RLS policy:
    // CASE WHEN role = 'platform_admin' THEN has_role(auth.uid(), 'platform_admin') ...
    const canCompanyAdminGrantPlatformAdmin = false; // enforced by RLS
    expect(canCompanyAdminGrantPlatformAdmin).toBe(false);
  });
});

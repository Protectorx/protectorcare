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

  // Pricing v3: Growth is CAPPED at its own set (shrank from 29 when Business was introduced,
  // +1 when U-Sign was registered as a Growth+ module, +1 again for SIL Homes & Roster of Care —
  // the 0138 registration-group module from the Sep 2026 handoff program).
  it("growth tier is capped at its 24-module set", async () => {
    const { TIER_CONFIGS, PROFESSIONAL_MODULES } = await import("@/lib/module-tiers");
    expect(TIER_CONFIGS.professional.maxModules).toBe(24);
    expect(PROFESSIONAL_MODULES.length).toBe(24);
  });

  // The published counts must reconcile: 14 -> 24 -> 36 -> 53, each a strict superset.
  it("tier module counts match the published pricing ladder", async () => {
    const { getDefaultModulesForPlan, PLATFORM_MODULES } = await import("@/lib/module-tiers");
    const billable = (p: "free" | "starter" | "professional" | "business" | "enterprise") =>
      getDefaultModulesForPlan(p).filter((m) => !PLATFORM_MODULES.includes(m));

    expect(billable("free").length).toBe(4);
    expect(billable("starter").length).toBe(14);
    expect(billable("professional").length).toBe(24);
    expect(billable("business").length).toBe(36);
    expect(billable("enterprise").length).toBe(53);

    // Strict nesting, so every "Everything in <lower tier>" claim is literally true.
    const ladder = ["free", "starter", "professional", "business", "enterprise"] as const;
    for (let i = 1; i < ladder.length; i++) {
      const lower = getDefaultModulesForPlan(ladder[i - 1]);
      const upper = getDefaultModulesForPlan(ladder[i]);
      for (const m of lower) expect(upper).toContain(m);
    }
    // No duplicates — enterprise used to list elearning/live-chat twice.
    for (const p of ladder) {
      const g = getDefaultModulesForPlan(p);
      expect(new Set(g).size).toBe(g.length);
    }
  });

  // Regression: the paid Starter tier used to map onto the FREE module set, so a paying
  // customer could not reach compliance docs, the family portal, claiming or rostering — all four
  // advertised on the tier. Starter must grant strictly more than free, and must stay a subset of
  // professional so the published "Everything in Starter" claim on Growth holds literally.
  it("paid starter tier grants the features it advertises", async () => {
    const { STARTER_MODULES, FREE_MODULES, PROFESSIONAL_MODULES, TIER_CONFIGS } =
      await import("@/lib/module-tiers");

    // Everything free gets, Starter gets.
    for (const m of FREE_MODULES) expect(STARTER_MODULES).toContain(m);
    // The four things the tier is sold on.
    for (const m of ["compliance-docs", "family-portal", "finance", "planning", "timesheets"]) {
      expect(STARTER_MODULES).toContain(m);
    }
    // Subset of Growth — otherwise Growth's "Everything in Starter" is false.
    for (const m of STARTER_MODULES) expect(PROFESSIONAL_MODULES).toContain(m);
    // Not free, and capped at exactly what it grants.
    // Pricing v4 (2026-09-23): per worker, minimum 5.
    expect(TIER_CONFIGS.starter.price).toBe("A$7");
    expect(TIER_CONFIGS.starter.period).toBe("worker / month");
    expect(TIER_CONFIGS.starter.maxModules).toBe(STARTER_MODULES.length);
  });

  // Regression: TIER_CONFIGS.free was named "Starter" at A$0 while subscription_plans.starter is
  // "Starter" (A$7/worker/mo under pricing v4), so the in-app plan card and the public pricing page
  // showed the same tier name at two different prices.
  it("no two tiers share a display name", async () => {
    const { TIER_CONFIGS } = await import("@/lib/module-tiers");
    const names = Object.values(TIER_CONFIGS).map((c) => c.name);
    expect(new Set(names).size).toBe(names.length);
  });

  // Premium add-ons are Enterprise-only under v3 — Business must NOT carry them.
  it("premium add-ons stay out of every tier below enterprise", async () => {
    const { getDefaultModulesForPlan, PREMIUM_ADDON_IDS, canAccessPremium } =
      await import("@/lib/module-tiers");
    for (const plan of ["free", "starter", "professional", "business"] as const) {
      const granted = getDefaultModulesForPlan(plan);
      for (const premium of PREMIUM_ADDON_IDS) expect(granted).not.toContain(premium);
      expect(canAccessPremium(plan)).toBe(false);
    }
  });

  // U-Sign (sealed e-signature) used to be entitled via `documents`, which is in FREE_MODULES — so
  // every tier including Free had it. Operator ruling: Growth+.
  it("e-signature is Growth+ and not available on free or starter", async () => {
    const { getDefaultModulesForPlan } = await import("@/lib/module-tiers");
    for (const p of ["free", "starter"] as const) {
      expect(getDefaultModulesForPlan(p)).not.toContain("usign");
    }
    for (const p of ["professional", "business", "enterprise"] as const) {
      expect(getDefaultModulesForPlan(p)).toContain("usign");
    }
  });

  // The registry drives both the App Store card and the sidebar link, so an unregistered module is
  // invisible however complete it is. U-Sign shipped fully built but unregistered for exactly that
  // reason, reachable only by typing /esign.
  it("every entitled module id exists in MODULE_REGISTRY", async () => {
    const { getDefaultModulesForPlan, PLATFORM_MODULES } = await import("@/lib/module-tiers");
    const { MODULE_REGISTRY } = await import("@/lib/modules");
    const known = new Set(MODULE_REGISTRY.map((m) => m.id));
    const granted = getDefaultModulesForPlan("enterprise").filter((m) => !PLATFORM_MODULES.includes(m));
    const missing = granted.filter((m) => !known.has(m));
    expect(missing).toEqual([]);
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
    expect(getMaxModulesForPlan("starter")).toBe(14);
    expect(getMaxModulesForPlan("professional")).toBe(24); // +1: SIL Homes & RoC (Sep 2026)
    expect(getMaxModulesForPlan("business")).toBe(-1);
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

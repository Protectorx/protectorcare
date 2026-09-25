import { describe, expect, it } from "vitest";
import { MODULE_REGISTRY, resolveDependencies } from "@/lib/modules";
import { getDefaultModulesForPlan, type PlanTier } from "@/lib/module-tiers";

// useTenantModules only treats a module as usable when its whole dependency chain is enabled, and
// the DB only lets a tenant enable modules its plan includes. So a tier that includes a module but
// not one of its dependencies sells a module the tenant can never open.
const TIERS: PlanTier[] = ["free", "starter", "professional", "business", "enterprise"];

describe("plan tiers are closed under module dependencies", () => {
  for (const tier of TIERS) {
    it(tier, () => {
      const included = new Set(getDefaultModulesForPlan(tier));
      const broken = [...included].flatMap((id) => resolveDependencies(id).filter((d) => !included.has(d)).map((d) => `${id} needs ${d}`));
      expect(broken).toEqual([]);
    });
  }
  it("every tier module exists in the registry", () => {
    const known = new Set(MODULE_REGISTRY.map((m) => m.id));
    const unknown = TIERS.flatMap((t) => getDefaultModulesForPlan(t).filter((id) => !known.has(id)));
    expect(unknown).toEqual([]);
  });
});

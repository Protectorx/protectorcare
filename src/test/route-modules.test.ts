// @vitest-environment node
// Board task Q69: two module tiles sit on routes App.tsx gates by another module: Worker Portal (/worker, gated on
// Client Management) and Webhooks (/api-integrations, gated on Admin). Today the module rule already hides them when
// that module is off (worker-portal depends on client-management, and admin is a platform module, always on), but
// nothing tied a tile to its route's gate. route-modules.ts mirrors App.tsx's module gates, and the shared rule
// (module-visibility.ts) offers a tile only when its own module and its route's module are both on, so a new gate
// that no dependency covers cannot leave a tile that opens on "module disabled".
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ROUTE_MODULES, routeModuleOn } from "@/lib/route-modules";
import { moduleOpensFor, type ModuleViewer } from "@/lib/module-visibility";
import { MODULE_REGISTRY, resolveDependencies } from "@/lib/modules";
import { PLATFORM_MODULES } from "@/lib/module-tiers";

const app = readFileSync(join(process.cwd(), "src/App.tsx"), "utf8");

/** Every route in App.tsx with a module gate, and that module. */
function gatesInApp(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of app.matchAll(/<Route\s+path="([^"]+)"\s+element=\{([^\n]*)\}\s*\/>/g)) {
    const ids = Array.from(m[2].matchAll(/moduleId="([^"]+)"/g)).map((x) => x[1]);
    if (ids.length) out[m[1]] = ids[0];
  }
  return out;
}

const mod = (id: string) => MODULE_REGISTRY.find((m) => m.id === id)!;
// isModuleEnabled with only the modules listed off; the hook's dependency and platform rules are left out on purpose,
// so the route gate alone is what is tested
const viewer = (roles: string[], off: string[]): ModuleViewer => ({
  roles, isReadOnly: false, devBypass: false, prtcasView: false, canSeeComplianceDocs: false,
  isModuleEnabled: (id) => !off.includes(id),
});
// isModuleEnabled as use-tenant-modules answers it: the module and all its dependencies on, platform modules always on
const realViewer = (roles: string[], off: string[]): ModuleViewer => ({
  ...viewer(roles, off),
  isModuleEnabled: (id) => resolveDependencies(id).every((d) => PLATFORM_MODULES.includes(d) || !off.includes(d)),
});

describe("route-modules.ts (Q69)", () => {
  it("is exactly App.tsx's module gates (change both together)", () => {
    const fromApp = gatesInApp();
    // every moduleId in App.tsx, however written, is on a route the reader above understood (a gate written another
    // way would be missed), apart from ModuleRoute's own pass-through to ProtectedRoute
    const gates = (app.match(/\bmoduleId=/g) ?? []).length - (app.match(/\bmoduleId=\{moduleId\}/g) ?? []).length;
    expect(Object.keys(fromApp).length).toBe(gates);
    expect(Object.keys(fromApp).length).toBeGreaterThan(60);
    expect({ ...ROUTE_MODULES }).toEqual(fromApp);
  });

  it("ignores the query and leaves ungated routes open", () => {
    const on = (off: string[]) => (id: string) => !off.includes(id);
    expect(routeModuleOn("/worker?admin_preview=1", on(["client-management"]))).toBe(false);
    expect(routeModuleOn("/worker", on([]))).toBe(true);
    expect(routeModuleOn("/no-such-gate", on(["client-management"]))).toBe(true);
  });

  it("offers the Worker Portal tile only while Client Management is on", () => {
    expect(moduleOpensFor(mod("worker-portal"), viewer(["employee"], []))).toBe(true);
    expect(moduleOpensFor(mod("worker-portal"), viewer(["employee"], ["client-management"]))).toBe(false);
  });

  it("offers Webhooks only while Admin is on", () => {
    const w = mod("webhooks");
    expect(ROUTE_MODULES[w.route.split(/[?#]/)[0]]).toBe("admin");
    expect(moduleOpensFor(w, viewer(["company_admin"], ["admin"]))).toBe(false);
  });

  it("offers no installed tile whose route needs a module that is off", () => {
    const checked: string[] = [];
    for (const m of MODULE_REGISTRY.filter((x) => x.status === "installed")) {
      const need = ROUTE_MODULES[m.route.split(/[?#]/)[0]];
      if (!need || need === m.id) continue;
      checked.push(m.id);
      expect(moduleOpensFor(m, viewer(["platform_admin", "company_admin", "manager", "employee"], [need])), `${m.id} needs ${need}`).toBe(false);
    }
    // the tiles on another module's route today; a new one is checked too, and listed here
    expect(checked.sort()).toEqual(["webhooks", "worker-portal"]);
  });

  it("agrees with the hook's own rule: worker-portal goes with Client Management, and Admin is never off", () => {
    expect(moduleOpensFor(mod("worker-portal"), realViewer(["employee"], ["client-management"]))).toBe(false);
    expect(moduleOpensFor(mod("worker-portal"), realViewer(["employee"], []))).toBe(true);
    expect(realViewer([], ["admin"]).isModuleEnabled("admin")).toBe(true);
  });
});

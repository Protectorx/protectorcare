// @vitest-environment node
// Board task Q14: a viewer's sidebar was mostly links whose route refused them (25 of 29 bounced to /dashboard), and a
// login without a role saw about 30. The sidebar now shows a link only when App.tsx's route gate admits one of the
// login's roles (route-roles.ts). This pins that route-roles.ts is exactly App.tsx's gates, and what it admits.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ROUTE_ROLES, routeAdmits } from "@/lib/route-roles";
import { MODULE_REGISTRY } from "@/lib/modules";

const app = readFileSync(join(process.cwd(), "src/App.tsx"), "utf8");
const managerRoles = /const MANAGER_ROLES[^=]*=\s*\[([^\]]*)\]/.exec(app)![1].split(",").map((x) => x.trim().replace(/"/g, "")).filter(Boolean);

/** Every staff route in App.tsx with a role gate, and the roles it admits. */
function gatesInApp(): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  const re = /<Route\s+path="([^"]+)"\s+element=\{<(?:ModuleRoute|ProtectedRoute)([^>]*)>/g;
  for (const m of app.matchAll(re)) {
    const roles = /(?:roles|requiredRoles)=\{([^}]+)\}/.exec(m[2]);
    if (!roles) continue;
    const v = roles[1].trim();
    out[m[1]] = v === "MANAGER_ROLES" ? managerRoles : (JSON.parse(v) as string[]);
  }
  return out;
}

describe("route-roles.ts", () => {
  it("is exactly App.tsx's route gates (change both together)", () => {
    const fromApp = gatesInApp();
    expect(Object.keys(fromApp).length).toBeGreaterThan(90);
    // every role gate in App.tsx is one the reader above understood (a gate written another way would be missed):
    // all <ModuleRoute> / <ProtectedRoute> with roles, except ModuleRoute's own pass-through of its `roles` prop
    const gates = [...app.matchAll(/<(?:ModuleRoute|ProtectedRoute)\b[^>]*\b(?:roles|requiredRoles)=\{(?!roles\})/g)].length;
    expect(gates).toBe(Object.keys(fromApp).length);
    const mine = Object.fromEntries(Object.entries(ROUTE_ROLES).map(([k, v]) => [k, [...v].sort()]));
    const theirs = Object.fromEntries(Object.entries(fromApp).map(([k, v]) => [k, [...v].sort()]));
    expect(mine).toEqual(theirs);
  });

  it("admits by role, ignores the query, and leaves ungated routes open", () => {
    expect(routeAdmits("/crm", ["manager"])).toBe(true);
    expect(routeAdmits("/crm", ["viewer"])).toBe(false);
    expect(routeAdmits("/crm", [])).toBe(false);
    expect(routeAdmits("/worker?admin_preview=1", ["company_admin"])).toBe(true);
    expect(routeAdmits("/worker", ["manager"])).toBe(false);
    const open = Object.keys(gatesInApp());
    expect(open).not.toContain("/dashboard");
    expect(routeAdmits("/dashboard", [])).toBe(true);
  });

  it("leaves a viewer and a login without a role only modules whose pages open for them", () => {
    for (const roles of [["viewer"], [] as string[]]) {
      const shown = MODULE_REGISTRY.filter((m) => m.status === "installed" && routeAdmits(m.route, roles));
      for (const m of shown) {
        const need = gatesInApp()[m.route.split(/[?#]/)[0]];
        expect(!need || need.some((r) => roles.includes(r)), `${m.id} ${m.route}`).toBe(true);
      }
      // the QA pass's dead links are gone
      for (const id of ["client-management", "planning", "manager-dashboard", "crm"]) {
        const m = MODULE_REGISTRY.find((x) => x.id === id);
        if (m) expect(routeAdmits(m.route, roles), id).toBe(false);
      }
    }
  });
});

describe("the sidebar", () => {
  const s = readFileSync(join(process.cwd(), "src/components/AppSidebar.tsx"), "utf8");
  it("checks every kind of link against the route gate (live auditors and the dev bypass excepted)", () => {
    expect(s).toContain("const opensFor = (route: string) => isReadOnly || devBypass || routeAdmits(route, roles);");
    // module links: the shared rule (module-visibility.ts, also the Ctrl+K palette's, Q62) ends in the route gate
    expect(s).toContain(".filter((m) => moduleOpensFor(m, { roles, isReadOnly, devBypass, isModuleEnabled, prtcasView, canSeeComplianceDocs }));");
    expect(readFileSync(join(process.cwd(), "src/lib/module-visibility.ts"), "utf8"))
      .toContain("return v.isReadOnly || v.devBypass || routeAdmits(m.route, v.roles);");
    expect(s).toContain(".filter((l) => opensFor(l.route));");
    expect(s).toContain(".filter((item) => opensFor(item.route))");
  });
});

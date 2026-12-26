// Global search: the pure module-matching/ranking + visibility rules, and record grouping.
import { describe, expect, it } from "vitest";
import { MODULE_REGISTRY, type ERPModule } from "@/lib/modules";
import {
  filterModulesForUser,
  rankModules,
  scoreModule,
  searchModules,
  type ModuleVisibilityContext,
} from "@/lib/search/module-search";
import { groupRecordHits, prepareRecordQuery, isAbortError } from "@/lib/search/record-search";

const byId = (id: string): ERPModule => {
  const m = MODULE_REGISTRY.find((x) => x.id === id);
  if (!m) throw new Error(`no module ${id}`);
  return m;
};
const ids = (r: { module: ERPModule }[]) => r.map((x) => x.module.id);
const allEnabled: ModuleVisibilityContext = {
  isModuleEnabled: () => true,
  roles: ["company_admin"],
  canSeeComplianceDocs: true,
};

describe("scoreModule / rankModules", () => {
  it("exact name or id wins over prefix, prefix over word-prefix, word-prefix over substring", () => {
    expect(scoreModule("payroll", byId("payroll"))).toBe(100);
    expect(scoreModule("hr", byId("hr"))).toBe(100); // id match (name is "Employees")
    expect(scoreModule("pay", byId("payroll"))).toBe(90);
    expect(scoreModule("mana", byId("client-management"))).toBe(80); // "Client Management"
    expect(scoreModule("lient", byId("client-management"))).toBe(70);
  });

  it("falls through id -> description word-prefix -> description substring", () => {
    expect(scoreModule("time-off", byId("time-off"))).toBe(100);
    expect(scoreModule("schads", byId("payroll"))).toBe(50); // "SCHADS Award rates..."
    expect(scoreModule("ayslip", byId("payroll"))).toBe(40); // "...payslip generation"
  });

  it("is case- and whitespace-insensitive", () => {
    expect(scoreModule("  PAYROLL ", byId("payroll"))).toBe(100);
    expect(scoreModule("Client   Management", byId("client-management"))).toBe(100);
  });

  it("multi-word queries match when every word prefixes something", () => {
    expect(scoreModule("worker training", byId("elearning"))).toBe(100); // exact name
    expect(scoreModule("shift sched", byId("planning"))).toBeGreaterThanOrEqual(30); // description words
    expect(scoreModule("zebra sched", byId("planning"))).toBe(0);
  });

  it("tolerates dropped letters with a low-scoring fuzzy match, but never for < 3 chars", () => {
    expect(scoreModule("rstrng", byId("planning"))).toBe(20); // "Rostering"
    expect(scoreModule("xq", byId("planning"))).toBe(0);
    expect(scoreModule("zz", byId("planning"))).toBe(0);
  });

  it("empty query matches nothing", () => {
    expect(rankModules("")).toEqual([]);
    expect(rankModules("   ")).toEqual([]);
  });

  it("orders by score then name, drops non-matches, and honours the limit", () => {
    const r = rankModules("pay", MODULE_REGISTRY, 50);
    expect(r[0].module.id).toBe("payroll");
    expect(r.every((m) => m.score > 0)).toBe(true);
    for (let i = 1; i < r.length; i++) {
      const a = r[i - 1];
      const b = r[i];
      const ordered = a.score > b.score || (a.score === b.score && a.module.name.localeCompare(b.module.name) <= 0);
      expect(ordered).toBe(true);
    }
    expect(rankModules("a", MODULE_REGISTRY, 3)).toHaveLength(3);
  });

  it("finds Rostering by a description fragment and by its id 'planning'", () => {
    expect(ids(rankModules("rost"))).toContain("planning");
    expect(ids(rankModules("planning"))).toContain("planning");
  });
});

describe("filterModulesForUser (mirrors the sidebar)", () => {
  it("never returns coming_soon modules or the family portal", () => {
    const out = filterModulesForUser(MODULE_REGISTRY, allEnabled);
    expect(out.some((m) => m.status !== "installed")).toBe(false);
    expect(out.map((m) => m.id)).not.toContain("family-portal");
  });

  it("drops modules the tenant has not enabled (the worker portal excepted: workers always have it, Q70)", () => {
    const out = filterModulesForUser(MODULE_REGISTRY, { ...allEnabled, isModuleEnabled: (id) => id === "payroll" });
    expect(out.map((m) => m.id).sort()).toEqual(["payroll", "worker-portal"]);
  });

  it("a worker-only account sees only the worker portal and settings", () => {
    const out = filterModulesForUser(MODULE_REGISTRY, { isModuleEnabled: () => true, roles: ["employee"] });
    expect(out.map((m) => m.id).sort()).toEqual(["settings", "worker-portal"]);
  });

  it("a viewer loses finance/hr/platform groups but keeps dashboard, settings and care modules", () => {
    const out = filterModulesForUser(MODULE_REGISTRY, { isModuleEnabled: () => true, roles: ["viewer"] }).map((m) => m.id);
    expect(out).not.toContain("payroll");
    expect(out).not.toContain("hr");
    expect(out).not.toContain("reporting");
    expect(out).toContain("dashboard");
    expect(out).toContain("settings");
    expect(out).toContain("client-management");
    expect(out).not.toContain("worker-portal"); // /worker rejects a plain viewer
  });

  it("a manager gets finance/hr but not admin-only routes, the app store, or the auditor portal", () => {
    const out = filterModulesForUser(MODULE_REGISTRY, { isModuleEnabled: () => true, roles: ["manager"] }).map((m) => m.id);
    expect(out).toContain("payroll");
    expect(out).toContain("hr");
    expect(out).not.toContain("monitoring");
    expect(out).not.toContain("data-migration");
    expect(out).not.toContain("admin");
    expect(out).not.toContain("app-store");
    expect(out).not.toContain("auditor-portal");
    expect(out).not.toContain("worker-portal");
  });

  it("app store is platform-tenant admins only; compliance docs need the registered-provider gate", () => {
    const admin: ModuleVisibilityContext = { isModuleEnabled: () => true, roles: ["company_admin"] };
    expect(filterModulesForUser(MODULE_REGISTRY, admin).map((m) => m.id)).not.toContain("app-store");
    expect(filterModulesForUser(MODULE_REGISTRY, { ...admin, isPlatformTenant: true }).map((m) => m.id)).toContain("app-store");
    expect(filterModulesForUser(MODULE_REGISTRY, admin).map((m) => m.id)).not.toContain("compliance-docs");
    expect(filterModulesForUser(MODULE_REGISTRY, { ...admin, canSeeComplianceDocs: true }).map((m) => m.id)).toContain("compliance-docs");
  });

  it("an auditor (read-only) sees every installed module regardless of enablement", () => {
    const out = filterModulesForUser(MODULE_REGISTRY, { isModuleEnabled: () => false, roles: ["auditor"], isReadOnly: true });
    const installed = MODULE_REGISTRY.filter((m) => m.status === "installed" && m.id !== "family-portal");
    expect(out).toHaveLength(installed.length);
  });

  it("searchModules composes filter + rank: a viewer typing 'pay' does not see Payroll", () => {
    expect(ids(searchModules("pay", { isModuleEnabled: () => true, roles: ["viewer"] }))).not.toContain("payroll");
    expect(ids(searchModules("pay", { isModuleEnabled: () => true, roles: ["manager"] }))).toContain("payroll");
  });
});

describe("record helpers", () => {
  it("prepareRecordQuery trims, collapses whitespace and caps at 100 chars", () => {
    expect(prepareRecordQuery("  jane   doe ")).toBe("jane doe");
    expect(prepareRecordQuery("x".repeat(500))).toHaveLength(100);
  });

  it("groupRecordHits keeps clients -> staff -> care plans -> invoices order and labels unknown kinds", () => {
    const g = groupRecordHits([
      { kind: "invoice", id: "1", title: "INV-1", subtitle: null, route: "/finance" },
      { kind: "client", id: "2", title: "Jane", subtitle: null, route: "/client-management" },
      { kind: "widget_thing", id: "3", title: "W", subtitle: null, route: "/x" },
      { kind: "employee", id: "4", title: "Bob", subtitle: null, route: "/hr/employees/4" },
      { kind: "client", id: "5", title: "Joan", subtitle: null, route: "/client-management" },
    ]);
    expect(g.map((x) => x.kind)).toEqual(["client", "employee", "invoice", "widget_thing"]);
    expect(g[0].label).toBe("Clients");
    expect(g[0].items).toHaveLength(2);
    expect(g[3].label).toBe("Widget thing");
  });

  it("isAbortError recognises DOM AbortError and fetch abort messages only", () => {
    expect(isAbortError(Object.assign(new Error("The operation was aborted"), { name: "AbortError" }))).toBe(true);
    expect(isAbortError({ message: "AbortError: signal is aborted without reason" })).toBe(true);
    expect(isAbortError({ message: "permission denied for function global_search" })).toBe(false);
    expect(isAbortError(null)).toBe(false);
  });
});

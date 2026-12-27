// Board task Q70 (owner decision, 26 Dec 2026): workers always have the worker portal, even when the organisation has
// switched Client Management off. /worker was gated on Client Management (App.tsx moduleId="client-management") and
// the registry's worker-portal module depended on it, so in such an organisation an employee, whose home is /worker,
// landed on "Client Management is not switched on" and the Worker Portal tile was hidden.
import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";

// An organisation with Client Management switched off; everything else on.
const OFF = new Set(["client-management"]);
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({
    user: { id: "u1" }, isLoading: false, roles: ["employee"], tenant: { id: "t1", name: "QA Care Co" }, isReadOnly: false,
    mfaRequired: false, loadError: null, retryUserData: vi.fn(), signOut: vi.fn(),
  }),
}));
vi.mock("@/hooks/use-tenant-modules", () => ({
  useTenantModules: () => ({ isModuleEnabled: (id: string) => !OFF.has(id), isLoading: false, error: null, refetch: vi.fn() }),
}));
vi.mock("@/components/OnboardingWizard", () => ({ OnboardingWizard: () => <div>ONBOARDING WIZARD</div> }));

import { ProtectedRoute } from "@/components/ProtectedRoute";
import { employeeHomeRoute } from "@/lib/coordination";
import { moduleOpensFor } from "@/lib/module-visibility";
import { MODULE_REGISTRY } from "@/lib/modules";

const app = readFileSync(join(process.cwd(), "src/App.tsx"), "utf8");
const workerRoute = /<Route path="\/worker" element=\{(<ProtectedRoute[^>]*>)/.exec(app)?.[1] ?? "";
const workerRoles = JSON.parse(/requiredRoles=\{(\[[^\]]*\])\}/.exec(workerRoute)?.[1] ?? "[]") as string[];

/** The /worker route as App.tsx gates it (its roles; a module only if it names one), with a stand-in page. */
function renderWorker(moduleId?: string) {
  return render(
    <MemoryRouter initialEntries={["/worker"]}>
      <Routes>
        <Route path="/worker" element={<ProtectedRoute requiredRoles={workerRoles as never} moduleId={moduleId}><div>WORKER PORTAL</div></ProtectedRoute>} />
      </Routes>
    </MemoryRouter>,
  );
}

describe("the worker portal with Client Management off (Q70)", () => {
  it("App.tsx gates /worker on roles only, employees included, and no module", () => {
    expect(workerRoute).not.toBe("");
    expect(workerRoute).not.toMatch(/moduleId=/);
    expect(workerRoles).toContain("employee");
  });

  it("an employee lands on /worker, and it opens", () => {
    expect(employeeHomeRoute({ active_assignments: 0, is_support_worker: true })).toBe("/worker");
    const m = /moduleId="([^"]+)"/.exec(workerRoute);
    renderWorker(m?.[1]);
    expect(screen.getByText("WORKER PORTAL")).toBeInTheDocument();
  });

  it("would have refused under the old Client Management gate (the check above can tell)", () => {
    renderWorker("client-management");
    expect(screen.queryByText("WORKER PORTAL")).toBeNull();
    expect(screen.getByText(/is not switched on/)).toBeInTheDocument();
  });

  it("offers the Worker Portal tile and Ctrl+K entry to the employee", () => {
    const wp = MODULE_REGISTRY.find((x) => x.id === "worker-portal")!;
    expect(wp.dependencies ?? []).not.toContain("client-management");
    const v = { roles: ["employee"], isReadOnly: false, devBypass: false, prtcasView: false, canSeeComplianceDocs: false };
    expect(moduleOpensFor(wp, { ...v, isModuleEnabled: (id) => !OFF.has(id) })).toBe(true);
    // workers always have it: the organisation's own module switches do not take the tile away either
    expect(moduleOpensFor(wp, { ...v, isModuleEnabled: () => false })).toBe(true);
  });

  it("sends a coordinator to /coordination, and links there, only while Client Management is on", () => {
    // /coordination is gated on Client Management (App.tsx); the worker portal is not, so its two ways there are
    // guarded by the module (a redirect for a coordinator with no employee record, and the header link)
    const portal = readFileSync(join(process.cwd(), "src/pages/WorkerPortal.tsx"), "utf8");
    expect(app).toMatch(/<Route path="\/coordination" element=\{<ModuleRoute moduleId="client-management"/);
    expect(portal).toContain('const coordinationOn = isModuleEnabled("client-management");');
    const uses = portal.split("\n").map((l, i) => ({ l, i })).filter((x) => x.l.includes('"/coordination"'));
    expect(uses.length).toBe(2);
    for (const { i } of uses) {
      const near = portal.split("\n").slice(Math.max(0, i - 2), i + 1).join("\n");
      expect(near, `WorkerPortal.tsx line ${i + 1}`).toMatch(/coordinationOn && /);
    }
  });

  it("keeps the account menu's Worker portal item for every employee, with no module check", () => {
    const menu = readFileSync(join(process.cwd(), "src/components/AccountMenu.tsx"), "utf8");
    expect(menu).toMatch(/\{isEmployee && \(\s*<DropdownMenuItem onSelect=\{\(\) => navigate\(withBypass\("\/worker"\)\)\}>/);
  });
});

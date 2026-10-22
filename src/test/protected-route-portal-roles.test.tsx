// E2E bug #2: a tenant-less approved subcontractor owner holding both 'partner' (applicant stage) and
// 'provider' was pinned to /entity (PM/SC partner portal) by ProtectedRoute, which checked 'partner' first.
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";

let roles: string[] = [];
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({
    user: { id: "u1" }, isLoading: false, roles, tenant: null, isReadOnly: false, mfaRequired: false,
    loadError: null, retryUserData: vi.fn(), signOut: vi.fn(),
  }),
}));
vi.mock("@/hooks/use-tenant-modules", () => ({ useTenantModules: () => ({ isModuleEnabled: () => true, isLoading: false, error: null, refetch: vi.fn() }) }));
vi.mock("@/components/OnboardingWizard", () => ({ OnboardingWizard: () => <div>ONBOARDING WIZARD</div> }));

import { ProtectedRoute } from "@/components/ProtectedRoute";

function Where() {
  const loc = useLocation();
  return <div data-testid="where">{loc.pathname}</div>;
}

function at(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/dashboard" element={<ProtectedRoute><div>DASHBOARD</div></ProtectedRoute>} />
        <Route path="/entity" element={<div>ENTITY PORTAL</div>} />
        <Route path="/provider-portal" element={<div>PROVIDER PORTAL</div>} />
      </Routes>
      <Where />
    </MemoryRouter>,
  );
}

describe("ProtectedRoute portal roles without a tenant (bug #2)", () => {
  it("an approved subcontractor owner (partner + provider) goes to the provider portal", () => {
    roles = ["partner", "provider"];
    at("/dashboard");
    expect(screen.getByText("PROVIDER PORTAL")).toBeInTheDocument();
    expect(screen.getByTestId("where")).toHaveTextContent("/provider-portal");
  });

  it("a PM / SC partner (or an applicant still onboarding) goes to the entity portal", () => {
    roles = ["partner"];
    at("/dashboard");
    expect(screen.getByText("ENTITY PORTAL")).toBeInTheDocument();
  });

  it("neither falls into the onboarding wizard (no self-promotion to a tenant)", () => {
    for (const r of [["partner"], ["provider"], ["partner", "provider"]]) {
      roles = r;
      const { unmount } = at("/dashboard");
      expect(screen.queryByText("ONBOARDING WIZARD")).toBeNull();
      unmount();
    }
  });
});

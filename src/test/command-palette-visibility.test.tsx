// Board task Q62: the Ctrl+K palette's Navigation group listed every installed module to every login (a viewer was
// offered Payroll, Monitoring, Enterprise, Email Campaigns...), and choosing one bounced them to the dashboard. It now
// uses the sidebar's rule (module-visibility.ts): only modules switched on for the organisation whose page opens for
// the login.
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MODULE_REGISTRY } from "@/lib/modules";
import { routeAdmits } from "@/lib/route-roles";
import { WORKER_ALLOWED_IDS } from "@/lib/module-visibility";

type Auth = { tenant: { id: string; is_platform: boolean }; tenantId: string; roles: string[]; isReadOnly: boolean };
let auth: Auth;
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => auth }));
// QA Care Co has Monitoring and Email Campaigns switched off; everything else is on.
const OFF = new Set(["monitoring", "email-marketing"]);
vi.mock("@/hooks/use-tenant-modules", () => ({ useTenantModules: () => ({ isModuleEnabled: (id: string) => !OFF.has(id) }) }));
vi.mock("@/hooks/useComplianceDocsAccess", () => ({ useComplianceDocsAccess: () => ({ eligible: false }) }));
vi.mock("@/lib/search/record-search", () => ({ searchRecords: vi.fn(async () => []), groupRecordHits: () => [] }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
vi.mock("@/components/ProtectedRoute", () => ({ isDevBypass: () => false }));

import { CommandPalette } from "@/components/CommandPalette";

// cmdk measures and scrolls its list; jsdom has neither.
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
Element.prototype.scrollIntoView ??= () => {};

const byName = new Map(MODULE_REGISTRY.map((m) => [m.name, m]));

/** Open the palette with Ctrl+K and return the Navigation group's entries. */
function listed(roles: string[], isPlatform = false): string[] {
  auth = { tenant: { id: "t1", is_platform: isPlatform }, tenantId: "t1", roles, isReadOnly: false };
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={qc}>
      <MemoryRouter><CommandPalette /></MemoryRouter>
    </QueryClientProvider>,
  );
  fireEvent.keyDown(document, { key: "k", ctrlKey: true });
  const group = screen.getByText("Navigation").closest("[cmdk-group]") as HTMLElement;
  const names = within(group).getAllByRole("option").map((o) => o.querySelector("span")?.textContent ?? "");
  view.unmount();
  return names;
}

describe("Ctrl+K palette navigation (Q62)", () => {
  it("offers a viewer only modules that are on and whose page opens for a viewer", () => {
    const names = listed(["viewer"]);
    expect(names.length).toBeGreaterThan(0);
    for (const n of ["Payroll", "Monitoring", "Email Campaigns", "Enterprise", "Data Migration", "Admin"]) expect(names).not.toContain(n);
    for (const n of names) {
      const m = byName.get(n)!;
      expect(m, n).toBeTruthy();
      expect(OFF.has(m.id), n).toBe(false);
      expect(routeAdmits(m.route, ["viewer"]), `${n} ${m.route}`).toBe(true);
    }
    expect(names).toContain("Dashboard");
  });

  it("offers an employee only their own short list", () => {
    const names = listed(["employee"]);
    expect(names.length).toBeGreaterThan(0);
    for (const n of names) expect(WORKER_ALLOWED_IDS.has(byName.get(n)!.id), n).toBe(true);
    expect(names).toContain("Worker Portal");
  });

  it("still offers a manager the pages a manager opens, but not a module the organisation switched off", () => {
    const names = listed(["manager"]);
    expect(names).toContain("Payroll");
    expect(names).not.toContain("Email Campaigns");
    expect(names).not.toContain("Monitoring");
  });
});

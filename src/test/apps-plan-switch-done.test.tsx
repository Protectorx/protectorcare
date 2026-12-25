// Board task Q03: after a plan switch the page reloads on the same address (/apps?switch=business). The new plan is
// then the current one, and the page showed "Confirm downgrade - Business -> Business" with no modules. A switch to the
// plan already in place now goes back to the plans, which show it as current; a real switch still asks to confirm.
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { HelmetProvider } from "react-helmet-async";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { SubscriptionPlanRow } from "@/lib/plan-schemas";

const state = vi.hoisted(() => ({ current: "business" as string, loading: false, pending: null as string | null }));
const plan = (code: string, name: string, order: number): SubscriptionPlanRow => ({
  id: code, code: code as SubscriptionPlanRow["code"], display_name: name, monthly_price_cents: 1000 * order, annual_price_cents: 10000 * order,
  max_capabilities: null, max_active_clients_per_capability: null, billing_unit: "worker", min_seats: 5, features: [],
  is_public: true, display_order: order, stripe_price_monthly_id: "pm_" + code, stripe_price_annual_id: "pa_" + code,
});
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ tenant: { id: "t1", name: "Harbour Care", plan: state.current }, hasRole: (r: string) => r === "company_admin" }),
}));
vi.mock("@/hooks/use-tenant-modules", () => ({ useTenantModules: () => ({ enabledModuleIds: [] }) }));
vi.mock("@/integrations/supabase/db", () => ({ dbRpc: vi.fn().mockResolvedValue({ data: { verified: false, connected: false }, error: null }) }));
vi.mock("@/hooks/use-plan-switch", () => ({
  SALES_MAILTO: "mailto:sales@example.test",
  usePlanSwitch: () => ({
    plans: [plan("starter", "Starter", 1), plan("professional", "Growth", 2), plan("business", "Business", 3)],
    plansLoading: false, plansError: null, subLoading: state.loading, subError: null, retry: () => {},
    sub: state.loading ? null : { plan_code: state.current, billing_cycle: "monthly", pending_plan_code: state.pending, pending_plan_effective_at: null, current_period_end: null },
    workers: 5, trial: { state: "trial" }, inTrial: true, expired: false, hasLiveStripe: false,
    switchPlan: vi.fn(), switching: false,
  }),
}));

import AppsModules from "@/pages/AppsModules";

function Where() { const l = useLocation(); return <div data-testid="where">{l.pathname + l.search}</div>; }
const renderAt = (url: string) => render(
  <HelmetProvider><QueryClientProvider client={new QueryClient()}>
    <MemoryRouter initialEntries={[url]}>
      <Routes><Route path="/apps" element={<><AppsModules /><Where /></>} /></Routes>
    </MemoryRouter>
  </QueryClientProvider></HelmetProvider>,
);

describe("Apps & modules after a plan switch", () => {
  it("goes back to the plans when the switch target is already the plan", async () => {
    state.current = "business";
    renderAt("/apps?switch=business");
    expect((await screen.findByTestId("where")).textContent).toBe("/apps");
    expect(screen.queryByText(/Confirm (downgrade|upgrade)/)).toBeNull();
    expect(screen.queryByTestId("confirm-plan-switch")).toBeNull();
    expect(screen.getByTestId("plan-cards")).toBeTruthy();
  });

  it("goes back to the plans when the switch is already scheduled (a downgrade at the end of the cycle)", async () => {
    state.current = "business"; state.pending = "starter";
    renderAt("/apps?switch=starter");
    expect((await screen.findByTestId("where")).textContent).toBe("/apps");
    expect(screen.queryByTestId("confirm-plan-switch")).toBeNull();
    state.pending = null;
  });

  it("shows no confirm button until the subscription has loaded", async () => {
    state.loading = true;
    renderAt("/apps?switch=business");
    await screen.findByTestId("where");
    expect(screen.queryByTestId("confirm-plan-switch")).toBeNull();
    expect(screen.queryByText(/Confirm (downgrade|upgrade)/)).toBeNull();
    state.loading = false;
  });

  it("still asks to confirm a real switch", async () => {
    state.current = "starter";
    renderAt("/apps?switch=business");
    expect(await screen.findByTestId("confirm-plan-switch")).toBeTruthy();
    expect(screen.getByText(/Confirm upgrade/)).toBeTruthy();
    expect(screen.getByTestId("where").textContent).toBe("/apps?switch=business");
  });
});

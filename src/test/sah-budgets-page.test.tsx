// S02: the Support at Home budgets page keys a quarter on its first day, from the organisation's date, and turns
// provisioning and carry-over off until the server has the matching update. The database is mocked; the clock is
// 00:30 on 1 Oct 2026 in Sydney, when the UTC date is still 30 Sep (the old page sent 2026-09-30 then).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { setOrgTimeZone } from "@/lib/org-date";

const rpc = vi.fn();
let hcpBudgetsFail = false;
let hcpBudgetsPending = false;
const tables: Record<string, unknown> = {
  sah_classification_budgets: [{ classification: 1, effective_from: "2025-11-01", quarterly_budget: 2700, care_management_pct: 10 }],
  clients: [{ id: "c1", name: "Alma Aged" }],
  funding_buckets: [],
  sah_hcp_transitions: null,
};
function query(table: string) {
  const result = () => {
    if (table === "sah_hcp_level_budgets") {
      return hcpBudgetsFail
        ? { data: null, error: { message: 'relation "public.sah_hcp_level_budgets" does not exist' } }
        : { data: [], error: null };
    }
    return { data: table in tables ? tables[table] : [], error: null };
  };
  const q: Record<string, unknown> = {};
  for (const m of ["select", "order", "eq", "in"]) q[m] = () => q;
  const settle = () => (table === "sah_hcp_level_budgets" && hcpBudgetsPending ? new Promise(() => {}) : Promise.resolve(result()));
  q.maybeSingle = () => settle();
  q.then = (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => settle().then(ok, bad);
  return q;
}
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { from: (t: string) => query(t), rpc: (...a: unknown[]) => rpc(...a) },
}));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ tenantId: "t1", roles: ["company_admin"] }) }));
vi.mock("@/components/ModuleHeader", () => ({ ModuleHeader: ({ title }: { title: string }) => <h1>{title}</h1> }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
// Radix Select does not open in jsdom: a native <select> with the same contract.
vi.mock("@/components/ui/select", () => ({
  Select: ({ value, onValueChange, children }: { value: string; onValueChange: (v: string) => void; children: ReactNode }) => (
    <select value={value} onChange={(e) => onValueChange(e.target.value)}>{children}</select>
  ),
  SelectTrigger: () => null,
  SelectValue: () => null,
  SelectContent: ({ children }: { children: ReactNode }) => <>{children}</>,
  SelectItem: ({ value, children }: { value: string; children: ReactNode }) => <option value={value}>{children}</option>,
}));

import SahBudgets from "@/pages/SahBudgets";

async function renderAndPickClient() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(<QueryClientProvider client={qc}><SahBudgets /></QueryClientProvider>);
  const participant = await screen.findByRole("option", { name: "Alma Aged" });
  fireEvent.change(participant.closest("select") as HTMLSelectElement, { target: { value: "c1" } });
  return { rerender: () => view.rerender(<QueryClientProvider client={qc}><SahBudgets /></QueryClientProvider>) };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-09-30T14:30:00Z"));
  setOrgTimeZone("Australia/Sydney");
  hcpBudgetsFail = false;
  hcpBudgetsPending = false;
  rpc.mockReset();
  rpc.mockResolvedValue({ data: { carried_over: 0, forfeited: 0 }, error: null });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  setOrgTimeZone("UTC");
});

describe("SahBudgets quarter key", () => {
  it("provisions and carries over on quarters' first days in the organisation's time zone", async () => {
    await renderAndPickClient();
    const provision = await screen.findByRole("button", { name: /Provision quarter from 2026-10-01/ });
    await waitFor(() => expect(provision).not.toBeDisabled());
    fireEvent.click(provision);
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("provision_sah_quarter_budget",
      { _client_id: "c1", _classification: 1, _quarter_start: "2026-10-01" }));
    fireEvent.click(screen.getByRole("button", { name: /Carry over last quarter's unspent/ }));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("sah_carryover",
      { _client_id: "c1", _from_quarter_start: "2026-07-01", _to_quarter_start: "2026-10-01" }));
  });

  it("turns provisioning and carry-over off while the server's update cannot be confirmed", async () => {
    hcpBudgetsFail = true;
    await renderAndPickClient();
    expect(await screen.findByText(/Provisioning and carry-over are off/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Provision quarter from 2026-10-01/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: /Carry over last quarter's unspent/ })).toBeDisabled();
    expect(rpc).not.toHaveBeenCalled();
  });

  it("keeps them off while the check is still running", async () => {
    hcpBudgetsPending = true;
    await renderAndPickClient();
    expect(await screen.findByText(/Checking the server's Support at Home update/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Provision quarter from 2026-10-01/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: /Carry over last quarter's unspent/ })).toBeDisabled();
  });

  it("works the quarter out again when the organisation's time zone arrives", async () => {
    setOrgTimeZone("Australia/Perth"); // 22:30 on 30 Sep there: still the July quarter
    const view = await renderAndPickClient();
    expect(await screen.findByRole("button", { name: /Provision quarter from 2026-07-01/ })).toBeInTheDocument();
    setOrgTimeZone("Australia/Sydney");
    view.rerender();
    expect(await screen.findByRole("button", { name: /Provision quarter from 2026-10-01/ })).toBeInTheDocument();
  });
});

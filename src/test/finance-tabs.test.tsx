// Finance (/finance, sidebar "Accounting") — E2E #12: a tenant with no invoices saw only the
// "No invoices yet" empty state, with no tab bar, so From Shifts (where Billing Ops sends you to turn
// completed shifts into invoices) was unreachable until a manual invoice existed. The tabs now always
// render, the empty state lives inside the Invoices tab, the tab is addressable as ?tab=, and a load
// failure is an error where that data would be — never "no invoices".
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

type Res = { data: unknown; error: { message: string } | null };
let tables: Record<string, Res>;
// A thenable PostgREST-ish chain: every builder method returns the chain; awaiting it yields the table's result.
function chain(table: string) {
  const c: Record<string, unknown> = {};
  for (const m of ["select", "is", "order", "limit", "in", "eq"]) c[m] = () => c;
  c.then = (ok: (r: Res) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve(tables[table] ?? { data: [], error: null }).then(ok, bad);
  return c;
}
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (t: string) => chain(t),
    auth: { onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }), getSession: async () => ({ data: { session: null } }) },
  },
}));
vi.mock("@/integrations/supabase/db", () => ({ dbUntyped: { from: (t: string) => chain(t) }, dbRpc: vi.fn() }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ tenant: { id: "t1", name: "Harbour Care" }, user: { id: "u1" } }) }));
vi.mock("@/hooks/use-tenant-settings", () => ({
  useTenantSettings: () => ({
    settings: {}, formatCurrency: (n: number) => `$${Number(n).toFixed(2)}`, formatDate: (d: string) => d,
    generateNumber: () => "INV-1", isFieldHidden: () => false,
  }),
}));
vi.mock("@/hooks/use-print-document", () => ({ usePrintDocument: () => ({ print: vi.fn(), isPrinting: false }) }));
vi.mock("@/lib/demo-data", () => ({ isDemo: () => false, DEMO_INVOICES: [], DEMO_PAYMENTS: [] }));
vi.mock("@/components/ModuleHeader", () => ({
  ModuleHeader: ({ title, actions }: { title: string; actions?: React.ReactNode }) => <div><h1>{title}</h1>{actions}</div>,
}));
// The tabs' own panels have their own queries and tests; stub them so this pins the page shell.
vi.mock("@/components/finance/ShiftInvoiceGenerator", () => ({ default: () => <div>shift invoice generator</div> }));
vi.mock("@/components/finance/BillingOps", () => ({ default: () => <div>billing runs panel</div> }));
vi.mock("@/components/finance/CreateInvoiceDialog", () => ({ default: () => null }));
vi.mock("@/components/finance/InvoiceSettingsDialog", () => ({ default: () => null, useInvoiceSettings: () => ({ data: undefined }) }));
vi.mock("@/components/finance/CatalogItemsManager", () => ({ default: () => null }));
vi.mock("@/components/finance/BankAccountsManager", () => ({ default: () => <div>bank accounts</div> }));
vi.mock("@/components/finance/BankStatementImport", () => ({ default: () => null }));
vi.mock("@/components/finance/BankReconciliation", () => ({ default: () => null }));
vi.mock("@/components/finance/BankFeedManager", () => ({ default: () => null }));
vi.mock("@/components/finance/SuperBatchManager", () => ({ default: () => <div>super batches</div> }));
vi.mock("@/components/finance/AccountingIntegrationDialog", () => ({ AccountingIntegrationDialog: () => null }));
vi.mock("@/components/finance/PartialPaymentDialog", () => ({ PartialPaymentDialog: () => null }));
vi.mock("@/components/finance/InvoiceAdjustmentLog", () => ({ InvoiceAdjustmentLog: () => null }));
vi.mock("@/components/finance/WeeklyInvoiceRevisionDialogs", () => ({ WeeklyInvoiceRevisionDialog: () => null }));
vi.mock("@/components/InvoicePrintView", () => ({ InvoicePrintView: () => null }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));

import Finance from "@/pages/Finance";
import { financeTab, FINANCE_TABS } from "@/lib/finance-tabs";
import { RUN_TYPES } from "@/lib/billing-runs";

function Search() {
  const { search } = useLocation();
  return <p data-testid="search">{search}</p>;
}
function at(path = "/finance") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[path]}><Finance /><Search /></MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("financeTab", () => {
  it("accepts the six tabs and falls back to Invoices for anything else", () => {
    expect(FINANCE_TABS).toEqual(["invoices", "billing", "shifts", "payments", "banking", "super"]);
    expect(financeTab("shifts")).toBe("shifts");
    expect(financeTab(null)).toBe("invoices");
    expect(financeTab("nonsense")).toBe("invoices");
  });
});

describe("Finance page with no invoices yet", () => {
  beforeEach(() => {
    tables = { invoices: { data: [], error: null }, payments: { data: [], error: null } };
  });

  it("still shows every tab; the empty state sits inside the Invoices tab", async () => {
    at();
    const tablist = await screen.findByRole("tablist");
    for (const name of ["Invoices", "Billing runs", "From Shifts", "Payments", "Banking", "Super"]) {
      expect(within(tablist).getByRole("tab", { name })).toBeInTheDocument();
    }
    const panel = screen.getByRole("tabpanel");
    expect(within(panel).getByText("No invoices yet")).toBeInTheDocument();
    expect(within(panel).getByRole("button", { name: /Create First Invoice/ })).toBeInTheDocument();
    // Real zeros, not a missing page.
    expect(screen.getByText("Invoices", { selector: "p" }).nextSibling?.textContent).toBe("0");
  });

  it("'Bill completed shifts' opens From Shifts and puts it in the URL", async () => {
    at();
    fireEvent.click(await screen.findByRole("button", { name: /Bill completed shifts/ }));
    expect(await screen.findByText("shift invoice generator")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "From Shifts" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId("search").textContent).toBe("?tab=shifts");
  });

  it("opens straight on From Shifts from /finance?tab=shifts (the Billing Ops link)", async () => {
    at("/finance?tab=shifts");
    expect(await screen.findByText("shift invoice generator")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "From Shifts" })).toHaveAttribute("aria-selected", "true");
  });

  it("an unknown ?tab= falls back to Invoices", async () => {
    at("/finance?tab=bogus");
    expect(await screen.findByText("No invoices yet")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Invoices" })).toHaveAttribute("aria-selected", "true");
  });
});

describe("Finance page load failures", () => {
  it("a failed invoice load is an error in the Invoices tab, never 'No invoices yet'; the tabs stay", async () => {
    tables = { invoices: { data: null, error: { message: "permission denied for table invoices" } }, payments: { data: [], error: null } };
    at();
    expect(await screen.findByText("Couldn't load invoices")).toBeInTheDocument();
    expect(screen.queryByText("No invoices yet")).toBeNull();
    expect(screen.getByRole("tab", { name: "From Shifts" })).toBeInTheDocument();
    // Figures that depend on the failed read are not shown as zeros.
    expect(screen.getByText("Total Revenue").nextSibling?.textContent).toBe("—");
    expect(screen.getByText("Invoices", { selector: "p" }).nextSibling?.textContent).toBe("—");
  });

  it("a failed payments load shows in the Payments tab, not as 'No payments recorded'", async () => {
    tables = { invoices: { data: [], error: null }, payments: { data: null, error: { message: "boom" } } };
    at("/finance?tab=payments");
    expect(await screen.findByText("Couldn't load payments")).toBeInTheDocument();
    expect(screen.queryByText("No payments recorded")).toBeNull();
    await waitFor(() => expect(screen.getByText("Payments", { selector: "p" }).nextSibling?.textContent).toBe("—"));
  });
});

describe("Billing Ops sends people to From Shifts", () => {
  it("plan- and self-managed run types link to /finance?tab=shifts", () => {
    for (const t of RUN_TYPES.filter((r) => r.type === "plan_managed_invoices" || r.type === "self_managed_invoices")) {
      expect(t.where).toBe("/finance?tab=shifts");
      expect(t.whereLabel).toBe("From Shifts");
    }
  });
  it("the 'delivered, not yet billed' hint links to the From Shifts tab", () => {
    const src = readFileSync(resolve(__dirname, "../components/finance/BillingOps.tsx"), "utf8");
    expect(src).toMatch(/<Link to="\/finance\?tab=shifts"[^>]*>From Shifts tab<\/Link>/);
  });
});

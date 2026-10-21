// Owner decision 2026-10-21 (20261019110200_pm_invoice_numbers_per_provider.sql): a provider invoice that a
// plan-management firm received (invoice_type 'payable', source_type 'pm_intake') is numbered by the
// PROVIDER and is unique per provider, so it may now carry the same number as one of the tenant's own
// invoices. Bank reconciliation matches bank lines to invoices by number, so it must only ever consider the
// tenant's own invoices — a PM payable is the firm's bill and is never paid into the tenant's account.
import { describe, expect, it, vi } from "vitest";
import { render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";

type Call = { table: string; method: string; args: unknown[] };
const calls: Call[] = [];
function chain(table: string) {
  const p: Record<string, unknown> = {};
  const handler: ProxyHandler<Record<string, unknown>> = {
    get(_t, prop: string) {
      if (prop === "then") return (resolve: (v: unknown) => unknown) => resolve({ data: [], error: null });
      return (...args: unknown[]) => { calls.push({ table, method: prop, args }); return new Proxy(p, handler); };
    },
  };
  return new Proxy(p, handler);
}

vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: (t: string) => chain(t) } }));
vi.mock("@/integrations/supabase/db", () => ({ dbUntyped: { from: (t: string) => chain(t) } }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ tenant: { id: "t-1" }, user: { id: "u-1" } }) }));
vi.mock("@/lib/audit-log", () => ({ logAuditAction: vi.fn() }));
vi.mock("@/lib/migrate-mutation", () => ({
  insertMutation: vi.fn(), updateMutation: vi.fn(), softDeleteMutation: vi.fn(), migrateMutation: vi.fn(),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));

import { computeMatches, isPlanManagerIntakePayable } from "@/lib/reconciliation-engine";
import BankReconciliation from "@/components/finance/BankReconciliation";

const tx = { id: "tx-1", tenant_id: "t-1", transaction_date: "2026-10-10", description: "Payment INV-0042 thank you", amount: 202.68, reference: "INV-0042", status: "unmatched", direction: "credit" };
const own = { id: "own", invoice_number: "INV-0042", total: 202.68, due_date: "2026-10-10", status: "sent", partner_id: "p-1", invoice_type: "invoice", source_type: "client_shift" };
const pmPayable = { id: "pm", invoice_number: "INV-0042", total: 202.68, due_date: "2026-10-11", status: "draft", partner_id: null, invoice_type: "payable", source_type: "pm_intake" };

describe("bank reconciliation matches the tenant's own invoices only", () => {
  it("recognises a plan manager's received provider invoice", () => {
    expect(isPlanManagerIntakePayable(pmPayable)).toBe(true);
    expect(isPlanManagerIntakePayable(own)).toBe(false);
    // the tenant's own payables (e.g. a purchase) are still its own
    expect(isPlanManagerIntakePayable({ invoice_type: "payable", source_type: "purchase_order" })).toBe(false);
    expect(isPlanManagerIntakePayable({ invoice_type: "payable", source_type: null })).toBe(false);
  });

  it("a provider's INV-0042 with the same amount never competes with the tenant's own INV-0042", () => {
    // listed first (later due date), it would otherwise have tied at full confidence and won the auto-match
    const m = computeMatches([tx], [pmPayable, own], []);
    expect(m.map((x) => x.linkedId)).toEqual(["own"]);
    expect(m[0].confidence).toBeGreaterThanOrEqual(90);
  });

  it("a bank line is never matched to a PM payable on its own", () => {
    expect(computeMatches([tx], [pmPayable], [])).toEqual([]);
  });

  it("the tenant's own payables are still matched as before", () => {
    const ownPayable = { ...own, id: "own-pay", invoice_type: "payable", source_type: "purchase_order" };
    expect(computeMatches([tx], [ownPayable], []).map((x) => x.linkedId)).toEqual(["own-pay"]);
  });

  it("the invoices it loads for matching leave PM-intake payables out at the source", async () => {
    calls.length = 0;
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
    render(<BankReconciliation />, { wrapper });
    await waitFor(() => expect(calls.some((c) => c.table === "invoices" && c.method === "limit")).toBe(true));
    const inv = calls.filter((c) => c.table === "invoices");
    expect(inv.find((c) => c.method === "select")?.args[0]).toMatch(/invoice_type, source_type/);
    expect(inv.find((c) => c.method === "eq")?.args).toEqual(["tenant_id", "t-1"]);
    expect(inv.find((c) => c.method === "or")?.args[0]).toBe("invoice_type.neq.payable,source_type.is.null,source_type.neq.pm_intake");
  });
});

// S01: the Support at Home statements tab only shows and sends what the server works out. These tests render the
// tab with the database mocked: the month's rows come from sah_statement_overview; a blocked statement cannot be
// issued; issuing calls sah_issue_monthly_statement with the month, the final flag and the email choice.
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";

const rpc = vi.fn();
vi.mock("@/integrations/supabase/db", () => ({
  dbUntyped: { from: () => ({ select: () => ({ eq: () => ({ order: async () => ({ data: [], error: null }) }) }) }) },
  dbRpc: (...args: unknown[]) => rpc(...args),
}));
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ tenant: { id: "t1" }, user: { id: "u1" }, hasRole: (r: string) => r === "company_admin" }),
}));
const toastSuccess = vi.fn();
const toastError = vi.fn();
vi.mock("sonner", () => ({ toast: { success: (...a: unknown[]) => toastSuccess(...a), error: (...a: unknown[]) => toastError(...a), info: vi.fn() } }));
vi.mock("@/lib/print-html", () => ({ printHtml: vi.fn(async () => undefined) }));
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

import SahStatementsTab from "@/components/client-management/SahStatementsTab";
import { endedMonths } from "@/lib/sah-statements";

const base = {
  subsidy: "142.50", contribution: "17.50", to_invoice: "12.50", unclaimed_services: 0, unpriced_lines: 0,
  statement_id: null, issued_at: null, invoice_number: null, emailed_to: null, email_skipped_reason: null, issue_by: "2099-12-31",
};
const preview = (blockers = { unclaimed_services: 0, unpriced_lines: 0, lines_need_reprice: 0 }) => ({
  html: "<p>statement</p>", totals: { contribution: 17.5, subsidy: 142.5, adjustments: -5, to_invoice: 12.5 },
  blockers, warnings: { rejected_lines: 0, sent_lines_mismatch: 0, services_awaiting_approval: 0 }, issued: null,
});

function renderTab() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}><SahStatementsTab /></QueryClientProvider>);
}

beforeEach(() => { rpc.mockReset(); toastSuccess.mockReset(); toastError.mockReset(); });

describe("SahStatementsTab", () => {
  it("lists the month from the server and issues a statement with the chosen options", async () => {
    rpc.mockImplementation(async (fn: string) => {
      if (fn === "sah_statement_overview") return { data: [{ ...base, client_id: "c1", client_name: "Pat", services: 2 }], error: null };
      if (fn === "sah_statement_preview") return { data: preview(), error: null };
      if (fn === "sah_issue_monthly_statement") return { data: { invoice_number: "SAHC-0001", invoice_total: 12.5, emailed_to: "pat@x.test", email_skipped_reason: null }, error: null };
      return { data: null, error: null };
    });
    renderTab();
    fireEvent.click(await screen.findByRole("button", { name: "Preview" }));
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByText(/Invoice on issue/);
    // Do not email this one.
    fireEvent.click(within(dialog).getAllByRole("checkbox")[0]);
    fireEvent.click(within(dialog).getByRole("button", { name: "Issue statement" }));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("sah_issue_monthly_statement", expect.objectContaining({
      _client_id: "c1", _final: false, _send_email: false })));
    // The month issued is the one shown: by default the last month that has ended.
    const call = rpc.mock.calls.find((c) => c[0] === "sah_issue_monthly_statement")!;
    expect((call[1] as { _month: string })._month).toBe(endedMonths(new Date(), 1)[0]);
    await waitFor(() => expect(toastSuccess).toHaveBeenCalled());
    expect(String(toastSuccess.mock.calls[0][0])).toMatch(/SAHC-0001/);
  });

  it("does not let a blocked statement be issued and says why", async () => {
    rpc.mockImplementation(async (fn: string) => {
      if (fn === "sah_statement_overview") return { data: [{ ...base, client_id: "c2", client_name: "Quin", services: 1, unclaimed_services: 1 }], error: null };
      if (fn === "sah_statement_preview") return { data: preview({ unclaimed_services: 1, unpriced_lines: 0, lines_need_reprice: 0 }), error: null };
      return { data: null, error: null };
    });
    renderTab();
    expect(await screen.findByText(/1 delivered service\(s\) not yet built into claims/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByText(/cannot be issued yet/);
    expect(within(dialog).getByRole("button", { name: "Issue statement" })).toBeDisabled();
    expect(rpc.mock.calls.some((c) => c[0] === "sah_issue_monthly_statement")).toBe(false);
  });

  it("shows the server's refusal in plain language", async () => {
    rpc.mockImplementation(async (fn: string) => {
      if (fn === "sah_statement_overview") return { data: [{ ...base, client_id: "c1", client_name: "Pat", services: 2 }], error: null };
      if (fn === "sah_statement_preview") return { data: preview(), error: null };
      if (fn === "sah_issue_monthly_statement") return { data: null, error: { message: "already_issued" } };
      return { data: null, error: null };
    });
    renderTab();
    fireEvent.click(await screen.findByRole("button", { name: "Preview" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(await within(dialog).findByRole("button", { name: "Issue statement" }));
    await waitFor(() => expect(toastError).toHaveBeenCalledWith("A statement for this month has already been issued."));
  });
});

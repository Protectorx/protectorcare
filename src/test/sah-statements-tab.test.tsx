// S01: the Support at Home statements tab only shows and sends what the server works out. These tests render the
// tab with the database mocked: the month's rows come from sah_statement_overview; a blocked statement cannot be
// issued; issuing calls sah_issue_monthly_statement with the month, the final flag and the email choice.
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";

const rpc = vi.fn();
// The charging start (sah_statement_settings) and whether statements exist are read straight from the tables.
let chargingFrom: string | null = "2026-10-01";
vi.mock("@/integrations/supabase/db", () => ({
  dbUntyped: {
    from: (table: string) => ({
      select: () => ({
        eq: () => {
          const res = { data: [], error: null, count: 0 };
          return {
            order: async () => res,
            maybeSingle: async () => ({ data: table === "sah_statement_settings" && chargingFrom ? { charging_from: chargingFrom } : null, error: null }),
            then: (ok: (r: unknown) => unknown) => Promise.resolve(res).then(ok),
          };
        },
      }),
    }),
  },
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
import { endedMonths, sydneyToday } from "@/lib/sah-statements";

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

beforeEach(() => { rpc.mockReset(); toastSuccess.mockReset(); toastError.mockReset(); chargingFrom = "2026-10-01"; });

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
    // It sends the total it showed: the server refuses if the figures moved since.
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("sah_issue_monthly_statement", expect.objectContaining({
      _client_id: "c1", _final: false, _send_email: false, _expected_total: 12.5 })));
    // The month issued is the one shown: by default the last month that has ended.
    const call = rpc.mock.calls.find((c) => c[0] === "sah_issue_monthly_statement")!;
    expect((call[1] as { _month: string })._month).toBe(endedMonths(sydneyToday(), 1)[0]);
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

  it("asks for the charging start before anything can be issued, and saves it", async () => {
    chargingFrom = null;
    rpc.mockImplementation(async (fn: string) => {
      if (fn === "sah_statement_overview") return { data: [], error: null };
      if (fn === "sah_set_contribution_charging_start") return { data: "2026-10-01", error: null };
      return { data: null, error: null };
    });
    renderTab();
    expect(await screen.findByText(/Choose the month statements start charging contributions from/)).toBeTruthy();
    const save = screen.getByRole("button", { name: "Save charging start" });
    expect(save).toBeDisabled();
    const selects = screen.getAllByRole("combobox");
    fireEvent.change(selects[1], { target: { value: endedMonths(sydneyToday(), 2)[1] } }); // [0] is the month picker
    fireEvent.click(save);
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("sah_set_contribution_charging_start", { _from: endedMonths(sydneyToday(), 2)[1] }));
  });

  it("a month with only a final statement shows as issued, with the final to view", async () => {
    rpc.mockImplementation(async (fn: string) => {
      if (fn === "sah_statement_overview") return { data: [{ ...base, client_id: "c3", client_name: "Fay", services: 0, final_statement_id: "f1" }], error: null };
      return { data: null, error: null };
    });
    renderTab();
    expect(await screen.findByText("Final issued")).toBeTruthy();
    expect(screen.getByRole("button", { name: /View final/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Preview" })).toBeNull();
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

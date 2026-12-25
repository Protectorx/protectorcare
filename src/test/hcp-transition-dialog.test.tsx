// S02: the Home Care Package transition dialog only shows and sends what the server works out. The database is
// mocked: the overview comes from sah_hcp_overview; saving and recording call sah_set_hcp_transition and
// sah_record_hcp_unspent with the typed values; an exit date asks sah_hcp_exit_obligations for the due dates.
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";

const rpc = vi.fn();
vi.mock("@/integrations/supabase/db", () => ({ dbRpc: (...args: unknown[]) => rpc(...args) }));
const toastSuccess = vi.fn();
const toastError = vi.fn();
vi.mock("sonner", () => ({ toast: { success: (...a: unknown[]) => toastSuccess(...a), error: (...a: unknown[]) => toastError(...a) } }));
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

import HcpTransitionDialog from "@/components/client-management/HcpTransitionDialog";

const overview = {
  transition: { hcp_level: 3, transitioned_on: "2025-11-01", first_approval_date: "2023-05-01", grandfathered: true, paid_income_tested_fee: true, notes: null },
  balances: { commonwealth_held: 5000, provider_held_commonwealth: 1200, participant: 700, total: 6900 },
  movements: [
    { id: "m1", portion: "commonwealth_held", kind: "opening", amount: 5000, effective_date: "2025-10-31", reference: "home care account", notes: null },
    { id: "m2", portion: "participant", kind: "contribution_paid", amount: -100, effective_date: "2026-11-30", reference: "November statement", notes: null },
  ],
  quarters: [{
    quarter_start: "2026-10-01", quarter_end: "2026-12-31", service_budget: 7290, spent: 7790, over_budget: 500,
    expected_provider_held_commonwealth: 500, expected_commonwealth_held: 0, not_covered: 0,
    recorded_provider_held_commonwealth: 0, recorded_commonwealth_held: 0,
  }],
};

function renderDialog() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}><HcpTransitionDialog clientId="c1" clientName="Gail" onClose={vi.fn()} /></QueryClientProvider>);
}

beforeEach(() => {
  rpc.mockReset();
  toastSuccess.mockReset();
  toastError.mockReset();
  rpc.mockImplementation(async (fn: string) => {
    if (fn === "sah_hcp_overview") return { data: overview, error: null };
    if (fn === "sah_hcp_exit_obligations") {
      return { data: { return_to_services_australia: 1200, return_by: "2027-03-01", refund_to_participant: 700, refund_by: "2027-03-11", notify_services_australia_by: "2027-01-28", finalise_claims_by: "2027-03-01" }, error: null };
    }
    return { data: null, error: null };
  });
});

describe("HcpTransitionDialog", () => {
  it("shows the transition, the balances, the movements and the quarter over budget", async () => {
    renderDialog();
    expect(await screen.findByText("Grandfathered")).toBeTruthy();
    expect(screen.getByText(/at most 25%/)).toBeTruthy();
    expect(screen.getByText("$6,900.00")).toBeTruthy();
    expect(screen.getByText("November statement")).toBeTruthy();
    expect(screen.getByText(/\$500\.00 held by us/)).toBeTruthy();
  });

  it("saves the transition with the typed values", async () => {
    renderDialog();
    await screen.findByText("Grandfathered");
    fireEvent.change(screen.getByLabelText("First approved"), { target: { value: "2024-09-13" } });
    expect(screen.getByText(/Not grandfathered/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Save transition/ }));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("sah_set_hcp_transition", expect.objectContaining({
      _client_id: "c1", _hcp_level: 3, _transitioned_on: "2025-11-01", _first_approval_date: "2024-09-13", _paid_income_tested_fee: true,
    })));
    expect(toastSuccess).toHaveBeenCalled();
  });

  it("records a movement only when it is complete, and explains a refusal", async () => {
    rpc.mockImplementation(async (fn: string) => {
      if (fn === "sah_hcp_overview") return { data: overview, error: null };
      if (fn === "sah_record_hcp_unspent") return { data: null, error: { message: "insufficient_balance: the participant portion holds 700" } };
      return { data: null, error: null };
    });
    renderDialog();
    await screen.findByText("Grandfathered");
    const record = screen.getByRole("button", { name: "Record" });
    const selects = screen.getAllByRole("combobox");
    // portion, then movement
    fireEvent.change(selects.find((s) => (s as HTMLSelectElement).value === "commonwealth_held")!, { target: { value: "participant" } });
    fireEvent.change(selects.find((s) => (s as HTMLSelectElement).value === "opening")!, { target: { value: "refunded" } });
    fireEvent.change(screen.getByLabelText("Amount ($)"), { target: { value: "800" } });
    fireEvent.change(screen.getByLabelText("Date"), { target: { value: "2026-12-02" } });
    expect((record as HTMLButtonElement).disabled).toBe(true); // a refund needs a reference
    fireEvent.change(screen.getByLabelText(/^Reference/), { target: { value: "Refund on exit" } });
    expect((record as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(record);
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("sah_record_hcp_unspent", expect.objectContaining({
      _client_id: "c1", _portion: "participant", _kind: "refunded", _amount: 800, _effective_date: "2026-12-02", _reference: "Refund on exit",
    })));
    await waitFor(() => expect(toastError).toHaveBeenCalledWith("That portion does not hold enough for this movement."));
  });

  it("asks which quarter's claims a draw-down paid", async () => {
    renderDialog();
    await screen.findByText("Grandfathered");
    const record = screen.getByRole("button", { name: "Record" });
    const selects = () => screen.getAllByRole("combobox") as HTMLSelectElement[];
    fireEvent.change(selects().find((s) => s.value === "opening")!, { target: { value: "drawdown" } });
    fireEvent.change(screen.getByLabelText("Amount ($)"), { target: { value: "300" } });
    fireEvent.change(screen.getByLabelText("Date"), { target: { value: "2027-01-10" } });
    expect((record as HTMLButtonElement).disabled).toBe(true);
    const quarter = selects().find((s) => Array.from(s.options).some((o) => o.value === "2026-10-01"))!;
    fireEvent.change(quarter, { target: { value: "2026-10-01" } });
    expect((record as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(record);
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("sah_record_hcp_unspent", expect.objectContaining({
      _kind: "drawdown", _amount: 300, _effective_date: "2027-01-10", _claim_quarter: "2026-10-01",
    })));
  });

  it("removes a transition recorded in error, after confirming", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    renderDialog();
    await screen.findByText("Grandfathered");
    fireEvent.click(screen.getByRole("button", { name: "Remove transition" }));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("sah_delete_hcp_transition", { _client_id: "c1" }));
    expect(confirm).toHaveBeenCalled();
    confirm.mockRestore();
  });

  it("shows what an exit leaves to do, and by when", async () => {
    renderDialog();
    await screen.findByText("Grandfathered");
    fireEvent.change(screen.getByLabelText("Exit date"), { target: { value: "2026-12-31" } });
    expect(await screen.findByText(/Return \$1,200\.00 .* to Services Australia by 1 Mar 2027/)).toBeTruthy();
    expect(screen.getByText(/Refund \$700\.00 .* by 11 Mar 2027/)).toBeTruthy();
    expect(screen.getByText(/Notify Services Australia of the exit by 28 Jan 2027/)).toBeTruthy();
    expect(rpc).toHaveBeenCalledWith("sah_hcp_exit_obligations", { _client_id: "c1", _exit_date: "2026-12-31" });
  });
});

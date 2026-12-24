// C18: banning orders under three Acts, shown to participants, family and coordinators (s 13D(5)-(6)). The database
// rules are pinned by supabase/tests/platform_banning_orders_regression.sql; this pins the display.
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { banningCheckLine, banningSummary, type BanningCheckRow } from "@/lib/banning-orders";

const rpc = vi.fn();
vi.mock("@/integrations/supabase/db", () => ({ dbRpc: (...a: unknown[]) => rpc(...a) }));
import WorkerBanningChecks from "@/components/WorkerBanningChecks";

const row = (over: Partial<BanningCheckRow>): BanningCheckRow => ({
  register: "ndis_act", label: "NDIS Commission register", status: "no_order_in_force", checked_on: "2026-12-12",
  next_check_due: "2027-03-12", ...over,
});
const all = (s: BanningCheckRow["status"][]): BanningCheckRow[] =>
  (["ndis_act", "aged_care_act_2024", "acqsc_act_2018"] as const).map((register, i) => row({ register, status: s[i] }));

describe("banning order lines", () => {
  it("say what was found under each Act", () => {
    expect(banningCheckLine(row({}))).toBe("NDIS Act 2013: no banning order in force (checked 12 Dec 2026)");
    expect(banningCheckLine(row({ register: "aged_care_act_2024", status: "in_force" }))).toBe("Aged Care Act 2024: a banning order is in force (checked 12 Dec 2026)");
    expect(banningCheckLine(row({ register: "acqsc_act_2018", status: "not_checked", checked_on: null }))).toBe("ACQSC Act 2018: not checked yet");
    expect(banningCheckLine(row({ status: "check_overdue" }))).toBe("NDIS Act 2013: no banning order in force when last checked (12 Dec 2026); a recheck is due");
  });
  it("sum up with the worst result", () => {
    expect(banningSummary(all(["no_order_in_force", "no_order_in_force", "no_order_in_force"]))).toEqual({ text: "No banning order in force under the NDIS or aged care Acts", tone: "ok" });
    expect(banningSummary(all(["no_order_in_force", "not_checked", "no_order_in_force"])).tone).toBe("warn");
    expect(banningSummary(all(["check_overdue", "no_order_in_force", "in_force"]))).toEqual({ text: "A banning order is in force", tone: "bad" });
    expect(banningSummary([]).tone).toBe("warn");
  });
});

const at = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><WorkerBanningChecks shiftId="s1" /></QueryClientProvider>);

describe("the worker's banning orders on a visit", () => {
  beforeEach(() => rpc.mockReset());
  it("shows the three results for the shift's worker", async () => {
    rpc.mockResolvedValue({ data: all(["no_order_in_force", "no_order_in_force", "not_checked"]), error: null });
    at();
    expect(await screen.findByText("Banning orders: Banning order checks are not all current")).toBeTruthy();
    expect(screen.getByText("NDIS Act 2013: no banning order in force (checked 12 Dec 2026)")).toBeTruthy();
    expect(screen.getByText("ACQSC Act 2018: not checked yet")).toBeTruthy();
    expect(rpc).toHaveBeenCalledWith("worker_banning_order_checks", { _shift: "s1" });
  });
  it("says so when the results cannot be loaded, and shows nothing when there is no worker", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "network" } });
    const first = at();
    expect(await screen.findByText("Banning order checks could not be loaded.")).toBeTruthy();
    first.unmount();
    rpc.mockReset();
    rpc.mockResolvedValue({ data: [], error: null });
    const { container } = at();
    await waitFor(() => expect(rpc).toHaveBeenCalled());
    expect(container.textContent).toBe("");
  });
});

// SEC7a: a 'clock_time_differs' alert (a check-in or check-out that reached the server well after the device's time)
// holds the record's pay; it offers a manager "Use the device's times" and "Use the server's times"
// (accept_device_clock_times), each after a confirmation. Read-only viewers do not see them.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const h = vi.hoisted(() => ({ rpc: [] as Array<[string, Record<string, unknown>]>, alerts: [] as Array<Record<string, unknown>> }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ tenant: { id: "t1" }, user: { id: "u1" } }) }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));
vi.mock("@/integrations/supabase/db", () => {
  const q: Record<string, unknown> = {};
  for (const m of ["select", "eq", "in", "order", "limit"]) q[m] = () => q;
  q.then = (res: (v: unknown) => unknown) => Promise.resolve({ data: h.alerts, error: null }).then(res);
  return {
    dbUntyped: { from: () => q },
    dbRpc: async (fn: string, args: Record<string, unknown>) => { h.rpc.push([fn, args]); return { data: { records: 1 }, error: null }; },
  };
});

const alert = (type: string) => ({
  id: "al1", alert_type: type, status: "open", severity: "medium", title: "Clock time differs from the device",
  description: "The device sent a check-in of 24 Dec 09:00; it reached the server at 24 Dec 13:30.", created_at: "2026-12-24T03:30:00Z",
  shift_id: "sh1", employees: { full_name: "Sam Worker" }, clients: { name: "Emma" }, client_shifts: { shift_date: "2026-12-24", start_time: "09:00:00" },
});
const renderIt = async (props: Record<string, unknown> = {}) => {
  const { default: ShiftAlertsManager } = await import("@/components/ShiftAlertsManager");
  render(<QueryClientProvider client={new QueryClient()}><ShiftAlertsManager {...props} /></QueryClientProvider>);
};

beforeEach(() => { h.rpc = []; h.alerts = [alert("clock_time_differs")]; vi.spyOn(window, "confirm").mockReturnValue(true); });

describe("the clock-time alert", () => {
  it("lets a manager take the device's times for the shift", async () => {
    await renderIt();
    fireEvent.click(await screen.findByRole("button", { name: "Use the device's times" }));
    await waitFor(() => expect(h.rpc).toEqual([["accept_device_clock_times", { _shift_id: "sh1", _notes: null, _use_server: false }]]));
  });
  it("lets a manager take the server's times instead", async () => {
    await renderIt();
    fireEvent.click(await screen.findByRole("button", { name: "Use the server's times" }));
    await waitFor(() => expect(h.rpc).toEqual([["accept_device_clock_times", { _shift_id: "sh1", _notes: null, _use_server: true }]]));
  });
  it("does nothing when the confirmation is cancelled", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(false);
    await renderIt();
    fireEvent.click(await screen.findByRole("button", { name: "Use the device's times" }));
    fireEvent.click(screen.getByRole("button", { name: "Use the server's times" }));
    await new Promise((r) => setTimeout(r, 20));
    expect(h.rpc).toEqual([]);
  });
  it("is not offered to read-only viewers, nor on other alerts", async () => {
    await renderIt({ readOnly: true });
    await screen.findByText(/Clock time differs/);
    expect(screen.queryByRole("button", { name: "Use the device's times" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Use the server's times" })).toBeNull();
  });
  it("offers no plain Resolve on a clock alert, which would leave the pay held unseen (SEC7A2)", async () => {
    await renderIt();
    await screen.findByRole("button", { name: "Use the device's times" });
    expect(screen.queryByRole("button", { name: /^Resolve/ })).toBeNull();
  });
  it("still offers Resolve on other alerts", async () => {
    h.alerts = [alert("missed_checkin")];
    await renderIt();
    expect(await screen.findByRole("button", { name: /^Resolve/ })).toBeTruthy();
  });
  it("is not offered on another kind of alert", async () => {
    h.alerts = [alert("missed_checkin")];
    await renderIt();
    await screen.findByText(/Clock time differs/);
    expect(screen.queryByRole("button", { name: "Use the device's times" })).toBeNull();
  });
});

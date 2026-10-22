// E2E bug #7: after a successful check-in (RPC ok, "Checked in" toast) the worker app stayed on Check in.
// useCheckIn never refreshed the ["wm-shift", …] query, so On shift rendered the cached pre-check-in
// shift (checked_in_at null) and bounced straight back to /checkin.
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const toastFns = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast: toastFns }));
vi.mock("@/contexts/WorkerSessionContext", () => ({ useWorkerSession: () => ({ session: { token: "tok-1" } }) }));

const server = { checkedInAt: null as string | null, calls: [] as string[], failShift: false };
const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

function shiftRow() {
  return {
    id: "s1", shift_date: "2026-10-21", start_time: "08:45", end_time: "11:45", status: server.checkedInAt ? "in_progress" : "scheduled",
    service: "Personal care", funding_tag: null, ref: "S-1", checked_in_at: server.checkedInAt, checked_out_at: null,
    client: { name: "Alex Client", first: "Alex", address: null, address_short: null, lat: null, lng: null, radius_m: 100, about: null, about_detail: null },
    tasks: ["Shower support"], medications: [], km_rate: 0.99, schads_level: 2, coordinator: null,
  };
}

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: async (fn: string) => {
      server.calls.push(fn);
      // A real round trip, so a stale cache and a refetch in flight can both be observed.
      await delay(15);
      if (fn === "worker_mobile_get_shift") return server.failShift ? { data: null, error: { message: "network down" } } : { data: shiftRow(), error: null };
      if (fn === "worker_mobile_check_in") { server.checkedInAt = new Date().toISOString(); return { data: { ok: true, attendance_id: "a1" }, error: null }; }
      return { data: [], error: null };
    },
  },
}));

import CheckIn from "@/pages/mobile/CheckIn";
import OnShift from "@/pages/mobile/OnShift";

function Where() {
  const loc = useLocation();
  return <div data-testid="where">{loc.pathname}</div>;
}

beforeEach(() => {
  server.checkedInAt = null;
  server.calls = [];
  toastFns.success.mockClear();
  toastFns.error.mockClear();
  try { localStorage.clear(); } catch { /* ignore */ }
});

describe("worker app check-in → On shift (bug #7)", () => {
  it("lands on On shift after a successful check-in and stays there", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/m/shift/s1/checkin"]}>
          <Routes>
            <Route path="/m/shift/:id/checkin" element={<CheckIn />} />
            <Route path="/m/shift/:id/on" element={<OnShift />} />
          </Routes>
          <Where />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const button = await screen.findByRole("button", { name: /Check in — .* shift/ });
    fireEvent.click(button);

    expect(await screen.findByText("On shift")).toBeInTheDocument();
    expect(screen.getByTestId("where")).toHaveTextContent("/m/shift/s1/on");
    expect(toastFns.success).toHaveBeenCalledWith("Checked in");

    // Give any late effect (a bounce on stale data) the chance to fire; the worker must still be on shift.
    await delay(80);
    expect(screen.getByTestId("where")).toHaveTextContent("/m/shift/s1/on");
    expect(screen.queryByRole("button", { name: /Check in — .* shift/ })).toBeNull();
    expect(screen.getByText(/Checked in · Alex Client/)).toBeInTheDocument();
  });

  it("On shift still sends a worker who is not checked in back to Check in", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/m/shift/s1/on"]}>
          <Routes>
            <Route path="/m/shift/:id/checkin" element={<CheckIn />} />
            <Route path="/m/shift/:id/on" element={<OnShift />} />
          </Routes>
          <Where />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent("/m/shift/s1/checkin"));
    expect(await screen.findByRole("button", { name: /Check in — .* shift/ })).toBeInTheDocument();
  });
});

describe("On shift when the re-read fails (bug #7)", () => {
  it("shows the retry card instead of bouncing on the stale pre-check-in copy", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    // The cache holds the pre-check-in shift; the server re-read then fails.
    qc.setQueryData(["wm-shift", "tok-1", "s1"], shiftRow());
    await qc.invalidateQueries({ queryKey: ["wm-shift"] }, { cancelRefetch: false }).catch(() => undefined);
    server.failShift = true;
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/m/shift/s1/on"]}>
          <Routes>
            <Route path="/m/shift/:id/checkin" element={<CheckIn />} />
            <Route path="/m/shift/:id/on" element={<OnShift />} />
          </Routes>
          <Where />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByText(/Couldn’t load this shift/)).toBeInTheDocument();
    await delay(60);
    expect(screen.getByTestId("where")).toHaveTextContent("/m/shift/s1/on");
    server.failShift = false;
  });
});

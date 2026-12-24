// P04: the worker sees the client's alerts at check-in and on shift (worker_mobile_get_shift 'alerts'), and a
// critical alert must be acknowledged before check-in unlocks.
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ClientAlertItem } from "@/lib/contact-preference";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/contexts/WorkerSessionContext", () => ({ useWorkerSession: () => ({ session: { token: "tok-1" } }) }));

const server = { alerts: [] as ClientAlertItem[], checkedInAt: null as string | null, calls: [] as string[] };

const ALERTS: ClientAlertItem[] = [
  { kind: "allergy", level: "critical", label: "Allergy", title: "Peanuts", detail: "Anaphylaxis · Swelling of the throat" },
  { kind: "alert", level: "warning", label: "Home access", title: "Dog on property", detail: "Ask for it to be put out back." },
  { kind: "contact", level: "info", label: "Contact", title: "Written contact only: no phone calls or texts", detail: null },
];

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: async (fn: string) => {
      server.calls.push(fn);
      if (fn === "worker_mobile_get_shift") {
        return { data: {
          id: "s1", shift_date: "2026-12-23", start_time: "09:00", end_time: "11:00", status: server.checkedInAt ? "in_progress" : "scheduled",
          service: "Personal care", funding_tag: null, ref: "TS-1", checked_in_at: server.checkedInAt, checked_out_at: null,
          client: { name: "Alex Rivers", first: "Alex", address: null, address_short: null, lat: null, lng: null, radius_m: 100,
                    about: null, about_detail: null, contact_preference: "written", contact_preference_note: null },
          alerts: server.alerts, tasks: ["Shower support"], medications: [], km_rate: 0.99, schads_level: 2, coordinator: null,
        }, error: null };
      }
      if (fn === "worker_mobile_check_in") { server.checkedInAt = new Date().toISOString(); return { data: { ok: true, attendance_id: "a1" }, error: null }; }
      return { data: [], error: null };
    },
  },
}));

import CheckIn from "@/pages/mobile/CheckIn";
import OnShift from "@/pages/mobile/OnShift";

function renderAt(path: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/m/shift/:id/checkin" element={<CheckIn />} />
          <Route path="/m/shift/:id/on" element={<OnShift />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  server.alerts = [];
  server.checkedInAt = null;
  server.calls = [];
  try { localStorage.clear(); } catch { /* ignore */ }
});

describe("client alerts in the worker app", () => {
  it("shows the alerts at check-in, most serious first, and holds check-in until the critical one is read", async () => {
    server.alerts = ALERTS;
    renderAt("/m/shift/s1/checkin");
    const panel = await screen.findByTestId("shift-alerts");
    const items = within(panel).getAllByRole("listitem");
    expect(items.map((li) => li.getAttribute("data-level"))).toEqual(["critical", "warning", "info"]);
    expect(within(panel).getByText("Peanuts")).toBeInTheDocument();
    expect(within(panel).getByText("Anaphylaxis · Swelling of the throat")).toBeInTheDocument();
    expect(within(panel).getByText(/1 critical/)).toBeInTheDocument();

    const held = screen.getByRole("button", { name: "Read the critical alerts first" });
    expect(held).toBeDisabled();
    fireEvent.click(held);
    expect(server.calls).not.toContain("worker_mobile_check_in");

    fireEvent.click(screen.getByRole("checkbox", { name: /I have read the critical alert for Alex/ }));
    const go = screen.getByRole("button", { name: /Check in — .* shift/ });
    expect(go).toBeEnabled();
    fireEvent.click(go);
    expect(await screen.findByText("On shift")).toBeInTheDocument();
    expect(server.calls).toContain("worker_mobile_check_in");
  });

  it("needs no acknowledgement when nothing is critical, and shows nothing when there are no alerts", async () => {
    server.alerts = ALERTS.filter((a) => a.level !== "critical");
    const { unmount } = renderAt("/m/shift/s1/checkin");
    expect(await screen.findByTestId("shift-alerts")).toBeInTheDocument();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.getByRole("button", { name: /Check in — .* shift/ })).toBeEnabled();
    unmount();

    server.alerts = [];
    renderAt("/m/shift/s1/checkin");
    expect(await screen.findByRole("button", { name: /Check in — .* shift/ })).toBeEnabled();
    expect(screen.queryByTestId("shift-alerts")).toBeNull();
  });

  it("keeps the alerts on screen while on shift", async () => {
    server.alerts = ALERTS;
    server.checkedInAt = new Date().toISOString();
    renderAt("/m/shift/s1/on");
    const panel = await screen.findByTestId("shift-alerts");
    expect(within(panel).getByText("Dog on property")).toBeInTheDocument();
    expect(within(panel).getByText("Written contact only: no phone calls or texts")).toBeInTheDocument();
  });
});

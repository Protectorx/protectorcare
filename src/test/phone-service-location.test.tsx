// Q32: the worker's phone follows a shift's service location (#182). A shift the office records as
// happening away from the participant's address is shown at that place (suburb and postcode) and, with no
// pin there, check-in does not wait for the phone to be inside the home fence.
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/contexts/WorkerSessionContext", () => ({ useWorkerSession: () => ({ session: { token: "tok-1" } }) }));
vi.mock("@/hooks/use-passive-position", () => ({ usePassivePosition: () => null }));
vi.mock("@/components/mobile/ReadinessCard", () => ({ ReadinessCard: () => null }));
vi.mock("@/components/clients/ClientAlertsPanel", () => ({ ClientAlertsPanel: () => null }));
vi.mock("@/integrations/supabase/db", () => {
  const q: Record<string, unknown> = {};
  for (const k of ["select", "eq", "order", "limit"]) q[k] = () => q;
  q.maybeSingle = () => Promise.resolve({ data: null, error: null });
  q.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(ok);
  return { dbUntyped: { from: () => q } };
});

const server = { shift: {} as Record<string, unknown>, today: [] as Record<string, unknown>[] };

const clientPin = { latitude: -33.815 as number | null, longitude: 151.001 as number | null, geofence_radius_meters: 100 };
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: () => {
      const q: Record<string, unknown> = {};
      for (const k of ["select", "eq"]) q[k] = () => q;
      q.single = () => Promise.resolve({ data: clientPin, error: null });
      return q;
    },
    rpc: async (fn: string) => {
      if (fn === "worker_mobile_get_shift") return { data: server.shift, error: null };
      if (fn === "worker_mobile_get_today_shifts") return { data: server.today, error: null };
      if (fn === "worker_mobile_get_upcoming") return { data: [], error: null };
      return { data: null, error: null };
    },
  },
}));

import CheckIn from "@/pages/mobile/CheckIn";
import ShiftDone from "@/pages/mobile/ShiftDone";
import Today from "@/pages/mobile/Today";
import { shiftPlace } from "@/lib/worker-shift";
import { checkShiftGeofence } from "@/lib/geofence-engine";
import { ShiftDetailSheet } from "@/components/schedule/ShiftDetailSheet";
import type { ScheduleShift } from "@/lib/schedule";

const client = (pin: boolean) => ({
  name: "Casey Client", first: "Casey", address: "1 Test Street, Parramatta", address_short: "1 Test Street",
  lat: pin ? -33.815 : null, lng: pin ? 151.001 : null, radius_m: 100, about: null, about_detail: null,
});
const shift = (servicePlace: string | null) => ({
  id: "s1", shift_date: "2026-12-25", start_time: "02:00", end_time: "04:00", status: "scheduled",
  service: "Personal care", funding_tag: "NDIS", ref: "S-1", checked_in_at: null, checked_out_at: null,
  service_place: servicePlace, client: client(servicePlace === null),
  tasks: [], medications: [], km_rate: 0.99, schads_level: 2, coordinator: null,
});
const todayRow = (id: string, start: string, servicePlace: string | null) => ({
  id, shift_date: "2026-12-25", start_time: start, end_time: "23:00", notes: null, status: "scheduled",
  client_id: "c1", client_name: "Casey Client", client_address: "1 Test Street, Parramatta", service: "Personal care", funding_tag: "NDIS",
  client_lat: servicePlace ? null : -33.815, client_lng: servicePlace ? null : 151.001, radius_m: 100,
  checked_in_at: null, checked_out_at: null, worked_hours: null, mileage_km: null, ref: `S-${id}`, service_place: servicePlace,
});

function renderAt(path: string, el: JSX.Element, route: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[path]}><Routes><Route path={route} element={el} /></Routes></MemoryRouter>
    </QueryClientProvider>,
  );
}

// The phone's position: a fix in Mount Isa, a refusal, or no geolocation at all.
type Geo = { lat: number; lng: number } | "denied" | null;
function setGeo(g: Geo) {
  if (g === null) { delete (navigator as unknown as Record<string, unknown>).geolocation; return; }
  Object.defineProperty(navigator, "geolocation", {
    configurable: true,
    value: {
      watchPosition: (ok: (p: unknown) => void, err: (e: { code: number }) => void) => {
        setTimeout(() => (g === "denied" ? err({ code: 1 }) : ok({ coords: { latitude: g.lat, longitude: g.lng, accuracy: 10 } })), 0);
        return 1;
      },
      clearWatch: () => {},
    },
  });
}

beforeEach(() => { server.shift = {}; server.today = []; setGeo(null); try { sessionStorage.clear(); } catch { /* ignore */ } });

describe("check-in at a recorded service location", () => {
  it("names the place and, with the phone's location, does not wait for the home fence", async () => {
    server.shift = shift("Mount Isa 4825");
    setGeo({ lat: -20.7256, lng: 139.4927 });
    renderAt("/m/shift/s1/checkin", <CheckIn />, "/m/shift/:id/checkin");
    expect(await screen.findByText(/This support happens in Mount Isa 4825, not at Casey’s home address/)).toBeInTheDocument();
    expect(screen.getByText("Support location")).toBeInTheDocument();
    expect(screen.getByText("Mount Isa 4825")).toBeInTheDocument();
    await waitFor(() => expect((screen.getByRole("button", { name: /Check in — .* shift/ }) as HTMLButtonElement).disabled).toBe(false));
    expect(screen.queryByText(/1 Test Street/i)).toBeNull();
  });

  it("still needs the phone's location there (it is recorded with the check-in)", async () => {
    server.shift = shift("Mount Isa 4825");
    setGeo("denied");
    renderAt("/m/shift/s1/checkin", <CheckIn />, "/m/shift/:id/checkin");
    expect(await screen.findByText(/Check-in needs your location, which is recorded with it/)).toBeInTheDocument();
    expect(screen.getByText("Turn on location")).toBeInTheDocument();
    expect((screen.getByRole("button", { name: /Check in — .* shift/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("a shift at the participant's address still waits for the phone to be inside the fence", async () => {
    server.shift = shift(null);
    renderAt("/m/shift/s1/checkin", <CheckIn />, "/m/shift/:id/checkin");
    const button = await screen.findByRole("button", { name: /Check in — .* shift/ });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByText(/Support location/)).toBeNull();
  });
});

describe("Today", () => {
  it("shows where the support happens, for the next shift and the ones later today", async () => {
    server.today = [todayRow("a", "21:00", "Mount Isa 4825"), todayRow("b", "22:00", null), todayRow("c", "22:30", "Cairns 4870")];
    renderAt("/m/today", <Today />, "/m/today");
    expect(await screen.findByText("Support in Mount Isa 4825")).toBeInTheDocument();
    expect(screen.getByText("Personal care · 1 Test Street, Parramatta")).toBeInTheDocument();
    expect(screen.getByText("Personal care · Support in Cairns 4870")).toBeInTheDocument();
  });
});

describe("Shift done", () => {
  it("the up-next card names where the next support happens", async () => {
    sessionStorage.setItem("pc_wm_done_s0", JSON.stringify({ ref: "S-0", hours: 2, first: "Casey", client: "Casey Client", service: "Personal care", coordinators_notified: 0, checked_out_at: "10:00" }));
    server.today = [todayRow("s0", "08:00", null), todayRow("a", "21:00", "Mount Isa 4825")];
    renderAt("/m/shift/s0/done", <ShiftDone />, "/m/shift/:id/done");
    expect(await screen.findByText("Support in Mount Isa 4825")).toBeInTheDocument();
  });
});

describe("shiftPlace", () => {
  it("is the recorded place when there is one, else the participant's address", () => {
    expect(shiftPlace("1 Test Street, Parramatta", "Mount Isa 4825")).toBe("Support in Mount Isa 4825");
    expect(shiftPlace("1 Test Street, Parramatta", null)).toBe("1 Test Street, Parramatta");
    expect(shiftPlace(null, undefined)).toBeNull();
  });
});

describe("the office's shift detail", () => {
  const officeShift = (over: Partial<ScheduleShift>): ScheduleShift => ({
    id: "s1", client_id: "c1", employee_id: "e1", shift_date: "2026-12-25", start_time: "02:00", end_time: "04:00",
    status: "scheduled", compliance_status: null, segment: "ndis", ndis_support_item_number: "01_011_0107_1_1",
    service_type: null, unit_price: 70.23, title: null, notes: null, is_locked: false, shift_pay_locked: false,
    is_sleepover: false, is_broken_shift: false, schads_level: 2,
    clients: { name: "Casey Client", segment: "ndis", latitude: null, longitude: null }, employees: { full_name: "Wendy Worker" },
    ...over,
  });
  const props = {
    onOpenChange: () => {}, flags: [], alerts: [], pendingOffers: 0, canManage: true, approving: false, isPrinting: false,
    onEdit: () => {}, onBroadcast: () => {}, onApprove: () => {}, onComplete: () => {}, onCancel: () => {}, onPrint: () => {}, onShowAlerts: () => {},
  };
  const renderSheet = (sh: ScheduleShift) => render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ShiftDetailSheet shift={sh} {...props} />
    </QueryClientProvider>,
  );

  it("shows where the support happens when it is not the participant's address", async () => {
    renderSheet(officeShift({ service_postcode: "4825", service_locality: "Mount Isa", service_location_reason: "Family visit this week" }));
    expect(await screen.findByText("Where")).toBeInTheDocument();
    expect(screen.getByText(/Mount Isa 4825/)).toBeInTheDocument();
    expect(screen.getByText(/not the participant's address: Family visit this week/)).toBeInTheDocument();
  });

  it("has no Where row for a shift at the participant's address", async () => {
    renderSheet(officeShift({}));
    expect(await screen.findByText("Worker")).toBeInTheDocument();
    expect(screen.queryByText("Where")).toBeNull();
  });
});

describe("the web worker portal's geofence", () => {
  it("fences a shift at the participant's address on the pin, and not one held elsewhere", async () => {
    expect((await checkShiftGeofence({ service_postcode: null }, "c1", -20.7256, 139.4927)).allowed).toBe(false);
    expect((await checkShiftGeofence(null, "c1", -33.8151, 151.0011)).allowed).toBe(true);
    expect((await checkShiftGeofence({ service_postcode: "4825" }, "c1", -20.7256, 139.4927)).allowed).toBe(true);
  });
});

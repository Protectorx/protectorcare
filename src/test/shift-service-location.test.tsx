import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";

// Shift service location (20261223232400_shift_service_location.sql): an NDIS shift says where the
// support happens, pre-filled with the participant's address; a shift left there stores nothing, a
// place priced above home needs a reason, and an unrelated edit never rewrites the location.

const rpc = vi.fn();
const updateMutation = vi.fn();
const insertMutation = vi.fn();
let stored: Record<string, unknown> | null = null;
const clientRows = [
  { id: "c1", name: "Sam Sydney", segment: "ndis", zip_code: "2000", city: "Sydney" },
  { id: "c2", name: "Ada Aged", segment: "aged_care", zip_code: "2000", city: "Sydney" },
];

const chain = (result: () => unknown) => {
  const q: Record<string, unknown> = {};
  for (const k of ["select", "eq", "lte", "or", "order", "in"]) q[k] = () => q;
  q.maybeSingle = () => Promise.resolve(result());
  q.then = (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve(result()).then(ok, bad);
  return q;
};

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (table: string) => chain(() => ({ data: table === "clients" ? clientRows : [], error: null })),
  },
}));
vi.mock("@/integrations/supabase/db", () => ({
  dbRpc: (...args: unknown[]) => rpc(...args),
  dbUntyped: {
    from: (table: string) => chain(() => ({ data: table === "client_shifts" ? stored : [], error: null })),
  },
}));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ tenantId: "t1", user: { id: "u1" } }) }));
vi.mock("@/lib/migrate-mutation", () => ({
  insertMutation: (...a: unknown[]) => insertMutation(...a),
  updateMutation: (...a: unknown[]) => updateMutation(...a),
}));
vi.mock("@/lib/budget-consumption", () => ({
  gateShiftFunding: vi.fn(async () => ({ allowed: true, bucketId: null, cost: 0 })),
  commitShiftFunding: vi.fn(async () => true),
}));
vi.mock("@/lib/shift-cost-estimate", () => ({ estimateAndStoreShiftCost: vi.fn(async () => undefined) }));
vi.mock("@/lib/schedule-actions", () => ({
  authorisationResetNote: vi.fn(async () => null),
  withdrawOffers: vi.fn(async () => null),
  workerClash: vi.fn(async () => null),
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() } }));

import { ShiftFormDialog } from "@/components/schedule/ShiftFormDialog";
import type { ScheduleShift } from "@/lib/schedule";
import {
  defaultServiceLocation, isParticipantAddress, serviceLocationPatch, serviceLocationProblem,
} from "@/lib/shift-service-location";
import { describePricingRegion, type PricingRegionDetail } from "@/lib/ndis-remoteness";

const wrap = (ui: ReactNode) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
};

const shift = (patch: Partial<ScheduleShift> = {}): ScheduleShift => ({
  id: "s1", client_id: "c1", employee_id: null, shift_date: "2026-12-20", start_time: "09:00:00", end_time: "10:00:00",
  status: "scheduled", compliance_status: null, segment: "ndis", ndis_support_item_number: "01_011_0107_1_1",
  service_type: null, unit_price: 70, title: null, notes: null, is_locked: false, shift_pay_locked: false,
  is_sleepover: false, is_broken_shift: false, schads_level: null,
  clients: { name: "Sam Sydney", segment: "ndis", latitude: null, longitude: null }, employees: null,
  ...patch,
});

const home = { zip_code: "2000", city: "Sydney" };

describe("shift service location helpers", () => {
  it("starts from the participant's address", () => {
    expect(defaultServiceLocation(home)).toEqual({ postcode: "2000", locality: "Sydney", reason: "" });
    expect(defaultServiceLocation({ zip_code: " 0870 ", city: " Alice Springs " })).toEqual({ postcode: "0870", locality: "Alice Springs", reason: "" });
    // A malformed or missing postcode on the participant is not copied onto the shift.
    expect(defaultServiceLocation({ zip_code: "NSW 2000", city: "Sydney" })).toEqual({ postcode: "", locality: "", reason: "" });
    expect(defaultServiceLocation(null)).toEqual({ postcode: "", locality: "", reason: "" });
  });

  it("stores nothing for the participant's own address, however it is typed", () => {
    expect(serviceLocationPatch({ postcode: "2000", locality: " sydney ", reason: "x" }, home))
      .toEqual({ service_postcode: null, service_locality: null, service_location_reason: null });
    expect(serviceLocationPatch({ postcode: "", locality: "Alice Springs", reason: "" }, home))
      .toEqual({ service_postcode: null, service_locality: null, service_location_reason: null });
    expect(isParticipantAddress({ postcode: "2000", locality: "Surry Hills", reason: "" }, home)).toBe(false);
  });

  it("stores another place with its suburb and reason, tidied", () => {
    expect(serviceLocationPatch({ postcode: " 0870 ", locality: " Alice Springs ", reason: "  Respite camp week  " }, home))
      .toEqual({ service_postcode: "0870", service_locality: "Alice Springs", service_location_reason: "Respite camp week" });
    expect(serviceLocationPatch({ postcode: "2010", locality: "", reason: "" }, home))
      .toEqual({ service_postcode: "2010", service_locality: null, service_location_reason: null });
  });

  it("asks for a reason only when the place prices above home", () => {
    const remote = { region: "remote" as const, derived_region: "remote" as const, home_region: "national" as const, reason_required: true };
    expect(serviceLocationProblem({ postcode: "0870", locality: "Alice Springs", reason: "" }, home, remote)).toMatch(/at least 10 characters/);
    expect(serviceLocationProblem({ postcode: "0870", locality: "Alice Springs", reason: " 123456789 " }, home, remote)).toMatch(/at least 10/);
    expect(serviceLocationProblem({ postcode: "0870", locality: "Alice Springs", reason: "1234567890" }, home, remote)).toBeNull();
    expect(serviceLocationProblem({ postcode: "2010", locality: "Surry Hills", reason: "" }, home,
      { region: "national", home_region: "national", reason_required: false })).toBeNull();
    // At home: never a problem, even if a stale check said otherwise.
    expect(serviceLocationProblem({ postcode: "2000", locality: "Sydney", reason: "" }, home, remote)).toBeNull();
    expect(serviceLocationProblem({ postcode: "87", locality: "", reason: "" }, home, null)).toMatch(/four digits/);
  });

  it("says a claim was priced at the shift's service location", () => {
    const d = { region: "remote", derived_region: "remote", override: false, ndis_mmm: 6, ambiguous: false, lookup_basis: "locality",
      classification: "MMM 2023", location_kind: "participant_address", location_source: "shift", postcode: "0870",
      locality: "Alice Springs", on_date: "2026-12-20" } as PricingRegionDetail;
    expect(describePricingRegion(d).text).toMatch(/from the service location on the shift \(Alice Springs 0870\)/);
  });
});

describe("shift form: where the support happens", () => {
  beforeEach(() => {
    rpc.mockReset();
    updateMutation.mockReset().mockResolvedValue(undefined);
    insertMutation.mockReset().mockResolvedValue(undefined);
    stored = null;
  });

  it("pre-fills the participant's address and leaves it alone on an unrelated edit", async () => {
    wrap(<ShiftFormDialog open onOpenChange={() => {}} shift={shift()} />);
    const pc = await screen.findByLabelText("Service postcode") as HTMLInputElement;
    await waitFor(() => expect(pc.value).toBe("2000"));
    expect((screen.getByLabelText("Service suburb") as HTMLInputElement).value).toBe("Sydney");
    expect(screen.getByText(/The participant's address/)).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText("Notes (optional)"), { target: { value: "new notes" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(updateMutation).toHaveBeenCalled());
    const update = updateMutation.mock.calls[0][2] as Record<string, unknown>;
    expect(update.notes).toBe("new notes");
    expect(update).not.toHaveProperty("service_postcode");
    expect(update).not.toHaveProperty("service_location_reason");
    // At home, the region is not even looked up.
    expect(rpc.mock.calls.filter((c) => c[0] === "ndis_shift_location_check")).toHaveLength(0);
  });

  it("a remote place needs a reason before it can be saved, then is written with it", async () => {
    rpc.mockImplementation(async (name: string) => name === "ndis_shift_location_check"
      ? { data: { region: "remote", derived_region: "remote", home_region: "national", reason_required: true }, error: null }
      : { data: null, error: null });
    wrap(<ShiftFormDialog open onOpenChange={() => {}} shift={shift()} />);
    const pc = await screen.findByLabelText("Service postcode") as HTMLInputElement;
    await waitFor(() => expect(pc.value).toBe("2000"));
    fireEvent.change(pc, { target: { value: "08a70" } });
    expect(pc.value).toBe("0870");
    fireEvent.change(screen.getByLabelText("Service suburb"), { target: { value: "Alice Springs" } });
    await screen.findByText(/priced Remote \(MMM 6\) here \(the participant's address is National\)/);
    expect(rpc).toHaveBeenCalledWith("ndis_shift_location_check",
      { _client_id: "c1", _postcode: "0870", _locality: "Alice Springs", _on: "2026-12-20" });
    const save = screen.getByRole("button", { name: "Save changes" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    expect(screen.getByRole("alert").textContent).toMatch(/at least 10 characters/);
    fireEvent.change(screen.getByLabelText("Reason for the service location"), { target: { value: "Respite week at the camp" } });
    await waitFor(() => expect(save.disabled).toBe(false));
    expect(screen.getByText(/keep the location they were priced at/)).toBeTruthy();
    fireEvent.click(save);
    await waitFor(() => expect(updateMutation).toHaveBeenCalled());
    expect(updateMutation.mock.calls[0][2]).toMatchObject({
      service_postcode: "0870", service_locality: "Alice Springs", service_location_reason: "Respite week at the camp",
    });
  });

  it("shows a stored location, and moving it back home clears it", async () => {
    stored = { service_postcode: "0870", service_locality: "Alice Springs", service_location_reason: "Respite week at the camp" };
    rpc.mockResolvedValue({ data: { region: "remote", home_region: "national", reason_required: true }, error: null });
    wrap(<ShiftFormDialog open onOpenChange={() => {}} shift={shift()} />);
    const pc = await screen.findByLabelText("Service postcode") as HTMLInputElement;
    await waitFor(() => expect(pc.value).toBe("0870"));
    expect((screen.getByLabelText("Reason for the service location") as HTMLInputElement).value).toBe("Respite week at the camp");
    fireEvent.change(pc, { target: { value: "2000" } });
    fireEvent.change(screen.getByLabelText("Service suburb"), { target: { value: "Sydney" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(updateMutation).toHaveBeenCalled());
    expect(updateMutation.mock.calls[0][2]).toMatchObject({
      service_postcode: null, service_locality: null, service_location_reason: null,
    });
  });

  it("is not shown for an aged-care shift, and nothing is written for it", async () => {
    wrap(<ShiftFormDialog open onOpenChange={() => {}} shift={shift({
      client_id: "c2", segment: "aged_care", ndis_support_item_number: null, service_type: "personal_care", unit_price: 60,
      clients: { name: "Ada Aged", segment: "aged_care", latitude: null, longitude: null },
    })} />);
    await screen.findByRole("button", { name: "Save changes" });
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByLabelText("Service postcode")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(updateMutation).toHaveBeenCalled());
    expect(updateMutation.mock.calls[0][2]).not.toHaveProperty("service_postcode");
  });
});

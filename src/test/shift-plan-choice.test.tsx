import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";

// Which plan a shift bills (20261224102600_shift_care_plan_binding.sql): with several plans covering
// the date the shift form asks which one, stores it, and the budget gate is told; with one plan it
// says which; with none it warns that the shift won't bill.

const rpc = vi.fn();
const updateMutation = vi.fn();
const insertMutation = vi.fn();
let stored: Record<string, unknown> | null = null;
let storedError: { message: string } | null = null;
let storedPending = false;
const clientRows = [
  { id: "c1", name: "Sam Sydney", segment: "ndis", zip_code: "2000", city: "Sydney" },
  { id: "c2", name: "Ada Aged", segment: "aged_care", zip_code: "2000", city: "Sydney" },
  { id: "c3", name: "Alex Alice", segment: "ndis", zip_code: "0870", city: "Alice Springs" },
];
const sahRows = [
  { service_code: "personal_care", service_name: "Personal care", price_cap: 60, unit: "hour", service_category: "clinical", is_active: true },
];
let planRows: Record<string, unknown>[] = [];
const gate = vi.fn(async (_shift: Record<string, unknown>) => ({ allowed: true, bucketId: null, cost: 0 }));
const priceRows = [
  { support_item_number: "01_011_0107_1_1", support_item_name: "Assistance with self-care", price_national: 70, unit: "H", registration_group: "0107" },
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
    from: (table: string) => chain(() => table === "client_shifts" && storedPending
      ? new Promise(() => {})
      : {
        data: table === "client_shifts" ? stored : table === "ndis_price_guide" ? priceRows : table === "sah_price_guide" ? sahRows
        : table === "care_plans" ? planRows : [],
        error: table === "client_shifts" ? storedError : null,
      }),
  },
}));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ tenantId: "t1", user: { id: "u1" } }) }));
vi.mock("@/lib/migrate-mutation", () => ({
  insertMutation: (...a: unknown[]) => insertMutation(...a),
  updateMutation: (...a: unknown[]) => updateMutation(...a),
}));
vi.mock("@/lib/budget-consumption", () => ({
  gateShiftFunding: (a: Record<string, unknown>) => gate(a),
  commitShiftFunding: vi.fn(async () => true),
}));
vi.mock("@/lib/shift-cost-estimate", () => ({ estimateAndStoreShiftCost: vi.fn(async () => undefined) }));
vi.mock("@/lib/schedule-actions", () => ({
  authorisationResetNote: vi.fn(async () => null),
  withdrawOffers: vi.fn(async () => null),
  workerClash: vi.fn(async () => null),
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() } }));
// The Radix select can't be driven in jsdom: a native <select> stands in, labelled by its trigger.
vi.mock("@/components/ui/select", async () => {
  const React = await import("react");
  type P = { children?: React.ReactNode; value?: string; [k: string]: unknown };
  const SelectTrigger = (_: P) => null;
  const SelectItem = (_: P) => null;
  const pass = ({ children }: P) => React.createElement(React.Fragment, null, children);
  const Select = ({ value, onValueChange, disabled, children }: P & { onValueChange?: (v: string) => void; disabled?: boolean }) => {
    let label = "";
    const options: string[] = [];
    const walk = (nodes: React.ReactNode) => React.Children.forEach(nodes, (c) => {
      if (!React.isValidElement(c)) return;
      const el = c as React.ReactElement<P>;
      if (el.type === SelectTrigger) label = String(el.props["aria-label"] ?? "");
      else if (el.type === SelectItem) options.push(String(el.props.value));
      else if (el.props.children) walk(el.props.children);
    });
    walk(children);
    return React.createElement("select", {
      "aria-label": label, value: value ?? "", disabled,
      onChange: (e: React.ChangeEvent<HTMLSelectElement>) => onValueChange?.(e.target.value),
    }, [React.createElement("option", { key: "", value: "" }, "-"),
        ...options.map((o) => React.createElement("option", { key: o, value: o }, o))]);
  };
  return { Select, SelectTrigger, SelectItem, SelectValue: () => null, SelectContent: pass };
});

import { ShiftFormDialog } from "@/components/schedule/ShiftFormDialog";
import type { ScheduleShift } from "@/lib/schedule";
import { plansForShift, planChoiceProblem, planLabel, programmeOf, type PlanOption } from "@/lib/shift-plan-choice";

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


const plan = (patch: Partial<PlanOption>): PlanOption => ({
  id: "p1", plan_type: "ndis", segment: "ndis", management_type: "ndia_managed",
  plan_start_date: "2026-07-01", plan_end_date: "2027-06-30", status: "active", ...patch,
});
const twoPlans = [plan({ id: "p1" }), plan({ id: "p2", management_type: "plan_managed", plan_start_date: "2026-10-01", plan_end_date: "2027-03-31" })];

describe("shift plan choice helpers", () => {
  it("offers only the programme's plans covering the date", () => {
    const sah = plan({ id: "s1", plan_type: "aged_care", segment: "aged_care" });
    const old = plan({ id: "o1", plan_start_date: "2025-07-01", plan_end_date: "2026-06-30" });
    expect(plansForShift([...twoPlans, sah, old], "ndis", "2026-12-20").map((p) => p.id)).toEqual(["p1", "p2"]);
    expect(plansForShift([...twoPlans, sah, old], "ndis", "2026-08-01").map((p) => p.id)).toEqual(["p1"]);
    // Q40: a cancelled plan, or one awaiting approval or rejected, is not offered; a stopped (expired) one only for a
    // date before today (it bills the dates before it stopped).
    const cancelled = { ...twoPlans[1], id: "pc", status: "cancelled" };
    const pending = { ...twoPlans[1], id: "pp", review_status: "pending_review" };
    const rejected = { ...twoPlans[1], id: "pr", review_status: "dismissed" };
    const expired = { ...twoPlans[1], id: "pe", status: "expired" };
    const all = [twoPlans[0], cancelled, pending, rejected, expired];
    expect(plansForShift(all, "ndis", "2026-12-20", "2026-12-25").map((p) => p.id)).toEqual(["p1", "pe"]);
    expect(plansForShift(all, "ndis", "2026-12-28", "2026-12-25").map((p) => p.id)).toEqual(["p1"]);
    expect(plansForShift([...twoPlans, sah], "aged_care", "2026-12-20").map((p) => p.id)).toEqual(["s1"]);
    // the plan's last day still counts; the day after does not
    expect(plansForShift(twoPlans, "ndis", "2027-03-31").map((p) => p.id)).toEqual(["p1", "p2"]);
    expect(plansForShift(twoPlans, "ndis", "2027-04-01").map((p) => p.id)).toEqual(["p1"]);
    expect(plansForShift(twoPlans, "ndis", "")).toEqual([]);
    expect(programmeOf("SAH")).toBe("aged_care");
    expect(programmeOf(" hcp ")).toBe("aged_care");
  });

  it("asks for a choice only between several plans", () => {
    expect(planChoiceProblem(twoPlans, null)).toMatch(/more than one plan covering this date/);
    expect(planChoiceProblem(twoPlans, "p2")).toBeNull();
    expect(planChoiceProblem(twoPlans, "gone")).toMatch(/doesn't cover its date any more/);
    expect(planChoiceProblem([twoPlans[0]], null)).toBeNull();
    expect(planChoiceProblem([twoPlans[0]], "p2")).toMatch(/doesn't cover its date any more/);
    expect(planChoiceProblem([], null)).toBeNull();
  });

  it("names a plan by kind, management and dates", () => {
    expect(planLabel(twoPlans[1])).toBe("NDIS, plan managed (1 Oct 2026 to 31 Mar 2027)");
    expect(planLabel(plan({ plan_type: "aged_care", segment: "aged_care", management_type: null }))).toMatch(/^Support at Home \(/);
  });
});

describe("shift form: which plan the shift bills", () => {
  beforeEach(() => {
    rpc.mockReset().mockResolvedValue({ data: null, error: null });
    updateMutation.mockReset().mockResolvedValue(undefined);
    insertMutation.mockReset().mockResolvedValue(undefined);
    gate.mockClear();
    stored = null; storedError = null; storedPending = false;
    planRows = [];
  });

  const newShift = () => wrap(<ShiftFormDialog open onOpenChange={() => {}} initial={{ client_id: "c1", employee_id: null, shift_date: "2026-12-20" }} />);
  const pickItem = async () => {
    const item = await screen.findByLabelText("NDIS Support Item (for billing)") as HTMLSelectElement;
    await waitFor(() => expect(item.querySelectorAll("option").length).toBeGreaterThan(1));
    fireEvent.change(item, { target: { value: "01_011_0107_1_1" } });
  };

  it("two plans: requires a choice, then stores it", async () => {
    planRows = twoPlans as unknown as Record<string, unknown>[];
    newShift();
    await pickItem();
    const choose = await screen.findByLabelText("Plan this shift bills") as HTMLSelectElement;
    const create = screen.getByRole("button", { name: "Create Shift" }) as HTMLButtonElement;
    expect(create.disabled).toBe(true);
    expect(screen.getByRole("alert").textContent).toMatch(/more than one plan covering this date/);
    fireEvent.change(choose, { target: { value: "p2" } });
    await waitFor(() => expect(create.disabled).toBe(false));
    fireEvent.click(create);
    await waitFor(() => expect(insertMutation).toHaveBeenCalled());
    expect(insertMutation.mock.calls[0][1]).toMatchObject({ client_id: "c1", care_plan_id: "p2" });
  });

  it("one plan: says which, and stores nothing", async () => {
    planRows = [twoPlans[0]] as unknown as Record<string, unknown>[];
    newShift();
    await pickItem();
    await screen.findByText(/Bills to: NDIS, NDIA managed/);
    expect(screen.queryByLabelText("Plan this shift bills")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Create Shift" }));
    await waitFor(() => expect(insertMutation).toHaveBeenCalled());
    expect(insertMutation.mock.calls[0][1]).not.toHaveProperty("care_plan_id");
  });

  it("no plan: warns that the shift won't bill, but lets it be rostered", async () => {
    newShift();
    await pickItem();
    await screen.findByText(/No NDIS plan covers this date/);
    const create = screen.getByRole("button", { name: "Create Shift" }) as HTMLButtonElement;
    await waitFor(() => expect(create.disabled).toBe(false));
  });

  // An unpriced shift (a template shift waiting for its billing item) holds no budget yet.
  const unpriced = (patch: Partial<ScheduleShift> = {}) => shift({ unit_price: null, ndis_support_item_number: null, ...patch });

  it("edit: moving a shift to the other plan sends only the change", async () => {
    planRows = twoPlans as unknown as Record<string, unknown>[];
    wrap(<ShiftFormDialog open onOpenChange={() => {}} shift={unpriced({ care_plan_id: "p1" })} />);
    const choose = await screen.findByLabelText("Plan this shift bills") as HTMLSelectElement;
    expect(choose.value).toBe("p1");
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(updateMutation).toHaveBeenCalledTimes(1));
    expect(updateMutation.mock.calls[0][2]).not.toHaveProperty("care_plan_id");
    fireEvent.change(choose, { target: { value: "p2" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(updateMutation).toHaveBeenCalledTimes(2));
    expect(updateMutation.mock.calls[1][2]).toMatchObject({ care_plan_id: "p2" });
  });

  it("edit: 'not chosen' clears the plan", async () => {
    planRows = twoPlans as unknown as Record<string, unknown>[];
    wrap(<ShiftFormDialog open onOpenChange={() => {}} shift={unpriced({ care_plan_id: "p1" })} />);
    const choose = await screen.findByLabelText("Plan this shift bills") as HTMLSelectElement;
    fireEvent.change(choose, { target: { value: "__auto" } });
    // Two plans cover the date, so a cleared choice can't be saved...
    expect((screen.getByRole("button", { name: "Save changes" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole("alert").textContent).toMatch(/more than one plan covering this date/);
  });

  it("edit: a stale plan doesn't stop an edit that leaves the plan and date alone", async () => {
    planRows = [twoPlans[1]] as unknown as Record<string, unknown>[];
    // Bound to p1, which the participant no longer has: only p2 covers the date now.
    wrap(<ShiftFormDialog open onOpenChange={() => {}} shift={unpriced({ care_plan_id: "p1" })} />);
    await screen.findByText(/doesn't cover its date any more/);
    fireEvent.change(screen.getByPlaceholderText("Notes (optional)"), { target: { value: "new worker" } });
    const save = screen.getByRole("button", { name: "Save changes" }) as HTMLButtonElement;
    await waitFor(() => expect(save.disabled).toBe(false));
    fireEvent.click(save);
    await waitFor(() => expect(updateMutation).toHaveBeenCalled());
    expect(updateMutation.mock.calls[0][2]).not.toHaveProperty("care_plan_id");
  });

  it("new shift: waits for the participant's plans before it can be created", async () => {
    planRows = twoPlans as unknown as Record<string, unknown>[];
    newShift();
    await pickItem();
    // Before the plans query has answered, the create button is blocked; then the choice is asked for.
    await screen.findByLabelText("Plan this shift bills");
    expect((screen.getByRole("button", { name: "Create Shift" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("offers a plan billing counts even when it isn't active, and says so", async () => {
    planRows = [twoPlans[0], { ...twoPlans[1], status: "superseded" }] as unknown as Record<string, unknown>[];
    newShift();
    await pickItem();
    const choose = await screen.findByLabelText("Plan this shift bills") as HTMLSelectElement;
    expect(Array.from(choose.options).map((o) => o.value)).toEqual(["", "__auto", "p1", "p2"]);
    expect(planLabel({ ...twoPlans[1], status: "superseded" })).toMatch(/plan managed, superseded \(/);
  });

  it("edit: a priced shift's plan can still be corrected", async () => {
    planRows = twoPlans as unknown as Record<string, unknown>[];
    wrap(<ShiftFormDialog open onOpenChange={() => {}} shift={shift({ care_plan_id: "p1" })} />);
    const choose = await screen.findByLabelText("Plan this shift bills") as HTMLSelectElement;
    fireEvent.change(choose, { target: { value: "p2" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(updateMutation).toHaveBeenCalled());
    expect(updateMutation.mock.calls[0][2]).toMatchObject({ care_plan_id: "p2" });
  });
});

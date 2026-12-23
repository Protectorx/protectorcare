// Sick-call cover (work board P06): the ranking proposes replacements within the sick worker's provider and writes
// nothing; the manager's approval and the worker's report go to their RPCs with what was chosen.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

type Res = { data: unknown; error: { message: string } | null };

const state = vi.hoisted(() => ({
  byTable: {} as Record<string, Res[]>,
  calls: [] as string[],
  rpcCalls: [] as Array<{ fn: string; args: Record<string, unknown> }>,
  rpcResult: { data: { offered: 5 }, error: null } as Res,
}));
const toastFns = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));

vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), toastFns) }));
vi.mock("@/contexts/WorkerSessionContext", () => ({ useWorkerSession: () => ({ session: { token: "tok-1" } }) }));
vi.mock("@/integrations/supabase/client", () => {
  const builder = (table: string) => {
    let single = false;
    const p: unknown = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") {
          return (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
            Promise.resolve(state.byTable[table]?.shift() ?? { data: single ? null : [], error: null }).then(resolve, reject);
        }
        return (..._args: unknown[]) => {
          state.calls.push(`${table}.${String(prop)}`);
          if (prop === "single" || prop === "maybeSingle") single = true;
          return p;
        };
      },
    });
    return p;
  };
  return {
    supabase: {
      from: (t: string) => builder(t),
      rpc: async (fn: string, args: Record<string, unknown>) => {
        state.rpcCalls.push({ fn, args });
        return state.rpcResult;
      },
    },
  };
});

const ok = (data: unknown): Res => ({ data, error: null });
const queue = (table: string, ...results: Res[]) => { (state.byTable[table] ??= []).push(...results); };

const SHIFT = { client_id: "c", shift_date: "2026-10-21", start_time: "09:00", end_time: "13:00", schads_level: 2 };

/** The sick worker is in provider prov-1. e5 is excluded by the client, e6 is busy, e4's availability misses the
 *  shift; x1 (another provider) and h1 (in-house) are not in the umbrella. */
function queueRanking() {
  queue("client_shifts", ok(SHIFT), ok([{ employee_id: "e6", start_time: "10:00", end_time: "11:00" }]));
  queue("clients", ok({ latitude: null, longitude: null }));
  const w = (id: string, level: number | null, provider: string | null) => ({ id, full_name: `Worker ${id}`, schads_level: level, provider_id: provider });
  queue("employees",
    ok({ provider_id: "prov-1" }),
    ok([w("sick", 2, "prov-1"), w("e1", 3, "prov-1"), w("e2", 2, "prov-1"), w("e3", 1, "prov-1"), w("e4", 2, "prov-1"),
        w("e5", 2, "prov-1"), w("e6", 2, "prov-1"), w("e7", 2, "prov-1"), w("e8", 2, "prov-1"), w("x1", 3, "prov-2"), w("h1", 3, null)]));
  queue("worker_exclusions", ok([{ employee_id: "e5" }]));
  queue("worker_availability", ok([{ employee_id: "e4", start_time: "14:00", end_time: "18:00" }]));
}

beforeEach(() => {
  state.byTable = {};
  state.calls = [];
  state.rpcCalls = [];
  state.rpcResult = { data: { offered: 5 }, error: null };
  toastFns.success.mockClear();
  toastFns.error.mockClear();
});

describe("triggerSickLeaveReplacement", () => {
  it("ranks within the sick worker's provider, proposes the top five available and writes nothing", async () => {
    const { triggerSickLeaveReplacement } = await import("@/lib/worker-allocation-engine");
    queueRanking();
    const r = await triggerSickLeaveReplacement("t", "shift-1", "sick");
    expect(r.candidates.map((c) => c.employeeId)).toEqual(["e1", "e2", "e7", "e8", "e3", "e4"]);
    expect(r.proposedIds).toEqual(["e1", "e2", "e7", "e8", "e3"]);
    expect(r.candidates.find((c) => c.employeeId === "e4")?.isAvailable).toBe(false);
    expect(state.calls.some((c) => /\.(insert|update|upsert|delete)$/.test(c))).toBe(false);
    expect(state.rpcCalls).toEqual([]);
  });

  it("keeps an in-house worker's shift in the in-house pool", async () => {
    const { triggerSickLeaveReplacement } = await import("@/lib/worker-allocation-engine");
    queue("client_shifts", ok(SHIFT), ok([]));
    queue("clients", ok({ latitude: null, longitude: null }));
    queue("employees", ok({ provider_id: null }), ok([
      { id: "sick", full_name: "Sick", schads_level: 2, provider_id: null },
      { id: "h1", full_name: "House One", schads_level: 2, provider_id: null },
      { id: "x1", full_name: "Sub One", schads_level: 2, provider_id: "prov-2" },
    ]));
    const r = await triggerSickLeaveReplacement("t", "shift-1", "sick");
    expect(r.proposedIds).toEqual(["h1"]);
  });

  it("does not guess a provider when the sick worker is no longer on file", async () => {
    const { triggerSickLeaveReplacement } = await import("@/lib/worker-allocation-engine");
    await expect(triggerSickLeaveReplacement("t", "shift-1", null)).rejects.toThrow(/no longer on file/);
    expect(state.calls).toEqual([]);
  });

  it("proposes nothing for a shift that is not there", async () => {
    const { triggerSickLeaveReplacement } = await import("@/lib/worker-allocation-engine");
    queue("client_shifts", ok(null));
    expect(await triggerSickLeaveReplacement("t", "gone", "sick")).toEqual({ candidates: [], proposedIds: [] });
  });
});

describe("sick-call RPCs", () => {
  it("approves cover with the chosen workers", async () => {
    const { approveSickCallCover } = await import("@/lib/worker-allocation-engine");
    await expect(approveSickCallCover("sc-1", ["e1", "e2"], "  Urgent  ")).resolves.toEqual({ offered: 5 });
    expect(state.rpcCalls).toEqual([{ fn: "approve_sick_call_cover",
      args: { p_sick_call_id: "sc-1", p_employee_ids: ["e1", "e2"], p_note: "Urgent", p_expires_at: null } }]);
  });

  it("does not ask the server to offer to nobody", async () => {
    const { approveSickCallCover } = await import("@/lib/worker-allocation-engine");
    await expect(approveSickCallCover("sc-1", [])).rejects.toThrow(/at least one worker/);
    expect(state.rpcCalls).toEqual([]);
  });

  it("passes the server's refusal on", async () => {
    const { approveSickCallCover } = await import("@/lib/worker-allocation-engine");
    state.rpcResult = { data: null, error: { message: "the worker who called in cannot be offered the shift" } };
    await expect(approveSickCallCover("sc-1", ["sick"])).rejects.toThrow(/cannot be offered/);
  });

  it("records an office sick call with a trimmed note, or none", async () => {
    const { reportShiftAbsence } = await import("@/lib/worker-allocation-engine");
    state.rpcResult = { data: { sick_call_id: "sc-9" }, error: null };
    await reportShiftAbsence("shift-1", "sick", "  rang at 6  ");
    await reportShiftAbsence("shift-2", "declined", "   ");
    expect(state.rpcCalls).toEqual([
      { fn: "report_shift_absence", args: { p_shift_id: "shift-1", p_kind: "sick", p_reason: "rang at 6" } },
      { fn: "report_shift_absence", args: { p_shift_id: "shift-2", p_kind: "declined", p_reason: null } },
    ]);
  });
});

const wrap = (ui: React.ReactNode) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>
);

describe("SickCallCoverDialog", () => {
  it("ticks the proposed five (not ones already offered) and approves exactly what is ticked", async () => {
    const { SickCallCoverDialog } = await import("@/components/schedule/SickCallDialogs");
    queueRanking();
    const onClose = vi.fn();
    render(wrap(
      <SickCallCoverDialog tenantId="t" onClose={onClose} sickCall={{
        id: "sc-1", shift_id: "shift-1", employee_id: "sick", kind: "sick", reason: "Flu", status: "offered",
        reported_via: "worker_app", reported_at: "2026-10-20T20:00:00Z", offered_employee_ids: ["e7"],
        employees: { full_name: "Sam Sick" },
      }} />,
    ));
    await waitFor(() => expect(screen.getByLabelText("Worker e1")).toBeTruthy());
    const checked = (id: string) => screen.getByLabelText(`Worker ${id}`).getAttribute("data-state") === "checked";
    expect(["e1", "e2", "e8", "e3"].every(checked)).toBe(true);
    expect(checked("e7")).toBe(false);
    expect(checked("e4")).toBe(false);
    expect(screen.queryByLabelText("Worker x1")).toBeNull();
    expect(screen.queryByLabelText("Worker sick")).toBeNull();

    fireEvent.click(screen.getByLabelText("Worker e3"));
    fireEvent.click(screen.getByRole("button", { name: /Approve and offer to 3/ }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(state.rpcCalls).toEqual([{ fn: "approve_sick_call_cover",
      args: { p_sick_call_id: "sc-1", p_employee_ids: ["e1", "e2", "e8"], p_note: null, p_expires_at: null } }]);
  });
});

describe("CannotAttendForm (worker app)", () => {
  it("sends the worker's reason with their session, and says what a refusal means", async () => {
    const { CannotAttendForm } = await import("@/components/mobile/CannotAttendForm");
    state.rpcResult = { data: null, error: { message: "already_checked_in" } };
    const onDone = vi.fn();
    render(wrap(<CannotAttendForm shiftId="shift-1" label="Wed 21 Oct · 9:00-1:00" onDone={onDone} />));
    const send = screen.getByRole("button", { name: "Tell the office" });
    expect((send as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByLabelText("I'm sick"));
    fireEvent.change(screen.getByLabelText("Note for the office (optional)"), { target: { value: " gastro " } });
    fireEvent.click(send);
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/already checked in/));
    expect(onDone).not.toHaveBeenCalled();
    expect(state.rpcCalls).toEqual([{ fn: "worker_mobile_report_absence",
      args: { _session_token: "tok-1", _shift_id: "shift-1", _kind: "sick", _reason: "gastro" } }]);

    state.rpcResult = { data: { sick_call_id: "sc-2" }, error: null };
    fireEvent.click(send);
    await waitFor(() => expect(onDone).toHaveBeenCalled());
  });
});

// SEC11: coordinator time is counted by the server (coordinator_session_start / _ping / _end) and a draft is billed
// by one server call (approve_coordination_billing, with the total the approver was shown). The browser never
// writes coordinator_sessions or coordinator_billing_entries, nor prices anything. The server rules are pinned in
// supabase/tests/coordination_billing_regression.sql.
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";

const { rpc, fromCalls } = vi.hoisted(() => ({ rpc: vi.fn(), fromCalls: [] as string[] }));

vi.mock("@/integrations/supabase/db", () => ({
  dbUntyped: {
    rpc: (...a: unknown[]) => rpc(...a),
    from: (t: string) => { fromCalls.push(t); throw new Error(`unexpected table access: ${t}`); },
  },
}));
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ user: { id: "u1" }, tenant: { id: "t1" } }),
}));

import { useCoordinatorSession, activityTypeOf } from "@/hooks/use-coordinator-session";
import { approveCoordinationBilling, coordinationBillingError, listCoordinationDrafts, voidCoordinationDraft } from "@/lib/coordination-billing";

const calls = (fn: string) => rpc.mock.calls.filter(([f]) => f === fn);
const ids = (fn: string) => calls(fn).map(([, a]) => (a as { _session_id?: string })._session_id);
let nextSession = 0;

beforeEach(() => {
  vi.useFakeTimers();
  rpc.mockReset();
  fromCalls.length = 0;
  nextSession = 0;
  rpc.mockImplementation(async (fn: string) => {
    if (fn === "coordinator_session_start") { nextSession += 1; return { data: `s${nextSession}`, error: null }; }
    return { data: { ok: true }, error: null };
  });
});
afterEach(() => { vi.useRealTimers(); });

const flush = async () => { await act(async () => { for (let i = 0; i < 5; i += 1) await Promise.resolve(); }); };
const advance = async (ms: number) => { await act(async () => { vi.advanceTimersByTime(ms); }); await flush(); };

describe("useCoordinatorSession: the server counts the time", () => {
  it("opens a server session for the participant, with the tab as the activity, and writes no table", async () => {
    renderHook(() => useCoordinatorSession("c1", "care_plans"));
    await flush();
    expect(rpc).toHaveBeenCalledWith("coordinator_session_start", { _client_id: "c1", _activity_type: "care_plans" });
    expect(fromCalls).toEqual([]);
  });

  it("pings every 30 seconds while the person is active, and stops pinging after 2 idle minutes", async () => {
    const { result } = renderHook(() => useCoordinatorSession("c1", "clients"));
    await flush();
    act(() => { result.current.reportActivity(); });
    await advance(30000);
    expect(ids("coordinator_session_ping")).toEqual(["s1"]);
    await advance(150000);
    const pingsWhenIdle = calls("coordinator_session_ping").length;
    await advance(120000);
    expect(calls("coordinator_session_ping").length).toBe(pingsWhenIdle);
    act(() => { result.current.reportActivity(); });
    await advance(30000);
    expect(calls("coordinator_session_ping").length).toBe(pingsWhenIdle + 1);
  });

  it("ends the server session when the page leaves the participant, and opens one for the next", async () => {
    const { rerender, unmount } = renderHook(({ id }) => useCoordinatorSession(id, "clients"), { initialProps: { id: "c1" } });
    await flush();
    rerender({ id: "c2" });
    await flush();
    expect(ids("coordinator_session_end")).toEqual(["s1"]);
    expect(rpc).toHaveBeenCalledWith("coordinator_session_start", { _client_id: "c2", _activity_type: "clients" });
    unmount();
    await flush();
    expect(ids("coordinator_session_end")).toEqual(["s1", "s2"]);
    expect(fromCalls).toEqual([]);
  });

  it("closes a session that finishes opening after the page has moved on, and never pings it", async () => {
    let release: (v: { data: string; error: null }) => void = () => undefined;
    rpc.mockImplementation((fn: string) => {
      if (fn === "coordinator_session_start" && nextSession === 0) {
        nextSession += 1;
        return new Promise((res) => { release = res; });
      }
      if (fn === "coordinator_session_start") { nextSession += 1; return Promise.resolve({ data: `s${nextSession}`, error: null }); }
      return Promise.resolve({ data: { ok: true }, error: null });
    });
    const { rerender, result } = renderHook(({ id }) => useCoordinatorSession(id, "clients"), { initialProps: { id: "c1" } });
    rerender({ id: "c2" });
    await flush();
    await act(async () => { release({ data: "late", error: null }); });
    await flush();
    act(() => { result.current.reportActivity(); });
    await advance(30000);
    expect(ids("coordinator_session_end")).toContain("late");
    expect(ids("coordinator_session_ping")).not.toContain("late");
    expect(ids("coordinator_session_ping")).toContain("s2");
  });

  it("brackets a phone call with its own server session, pinged throughout, then resumes profile time", async () => {
    const { result } = renderHook(() => useCoordinatorSession("c1", "clients"));
    await flush();
    await act(async () => { await result.current.startCall(); });
    expect(rpc).toHaveBeenCalledWith("coordinator_session_start", { _client_id: "c1", _activity_type: "phone_call" });
    expect(result.current.isCallActive).toBe(true);
    // No interaction during the call: the call is still pinged; the profile session is not.
    await advance(90000);
    expect(ids("coordinator_session_ping")).toEqual(["s2", "s2", "s2"]);
    expect(result.current.callSeconds).toBe(90);
    await act(async () => { await result.current.stopCall(); });
    await flush();
    expect(ids("coordinator_session_end")).toEqual(["s2"]);
    expect(result.current.isCallActive).toBe(false);
    expect(calls("coordinator_session_start").map(([, a]) => (a as { _activity_type: string })._activity_type)).toEqual(["clients", "phone_call", "clients"]);
  });

  it("opens one call however often it is clicked, and ends it when the page leaves the participant", async () => {
    const { result, unmount } = renderHook(() => useCoordinatorSession("c1", "clients"));
    await flush();
    await act(async () => { void result.current.startCall(); void result.current.startCall(); });
    await flush();
    expect(calls("coordinator_session_start").filter(([, a]) => (a as { _activity_type: string })._activity_type === "phone_call")).toHaveLength(1);
    unmount();
    await flush();
    expect(ids("coordinator_session_end")).toContain("s2");
  });

  it("closes a call that finishes opening after the page has left the participant, and never pings it", async () => {
    let release: (v: { data: string; error: null }) => void = () => undefined;
    const { result, unmount } = renderHook(() => useCoordinatorSession("c1", "clients"));
    await flush();
    rpc.mockImplementation((fn: string) => fn === "coordinator_session_start"
      ? new Promise((res) => { release = res; })
      : Promise.resolve({ data: { ok: true }, error: null }));
    let pending: Promise<void> = Promise.resolve();
    act(() => { pending = result.current.startCall(); });
    unmount();
    await act(async () => { release({ data: "late-call", error: null }); await pending; });
    await advance(120000);
    expect(ids("coordinator_session_end")).toContain("late-call");
    expect(ids("coordinator_session_ping")).not.toContain("late-call");
  });

  it("stops pinging a session the server has closed (another tab started one)", async () => {
    const { result } = renderHook(() => useCoordinatorSession("c1", "clients"));
    await flush();
    rpc.mockImplementation(async (fn: string) => fn === "coordinator_session_ping"
      ? { data: null, error: { message: "session_ended" } } : { data: { ok: true }, error: null });
    act(() => { result.current.reportActivity(); });
    await advance(30000);
    act(() => { result.current.reportActivity(); });
    await advance(60000);
    expect(calls("coordinator_session_ping")).toHaveLength(1);
  });

  it("does not ping or end a session the server refused to open", async () => {
    rpc.mockImplementation(async (fn: string) => fn === "coordinator_session_start"
      ? { data: null, error: { message: "not_authorised" } } : { data: null, error: null });
    const { result, unmount } = renderHook(() => useCoordinatorSession("c1", "clients"));
    await flush();
    act(() => { result.current.reportActivity(); });
    await advance(60000);
    unmount();
    await flush();
    expect(calls("coordinator_session_ping")).toHaveLength(0);
    expect(calls("coordinator_session_end")).toHaveLength(0);
  });

  it("turns a tab name into an activity the server takes", () => {
    expect(activityTypeOf("care_plans")).toBe("care_plans");
    expect(activityTypeOf("eMAR")).toBe("emar");
    expect(activityTypeOf("Client Notes!")).toBe("client_notes");
    expect(activityTypeOf("")).toBe("profile_view");
  });
});

describe("approveCoordinationBilling: one server call", () => {
  it("sends the entry and the total the approver was shown, and reports the server's bill", async () => {
    vi.useRealTimers();
    rpc.mockResolvedValue({ data: { invoice_id: "i1", invoice_number: "INV-COORD-1", claim_id: "c9", claim_route: "ndia_claim",
      hours: 0.12, unit_price: 100.14, total: 12.02, budget_debited: true, service_date: "2026-12-25" }, error: null });
    const res = await approveCoordinationBilling("e1", 12.02);
    expect(rpc).toHaveBeenCalledWith("approve_coordination_billing", { _entry_id: "e1", _expected_total: 12.02 });
    expect(res.ok).toBe(true);
    expect(res.result?.total).toBe(12.02);
    expect(fromCalls).toEqual([]);
  });

  it("puts each refusal in words, and does not claim a bill the server did not confirm", async () => {
    vi.useRealTimers();
    rpc.mockResolvedValue({ data: null, error: { message: "activity_not_recorded" } });
    expect((await approveCoordinationBilling("e1", 1)).error).toBe("This entry is not tied to recorded coordination time, so it cannot be billed.");
    rpc.mockResolvedValue({ data: null, error: { message: "total_changed" } });
    expect((await approveCoordinationBilling("e1", 1)).error).toBe("The amount changed since this list loaded. Reload and check it before billing.");
    rpc.mockResolvedValue({ data: null, error: { message: "total_changed", details: "The server bills 33.05 (0.33 h at 100.14), not the 33.38 shown. Reload and check." } });
    expect((await approveCoordinationBilling("e1", 33.38)).error).toBe("The server bills 33.05 (0.33 h at 100.14), not the 33.38 shown. Reload and check.");
    rpc.mockResolvedValue({ data: null, error: null });
    const res = await approveCoordinationBilling("e1", 1);
    expect(res.ok).toBe(false);
    expect(res.error).toBe("The bill was not confirmed. Reload and check.");
    expect(coordinationBillingError("recorded_before_server_timing")).toMatch(/counted by the browser/);
    expect(coordinationBillingError("a claim gate said no")).toBe("a claim gate said no");
  });
});

describe("the drafts list and void: server calls", () => {
  it("lists the drafts from coordination_billing_drafts, not the table", async () => {
    vi.useRealTimers();
    rpc.mockResolvedValue({ data: [{ id: "e1", billable: false, reason: "recorded_before_server_timing" }], error: null });
    const rows = await listCoordinationDrafts();
    expect(rpc).toHaveBeenCalledWith("coordination_billing_drafts", {});
    expect(rows[0].reason).toBe("recorded_before_server_timing");
    rpc.mockResolvedValue({ data: null, error: { message: "not_authorised" } });
    await expect(listCoordinationDrafts()).rejects.toThrow("Only a manager or admin can bill coordination time.");
    expect(fromCalls).toEqual([]);
  });

  it("voids a draft with its reason, and says why when refused", async () => {
    vi.useRealTimers();
    rpc.mockResolvedValue({ data: { status: "void" }, error: null });
    expect(await voidCoordinationDraft("e1", "Recorded twice")).toEqual({ ok: true, error: "" });
    expect(rpc).toHaveBeenCalledWith("void_coordination_draft", { _entry_id: "e1", _reason: "Recorded twice" });
    rpc.mockResolvedValue({ data: null, error: { message: "reason_required" } });
    expect((await voidCoordinationDraft("e1", "x")).error).toBe("Give a reason (at least 5 characters).");
    expect(coordinationBillingError("already_invoiced")).toMatch(/already has a coordination invoice/);
  });
});

// Q08: useSubmitTimesheetWeek calls the server function with the session token and the week, and a lost
// connection reads plainly (it is never queued: the server counts the week when it is sent).
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";

const h = vi.hoisted(() => ({ calls: [] as Array<[string, Record<string, unknown>]>, result: { data: null, error: null } as { data: unknown; error: { message: string } | null }, errors: [] as string[] }));
vi.mock("@/hooks/use-worker-mobile", () => ({ rpc: async (fn: string, args: Record<string, unknown>) => { h.calls.push([fn, args]); return h.result; } }));
vi.mock("@/contexts/WorkerSessionContext", () => ({ useWorkerSession: () => ({ session: { token: "tok-1" } }) }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { error: (m: string) => h.errors.push(m) }) }));

const wrap = () => {
  const qc = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  const spy = vi.spyOn(qc, "invalidateQueries");
  const Wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  return { Wrapper, spy };
};

beforeEach(() => { h.calls = []; h.errors = []; h.result = { data: { id: "ts1", status: "submitted", total_hours: 7.5, line_count: 2 }, error: null }; });

describe("useSubmitTimesheetWeek", () => {
  it("sends the session token and the week to worker_mobile_submit_timesheet, then refreshes the week", async () => {
    const { useSubmitTimesheetWeek } = await import("@/hooks/use-worker-work");
    const { Wrapper, spy } = wrap();
    const { result } = renderHook(() => useSubmitTimesheetWeek(), { wrapper: Wrapper });
    result.current.mutate("2026-06-29");
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(h.calls).toEqual([["worker_mobile_submit_timesheet", { _session_token: "tok-1", _week_start: "2026-06-29" }]]);
    expect(spy).toHaveBeenCalled();
  });

  it("says so plainly when the phone is offline", async () => {
    h.result = { data: null, error: { message: "TypeError: Failed to fetch" } };
    const { useSubmitTimesheetWeek } = await import("@/hooks/use-worker-work");
    const { Wrapper } = wrap();
    const { result } = renderHook(() => useSubmitTimesheetWeek(), { wrapper: Wrapper });
    result.current.mutate("2026-06-29");
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(h.errors).toEqual(["You're offline. Connect to the internet to submit this week."]);
  });

  it("shows the server's refusal in plain words", async () => {
    h.result = { data: null, error: { message: "manual_entries_pending" } };
    const { useSubmitTimesheetWeek } = await import("@/hooks/use-worker-work");
    const { Wrapper } = wrap();
    const { result } = renderHook(() => useSubmitTimesheetWeek(), { wrapper: Wrapper });
    result.current.mutate("2026-06-29");
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(h.errors[0]).toMatch(/waiting for your manager/);
  });
});

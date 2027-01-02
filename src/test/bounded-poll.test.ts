import { describe, it, expect, vi } from "vitest";
import { createBoundedPoller } from "@/lib/bounded-poll";

function harness(hidden = false, online = true) {
  vi.useFakeTimers();
  const listeners = new Map<string, () => void>();
  const events = {
    addEventListener: (name: string, cb: () => void) => listeners.set(name, cb),
    removeEventListener: (name: string) => listeners.delete(name),
  };
  const doc = {
    hidden,
    addEventListener: (name: string, cb: () => void) => listeners.set(name, cb),
    removeEventListener: (name: string) => listeners.delete(name),
  };
  return {
    listeners,
    options: {
      eventTarget: events as any,
      documentTarget: doc as any,
      isOnline: () => online,
      pauseWhenHidden: true,
      pauseWhenOffline: true,
    },
    setHidden(value: boolean) { doc.hidden = value; listeners.get("visibilitychange")?.(); },
    setOnline(value: boolean) { online = value; listeners.get(value ? "online" : "offline")?.(); },
  };
}

describe("bounded polling", () => {
  it("never overlaps a slow request", async () => {
    const h = harness();
    let resolve!: () => void;
    let calls = 0;
    const poller = createBoundedPoller(() => {
      calls += 1;
      return new Promise<void>((r) => { resolve = r; });
    }, { ...h.options, intervalMs: 1_000 });
    await vi.advanceTimersByTimeAsync(0);
    poller.refresh();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(calls).toBe(1);
    resolve();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(calls).toBe(2);
    poller.stop();
  });

  it("backs off failures and resets after success", async () => {
    const h = harness();
    let calls = 0;
    const poller = createBoundedPoller(() => {
      calls += 1;
      if (calls <= 2) return Promise.reject(new Error("synthetic"));
    }, { ...h.options, intervalMs: 100, maxBackoffMs: 400 });
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync(199);
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toBe(2);
    await vi.advanceTimersByTimeAsync(200);
    expect(calls).toBe(3);
    await vi.advanceTimersByTimeAsync(100);
    expect(calls).toBe(4);
    poller.stop();
  });

  it("pauses hidden/offline and resumes with one refresh", async () => {
    const h = harness();
    let calls = 0;
    const poller = createBoundedPoller(() => { calls += 1; }, { ...h.options, intervalMs: 30_000 });
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toBe(1);
    h.setHidden(true);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(calls).toBe(1);
    h.setHidden(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toBe(2);
    h.setOnline(false);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(calls).toBe(2);
    h.setOnline(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toBe(3);
    poller.stop();
    expect(h.listeners.size).toBe(0);
  });

  it("does not deliver a stopped poller's late result as a new cycle", async () => {
    const h = harness();
    let resolve!: () => void;
    let calls = 0;
    const poller = createBoundedPoller(() => {
      calls += 1;
      return new Promise<void>((r) => { resolve = r; });
    }, { ...h.options, intervalMs: 100 });
    await vi.advanceTimersByTimeAsync(0);
    poller.stop();
    resolve();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(calls).toBe(1);
  });
});

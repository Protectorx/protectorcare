// Q26: a worker removed from a client can be assigned again (the ended row is re-activated), and a removal that
// changes nothing is reported instead of "Worker removed".
import { describe, expect, it, vi } from "vitest";
import { assignWorker, checkRemoved } from "@/lib/client-assignments";

const steps = (existing: { id: string; is_active: boolean } | null, opts: { reactivated?: number; insertError?: unknown; after?: { id: string; is_active: boolean } | null } = {}) => {
  let calls = 0;
  return {
    findExisting: vi.fn(async () => (calls++ === 0 ? existing : opts.after ?? existing)),
    reactivate: vi.fn(async () => opts.reactivated ?? 1),
    insert: vi.fn(async () => { if (opts.insertError) throw opts.insertError; }),
  };
};

describe("assignWorker", () => {
  it("inserts when the worker was never assigned", async () => {
    const s = steps(null);
    await expect(assignWorker(s)).resolves.toBe("assigned");
    expect(s.insert).toHaveBeenCalledOnce();
    expect(s.reactivate).not.toHaveBeenCalled();
  });
  it("re-activates an ended assignment instead of inserting a duplicate", async () => {
    const s = steps({ id: "a1", is_active: false });
    await expect(assignWorker(s)).resolves.toBe("reassigned");
    expect(s.reactivate).toHaveBeenCalledWith("a1");
    expect(s.insert).not.toHaveBeenCalled();
  });
  it("does nothing for a worker already assigned", async () => {
    const s = steps({ id: "a1", is_active: true });
    await expect(assignWorker(s)).resolves.toBe("already_assigned");
    expect(s.insert).not.toHaveBeenCalled();
    expect(s.reactivate).not.toHaveBeenCalled();
  });
  it("says so when the re-activation changes nothing", async () => {
    const s = steps({ id: "a1", is_active: false }, { reactivated: 0 });
    await expect(assignWorker(s)).rejects.toThrow(/could not be assigned again/);
  });
  it("falls back to re-activating when an insert races with an ended row", async () => {
    const s = steps(null, { insertError: { code: "23505", message: "duplicate key value violates unique constraint" }, after: { id: "a2", is_active: false } });
    await expect(assignWorker(s)).resolves.toBe("reassigned");
    expect(s.reactivate).toHaveBeenCalledWith("a2");
  });
  it("a racing insert that finds the worker already active reports it", async () => {
    const s = steps(null, { insertError: { code: "23505" }, after: { id: "a3", is_active: true } });
    await expect(assignWorker(s)).resolves.toBe("already_assigned");
  });
  it("a racing insert that then finds no row rethrows the original error", async () => {
    const err = { code: "23505", message: "duplicate key value violates unique constraint" };
    const s = steps(null, { insertError: err, after: null });
    await expect(assignWorker(s)).rejects.toBe(err);
  });
  it("a duplicate is recognised by its message alone", async () => {
    const s = steps(null, { insertError: { message: "duplicate key value violates unique constraint \"x\"" }, after: { id: "a4", is_active: false } });
    await expect(assignWorker(s)).resolves.toBe("reassigned");
  });
  it("passes any other error through", async () => {
    const s = steps(null, { insertError: new Error("network down") });
    await expect(assignWorker(s)).rejects.toThrow("network down");
  });
});

describe("checkRemoved", () => {
  it("accepts one row and refuses none", () => {
    expect(() => checkRemoved(1)).not.toThrow();
    expect(() => checkRemoved(0)).toThrow(/was not removed/);
    expect(() => checkRemoved(2)).toThrow(/was not removed/);
  });
});

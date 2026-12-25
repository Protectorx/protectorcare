import { describe, it, expect, vi, beforeEach } from "vitest";

// The browser's super batch: only a run's records not yet in a batch are batched and linked (a record is linked to one
// batch, once: tg_super_records_batch_link, SEC7 part d), and a failed link is reported, not ignored.
const st = vi.hoisted(() => ({
  calls: [] as Array<{ op: string; args: unknown[] }>,
  rows: [] as Array<Record<string, unknown>>,
  linkError: null as null | { message: string },
}));

vi.mock("@/integrations/supabase/client", () => {
  const select = () => {
    const q: Record<string, unknown> = {};
    for (const op of ["eq", "is"]) q[op] = (...args: unknown[]) => { st.calls.push({ op: "select." + op, args }); return q; };
    (q as { then: unknown }).then = (res: (v: unknown) => void) => res({ data: st.rows, error: null });
    return q;
  };
  const update = (patch: unknown) => {
    st.calls.push({ op: "update", args: [patch] });
    const q: Record<string, unknown> = {};
    for (const op of ["in", "is"]) q[op] = (...args: unknown[]) => { st.calls.push({ op: "update." + op, args }); return q; };
    (q as { then: unknown }).then = (res: (v: unknown) => void) => res({ data: null, error: st.linkError });
    return q;
  };
  return {
    supabase: {
      from: () => ({ select, update }),
      functions: { invoke: vi.fn(async () => ({ data: { batchId: "b2", status: "manual_pending" }, error: null })) },
    },
  };
});
vi.mock("@/lib/audit-log", () => ({ logAuditAction: vi.fn() }));

beforeEach(() => {
  st.calls = [];
  st.linkError = null;
  st.rows = [{ id: "s2", employee_id: "e1", super_amount: 50, employees: { full_name: "W" } }];
});

describe("createAndSubmitSuperBatch", () => {
  it("batches and links only the run's records not yet in a batch", async () => {
    const { createAndSubmitSuperBatch } = await import("@/lib/super-provider-adapter");
    await expect(createAndSubmitSuperBatch("t", "u", "run", "manual")).resolves.toEqual({ batchId: "b2", status: "manual_pending" });
    expect(st.calls).toContainEqual({ op: "select.is", args: ["batch_id", null] });
    expect(st.calls).toContainEqual({ op: "update.in", args: ["id", ["s2"]] });
    expect(st.calls).toContainEqual({ op: "update.is", args: ["batch_id", null] });
  });

  it("says so when every record is already in a batch", async () => {
    const { createAndSubmitSuperBatch } = await import("@/lib/super-provider-adapter");
    st.rows = [];
    await expect(createAndSubmitSuperBatch("t", "u", "run", "manual")).rejects.toThrow(/waiting for a batch/);
  });

  it("reports a link the server refused", async () => {
    const { createAndSubmitSuperBatch } = await import("@/lib/super-provider-adapter");
    st.linkError = { message: "super_batch_link_invalid: a super record is linked once" };
    await expect(createAndSubmitSuperBatch("t", "u", "run", "manual")).rejects.toThrow(/could not be linked/);
  });
});

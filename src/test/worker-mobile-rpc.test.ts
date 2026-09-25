import { describe, it, expect, vi } from "vitest";

// supabase.rpc reads `this.rest`; the worker app's helper must call it bound to the client.
vi.mock("@/integrations/supabase/client", () => {
  class FakeClient {
    rest = { rpc: vi.fn(async (fn: string, _args?: Record<string, unknown>) => ({ data: [{ fn, n: Object.keys(_args ?? {}).length }], error: null })) };
    rpc(fn: string, args: Record<string, unknown>) { return this.rest.rpc(fn, args); }
  }
  return { supabase: new FakeClient() };
});

describe("worker mobile rpc helper", () => {
  it("keeps the client bound", async () => {
    const { rpc } = await import("@/hooks/use-worker-mobile");
    const res = await rpc<{ fn: string }[]>("worker_mobile_get_upcoming", { _session_token: "t" });
    expect(res.data?.[0].fn).toBe("worker_mobile_get_upcoming");
  });
});

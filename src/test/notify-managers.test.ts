// Review follow-up to E2E #9: once dbRpc became a real Promise, the family-portal grant's
// `void dbRpc("notify_tenant_managers")` started sending, but a refused notice resolved as { error }
// and was dropped. notifyTenantManagers reports the refusal so the screen can say nobody was told.
import { describe, expect, it, vi, beforeEach } from "vitest";

type Result = { data: unknown; error: { message: string } | null };
const sent: Array<{ fn: string; args: unknown }> = [];
let respond: () => Result | Promise<Result>;

// PostgREST-builder look-alike: a lazy thenable that only "sends" inside then().
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: (fn: string, args: unknown): PromiseLike<Result> => ({
      then(onFulfilled, onRejected) {
        sent.push({ fn, args });
        return Promise.resolve().then(respond).then(onFulfilled, onRejected);
      },
    }),
  },
}));

import { notifyTenantManagers } from "@/lib/notify-managers";

beforeEach(() => {
  sent.length = 0;
  respond = () => ({ data: 2, error: null });
});

describe("notifyTenantManagers", () => {
  it("sends the notice and resolves null when it is recorded", async () => {
    await expect(notifyTenantManagers({ title: "Family portal access granted", message: "m", type: "info", link: "/client-management" })).resolves.toBeNull();
    expect(sent).toEqual([{ fn: "notify_tenant_managers", args: { _title: "Family portal access granted", _message: "m", _type: "info", _link: "/client-management" } }]);
  });

  it("returns the reason when the RPC refuses the notice (resolved { error }, not a rejection)", async () => {
    respond = () => ({ data: null, error: { message: "no tenant" } });
    await expect(notifyTenantManagers({ title: "t", message: "m" })).resolves.toBe("no tenant");
  });

  it("returns the reason when the request itself fails, and never throws", async () => {
    respond = () => Promise.reject(new Error("Failed to fetch"));
    await expect(notifyTenantManagers({ title: "t", message: "m" })).resolves.toBe("Failed to fetch");
  });

  it("defaults to a warning that links to the manager dashboard", async () => {
    await notifyTenantManagers({ title: "t", message: "m" });
    expect(sent[0].args).toMatchObject({ _type: "warning", _link: "/manager-dashboard" });
  });
});

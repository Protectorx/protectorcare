// Task #12 H2: before the app's first auth event (owner tracking not started, or its INITIAL_SESSION not yet
// delivered), the offline layer takes the signed-in user from the stored session. A screen naming anyone else
// then reads and writes nothing of the device's offline data, whoever's it is.
import { describe, it, expect, vi } from "vitest";

vi.mock("dexie", async () => {
  const m = await import("./helpers/fake-dexie");
  return { default: m.default, Dexie: m.default };
});
vi.mock("@/integrations/supabase/client", async () => ({
  supabase: (await import("./helpers/fake-supabase-session")).fakeSupabase,
}));

import { swapSessionSilently } from "./helpers/fake-supabase-session";
import { offlineDb, CACHE_OWNER_ID } from "@/lib/offline/db";
import { lastReportedUserId } from "@/lib/offline/owner";
import { ownQueuedWrites, readOwnCache, writeOwnCache } from "@/lib/offline/own-data";

const A = "user-a-0000";
const B = "user-b-0000";

describe("before the first auth event", () => {
  it("answers only for the stored session's user", async () => {
    expect(lastReportedUserId()).toBeUndefined();
    swapSessionSilently(A); // A's session is stored; no event has been delivered
    await offlineDb.syncQueue.add({ temp_id: "b-1", table: "client_notes", action: "insert", payload: { id: "b-1" }, owner_user_id: B, created_at: "t1", status: "pending", retries: 0, max_retries: 10 });
    await offlineDb.syncQueue.add({ temp_id: "a-1", table: "client_notes", action: "insert", payload: { id: "a-1" }, owner_user_id: A, created_at: "t2", status: "pending", retries: 0, max_retries: 10 });
    await offlineDb.cacheOwner.put({ id: CACHE_OWNER_ID, user_id: B, since: "t" });
    await offlineDb.clients.put({ id: "c-b", tenant_id: "t", name: "B-ONLY client", status: "active" });

    expect(await ownQueuedWrites(B, "client_notes")).toEqual([]);
    expect(await readOwnCache("clients", B)).toEqual([]);
    expect(await writeOwnCache(B, (c) => c.clients.put({ id: "c-x", tenant_id: "t", name: "X", status: "active" }))).toBe(false);
    expect((await offlineDb.clients.toArray()).map((c) => c.id)).toEqual(["c-b"]);

    expect((await ownQueuedWrites(A, "client_notes")).map((i) => i.temp_id)).toEqual(["a-1"]);
    expect(await readOwnCache("clients", A)).toEqual([]); // B's rows
    expect(await writeOwnCache(A, (c) => c.clients.put({ id: "c-a", tenant_id: "t", name: "A-ONLY client", status: "active" }))).toBe(true);
    expect((await readOwnCache("clients", A)).map((c) => c.id)).toEqual(["c-a"]);
  });
});

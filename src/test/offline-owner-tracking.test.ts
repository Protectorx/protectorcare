// Task #12 G4: startSyncEngine() (main.tsx calls it at boot) also follows the supabase client's auth events,
// so an offline write is recorded as the user the last auth event named, even after the stored access token
// expired offline (getSession() then returns no session, and auth-js emits nothing).
import { describe, it, expect, afterAll, vi } from "vitest";

vi.mock("dexie", async () => {
  const m = await import("./helpers/fake-dexie");
  return { default: m.default, Dexie: m.default };
});
vi.mock("@/integrations/supabase/client", async () => ({
  supabase: (await import("./helpers/fake-supabase-session")).fakeSupabase,
}));

import { signInAs, swapSessionSilently } from "./helpers/fake-supabase-session";
import { offlineDb } from "@/lib/offline/db";
import { startSyncEngine, stopSyncEngine } from "@/lib/offline/sync-engine";
import { enqueueWrite } from "@/lib/offline/sync-queue";

afterAll(() => stopSyncEngine());

describe("the sync engine follows sign-ins", () => {
  it("records the user named by the last auth event as the owner", async () => {
    startSyncEngine();
    signInAs("user-a");
    swapSessionSilently(null);
    await enqueueWrite({ table: "client_notes", action: "insert", tempId: "n-1", tenantId: "t", payload: { id: "n-1" } });
    expect((await offlineDb.syncQueue.toArray()).map((i) => i.owner_user_id)).toEqual(["user-a"]);
  });
});

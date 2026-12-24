// Task #12 H2 (FIXES4): shared-device reads. One IndexedDB database holds every login's offline data on a device,
// so every read of it goes through src/lib/offline/own-data.ts and returns only the signed-in user's own:
// - the queues (syncQueue rows carry owner_user_id): ownQueuedWrites returns the user's own drafts and badges;
// - the read caches (offline copies of server rows) hold one user's rows at a time (db.ts cacheOwner): reads
//   return nothing unless they are the signed-in user's, writes by another user empty them first, and they are
//   emptied at sign-out and when a different user signs in. The queues survive sign-out, for their owner.
//
// The real src/lib/offline code runs against the in-memory Dexie (helpers/fake-dexie.ts) and the switchable
// supabase session (helpers/fake-supabase-session.ts), which serves each identity only the rows it may read.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from "vitest";

vi.mock("dexie", async () => {
  const m = await import("./helpers/fake-dexie");
  return { default: m.default, Dexie: m.default };
});
vi.mock("@/integrations/supabase/client", async () => ({
  supabase: (await import("./helpers/fake-supabase-session")).fakeSupabase,
}));

import type FakeDexie from "./helpers/fake-dexie";
import { fakeHooks } from "./helpers/fake-dexie";
import {
  afterEachSend, clearSent, emitAuthEvent, resetFakeSupabase, sent, serveRows, signInAs, swapSessionSilently,
} from "./helpers/fake-supabase-session";
import { offlineDb, discardUnownedReadCaches, READ_CACHE_TABLES, CACHE_OWNER_ID } from "@/lib/offline/db";
import { onSignedInUserChange, startOwnerTracking } from "@/lib/offline/owner";
import { enqueueWrite } from "@/lib/offline/sync-queue";
import { clearReadCachesAtSignOut, ownQueuedWrites, readOwnCache, writeOwnCache } from "@/lib/offline/own-data";
import { getCacheStaleness, isAnyCacheStale, prefetchDailyShifts, refreshAllCaches } from "@/lib/offline/cache";
import {
  cacheWorkerAttendance, cacheWorkerShifts, getWorkerCacheStamp, readWorkerAttendance, readWorkerShifts,
} from "@/lib/offline/worker-cache";
import { cacheSession } from "@/lib/offline/auth-cache";

const fake = offlineDb as unknown as FakeDexie;
const A = "user-a-0000";
const B = "user-b-0000";
const T = "tenant-1";

let online = true;
Object.defineProperty(window.navigator, "onLine", { configurable: true, get: () => online });

const settle = () => new Promise((r) => setTimeout(r, 0));

/** What the server lets each user read: rows both may see, plus rows only one of them may (as RLS would). */
function serveServerRows() {
  const both = { tenant_id: T };
  serveRows("clients", (as) => [
    { id: "c-shared", name: "Shared client", status: "active", ...both },
    ...(as === A ? [{ id: "c-a", name: "A-ONLY client", status: "active", ...both }] : []),
    ...(as === B ? [{ id: "c-b", name: "B-ONLY client", status: "active", ...both }] : []),
  ].filter(() => as !== null));
  serveRows("employees", (as) => (as === null ? [] : [
    { id: "e-a", full_name: "Worker A", user_id: A, is_active: true },
    { id: "e-b", full_name: "Worker B", user_id: B, is_active: true },
  ]));
  serveRows("client_shifts", (as) => (as === A ? [{ id: "s-a", employee_id: "e-a", client_id: "c-a", shift_date: "2026-11-05", ...both }]
    : as === B ? [{ id: "s-b", employee_id: "e-b", client_id: "c-b", shift_date: "2026-11-05", ...both }] : []));
  serveRows("client_attendance", (as) => (as === A ? [{ id: "att-a", employee_id: "e-a", client_id: "c-a", check_in: "2026-11-04T09:00:00Z", ...both }]
    : as === B ? [{ id: "att-b", employee_id: "e-b", client_id: "c-b", check_in: "2026-11-04T09:00:00Z", ...both }] : []));
  serveRows("compliance_checklists", (as) => (as === A ? [{ id: "cl-a", name: "A-ONLY checklist", is_default: true, is_active: true, ...both }] : []));
  serveRows("compliance_checklist_items", (as) => (as === A ? [{ id: "ci-a", checklist_id: "cl-a", label: "A-ONLY item", item_type: "check", ...both }] : []));
}

/** Every row of every read cache, whoever's (what is physically on the device). */
const CACHE_TABLES = ["shifts", "clients", "checklists", "checklistItems", "employees", "attendance", "cacheMeta"];
async function rawCacheRows() {
  const out: Record<string, unknown[]> = {};
  for (const t of CACHE_TABLES) out[t] = await offlineDb.table(t).toArray();
  return out;
}
const rawCacheCount = async () => Object.values(await rawCacheRows()).reduce((n, rows) => n + rows.length, 0);
const mentions = (v: unknown, marker: string) => JSON.stringify(v).includes(marker);

/** Sign out as AuthContext.signOut does: the auth event, then the awaited read-cache clear. */
async function signOut() {
  signInAs(null);
  await clearReadCachesAtSignOut();
}

const note = (tempId: string, content: string, clientId = "c-shared") => ({
  table: "client_notes", action: "insert" as const, tempId, tenantId: T,
  payload: { id: tempId, tenant_id: T, client_id: clientId, content },
});

beforeAll(() => startOwnerTracking());

beforeEach(async () => {
  online = true;
  fakeHooks.onRead = null;
  fakeHooks.onTransaction = null;
  signInAs(null);
  resetFakeSupabase();
  await settle();
  await fake.resetAll();
  serveServerRows();
});

afterEach(() => {
  fakeHooks.onRead = null;
  fakeHooks.onTransaction = null;
  afterEachSend(null);
});

describe("queued drafts and badges: each user sees only their own", () => {
  it("A queues offline and signs out; B sees none of it; A sees all of it after signing in again", async () => {
    online = false;
    signInAs(A);
    await enqueueWrite({ ...note("a-draft", "A-DRAFT"), userId: A });
    await enqueueWrite({ table: "client_notes", action: "update", tempId: "a-done", tenantId: T, userId: A, payload: { id: "note-1", task_completed: true } });
    await enqueueWrite({ table: "client_attendance", action: "insert", tempId: "a-in", tenantId: T, userId: A, payload: { id: "a-in", client_id: "c-shared", employee_id: "e-a", check_in: "2026-11-05T08:00:00Z" } });
    await signOut();

    signInAs(B);
    expect(await ownQueuedWrites(B, "client_notes")).toEqual([]);
    expect(await ownQueuedWrites(B, "client_attendance")).toEqual([]);
    expect(await ownQueuedWrites(B)).toEqual([]);
    await enqueueWrite({ ...note("b-note", "B-NOTE"), userId: B });
    expect((await ownQueuedWrites(B, "client_notes")).map((i) => i.temp_id)).toEqual(["b-note"]);
    // A screen that still shows A (B signed in meanwhile, e.g. in another tab) gets nothing at all.
    expect(await ownQueuedWrites(A, "client_notes")).toEqual([]);
    await signOut();

    signInAs(A);
    expect((await ownQueuedWrites(A, "client_notes")).map((i) => i.temp_id)).toEqual(["a-draft", "a-done"]);
    expect((await ownQueuedWrites(A, "client_attendance")).map((i) => i.temp_id)).toEqual(["a-in"]);
    expect(mentions(await ownQueuedWrites(A), "B-NOTE")).toBe(false);
    // Nothing of A's was touched while B was signed in.
    expect((await offlineDb.syncQueue.where("owner_user_id").equals(A).toArray()).map((i) => i.status)).toEqual(["pending", "pending", "pending"]);
  });

  it("filters by table, and returns nothing for no user or a user who is not signed in", async () => {
    signInAs(A);
    await enqueueWrite({ ...note("a-1", "A-1"), userId: A });
    await enqueueWrite({ table: "client_attendance", action: "insert", tempId: "a-2", tenantId: T, userId: A, payload: { id: "a-2" } });
    expect((await ownQueuedWrites(A, "client_attendance")).map((i) => i.temp_id)).toEqual(["a-2"]);
    expect((await ownQueuedWrites(A)).map((i) => i.temp_id)).toEqual(["a-1", "a-2"]);
    expect(await ownQueuedWrites(null, "client_notes")).toEqual([]);
    expect(await ownQueuedWrites(undefined)).toEqual([]);
    expect(await ownQueuedWrites(B, "client_notes")).toEqual([]);
  });

  it("a queue read that finishes after another user signed in returns nothing", async () => {
    signInAs(A);
    await enqueueWrite({ ...note("a-1", "A-1"), userId: A });
    fakeHooks.onRead = (table) => {
      if (table === "syncQueue") {
        fakeHooks.onRead = null;
        signInAs(B);
      }
    };
    expect(await ownQueuedWrites(A, "client_notes")).toEqual([]);
  });
});

describe("read caches hold the signed-in user's rows only", () => {
  it("A's refresh reads and caches as A; sign-out empties the caches and keeps the queue; B and A each read only their own", async () => {
    signInAs(A);
    clearSent();
    await refreshAllCaches(T);
    const selects = sent().filter((r) => r.kind === "select");
    expect(selects.length).toBeGreaterThanOrEqual(6);
    expect(selects.every((r) => r.as === A && r.pinned)).toBe(true);
    expect((await readOwnCache("clients", A)).map((c) => c.name).sort()).toEqual(["A-ONLY client", "Shared client"]);
    expect((await readOwnCache("checklistItems", A)).map((c) => c.label)).toEqual(["A-ONLY item"]);

    online = false;
    await enqueueWrite({ ...note("a-draft", "A-DRAFT"), userId: A });
    await cacheSession({ user_id: A, access_token: "token-a", refresh_token: "r", expires_at: 0 });
    await signOut();
    expect(await rawCacheCount()).toBe(0);
    expect(await offlineDb.cacheOwner.count()).toBe(0);
    expect(await offlineDb.sessions.count()).toBe(0);
    expect(await offlineDb.syncQueue.count()).toBe(1);

    online = true;
    signInAs(B);
    expect(await readOwnCache("clients", B)).toEqual([]);
    await refreshAllCaches(T);
    expect((await readOwnCache("clients", B)).map((c) => c.name).sort()).toEqual(["B-ONLY client", "Shared client"]);
    expect(mentions(await rawCacheRows(), "A-ONLY")).toBe(false);
    await signOut();

    signInAs(A);
    expect(await readOwnCache("clients", A)).toEqual([]);
    await refreshAllCaches(T);
    expect((await readOwnCache("clients", A)).map((c) => c.name).sort()).toEqual(["A-ONLY client", "Shared client"]);
    expect(mentions(await rawCacheRows(), "B-ONLY")).toBe(false);
  });

  it("a refresh replaces the cached clients: one the user may no longer read leaves the device", async () => {
    signInAs(A);
    await refreshAllCaches(T);
    expect((await readOwnCache("clients", A)).map((c) => c.name).sort()).toEqual(["A-ONLY client", "Shared client"]);
    // the server now shows A only their own client (an assignment ended, or the narrower read rule)
    serveRows("clients", (as) => (as === A ? [{ id: "c-a", name: "A-ONLY client", status: "active", tenant_id: T }] : []));
    await refreshAllCaches(T);
    expect((await readOwnCache("clients", A)).map((c) => c.name)).toEqual(["A-ONLY client"]);
    expect(mentions(await rawCacheRows(), "Shared client")).toBe(false);
  });
  it("a sign-out reported only by the auth event (session lost, another tab) empties them too", async () => {
    signInAs(A);
    await refreshAllCaches(T);
    await cacheSession({ user_id: A, access_token: "token-a", refresh_token: "r", expires_at: 0 });
    expect(await rawCacheCount()).toBeGreaterThan(0);
    signInAs(null);
    await settle();
    expect(await rawCacheCount()).toBe(0);
    expect(await offlineDb.sessions.count()).toBe(0);
  });

  it("another user signing in without a sign-out never reads them, and they are emptied", async () => {
    signInAs(A);
    await refreshAllCaches(T);
    signInAs(B);
    expect(await readOwnCache("clients", B)).toEqual([]);
    await settle();
    expect(mentions(await rawCacheRows(), "A-ONLY")).toBe(false);
    expect(await rawCacheCount()).toBe(0);
  });

  it("the same user's events (token refresh, sign-in again) keep them", async () => {
    signInAs(A);
    await refreshAllCaches(T);
    const before = await rawCacheCount();
    emitAuthEvent("TOKEN_REFRESHED", A);
    signInAs(A);
    await settle();
    expect(await rawCacheCount()).toBe(before);
    expect((await readOwnCache("clients", A)).length).toBe(2);
  });

  it("left-behind rows of another user (their clear never ran) are never returned, and the next write replaces them", async () => {
    signInAs(B);
    await settle();
    await offlineDb.clients.put({ id: "c-a", tenant_id: T, name: "A-ONLY client", status: "active" });
    await offlineDb.shifts.put({ id: "s-a", tenant_id: T, client_id: "c-a", employee_id: "e-a", shift_date: "2026-11-05" } as never);
    await offlineDb.cacheOwner.put({ id: CACHE_OWNER_ID, user_id: A, since: "2026-11-01T00:00:00Z" });
    expect(await readOwnCache("clients", B)).toEqual([]);
    expect(await readOwnCache("shifts", B)).toEqual([]);
    expect(await readOwnCache("clients", A)).toEqual([]); // A is not signed in
    expect(await writeOwnCache(B, (c) => c.clients.put({ id: "c-b", tenant_id: T, name: "B-ONLY client", status: "active" }))).toBe(true);
    expect(mentions(await rawCacheRows(), "A-ONLY")).toBe(false);
    expect((await readOwnCache("clients", B)).map((c) => c.name)).toEqual(["B-ONLY client"]);
    expect((await offlineDb.cacheOwner.get(CACHE_OWNER_ID))?.user_id).toBe(B);
  });

  it("rows with no recorded owner (from before v4) are never returned", async () => {
    signInAs(A);
    await offlineDb.clients.put({ id: "c-x", tenant_id: T, name: "UNOWNED client", status: "active" });
    expect(await readOwnCache("clients", A)).toEqual([]);
  });

  it("a refresh that finishes after its user signed out caches nothing", async () => {
    signInAs(A);
    afterEachSend((req) => {
      if (req.kind === "select") {
        afterEachSend(null);
        signInAs(null);
      }
    });
    await refreshAllCaches(T);
    await prefetchDailyShifts();
    await settle();
    expect(await rawCacheCount()).toBe(0);
    expect(await offlineDb.cacheOwner.count()).toBe(0);
  });

  it("a refresh that finishes after another user signed in caches nothing of the first user's", async () => {
    signInAs(A);
    afterEachSend((req) => {
      if (req.kind === "select") {
        afterEachSend(null);
        signInAs(B);
      }
    });
    await refreshAllCaches(T);
    await settle();
    expect(mentions(await rawCacheRows(), "A-ONLY")).toBe(false);
    expect((await offlineDb.cacheOwner.get(CACHE_OWNER_ID))?.user_id).not.toBe(A);
  });

  it("a switch between a write's check and its transaction writes nothing", async () => {
    signInAs(A);
    fakeHooks.onTransaction = (mode) => {
      if (mode === "rw") {
        fakeHooks.onTransaction = null;
        signInAs(B);
      }
    };
    expect(await writeOwnCache(A, (c) => c.clients.put({ id: "c-a", tenant_id: T, name: "A-ONLY client", status: "active" }))).toBe(false);
    await settle();
    expect(mentions(await rawCacheRows(), "A-ONLY")).toBe(false);
  });

  it("a switch between a read's check and its transaction reads nothing", async () => {
    signInAs(A);
    await refreshAllCaches(T);
    fakeHooks.onTransaction = (mode) => {
      if (mode === "r") {
        fakeHooks.onTransaction = null;
        signInAs(B);
      }
    };
    expect(await readOwnCache("clients", A)).toEqual([]);
  });

  it("writes need a signed-in writer who is the user named", async () => {
    signInAs(A);
    const put = (c: Parameters<Parameters<typeof writeOwnCache>[1]>[0]) => c.clients.put({ id: "c-z", tenant_id: T, name: "Z", status: "active" });
    expect(await writeOwnCache(B, put)).toBe(false);
    expect(await writeOwnCache(null, put)).toBe(false);
    expect(await rawCacheCount()).toBe(0);
    expect(await writeOwnCache(A, put)).toBe(true);
    expect((await readOwnCache("clients", A)).map((c) => c.id)).toEqual(["c-z"]);
  });

  it("is not refreshed when the stored session is not the signed-in user's (another tab switched users)", async () => {
    signInAs(A);
    swapSessionSilently(B);
    clearSent();
    await refreshAllCaches(T);
    await prefetchDailyShifts();
    expect(sent().filter((r) => r.kind === "select")).toEqual([]);
    expect(await rawCacheCount()).toBe(0);
  });

  it("an unreadable session (INITIAL_SESSION without one: token expired offline) hides them but keeps them for the same user", async () => {
    signInAs(A);
    await refreshAllCaches(T);
    const before = await rawCacheCount();
    emitAuthEvent("INITIAL_SESSION", null);
    await settle();
    expect(await rawCacheCount()).toBe(before);
    expect(await readOwnCache("clients", A)).toEqual([]);
    emitAuthEvent("SIGNED_IN", A);
    await settle();
    expect((await readOwnCache("clients", A)).length).toBe(2);
  });

  it("staleness is the signed-in user's own", async () => {
    signInAs(A);
    await writeOwnCache(A, (c) => c.cacheMeta.put({ table_name: "clients", last_refreshed_at: "2026-10-01T00:00:00Z", record_count: 1 }));
    expect(await isAnyCacheStale()).toBe(true);
    expect((await getCacheStaleness()).map((s) => s.table)).toEqual(["clients"]);
    signInAs(B);
    await settle();
    // A's stale stamp left behind (its clear never ran): not B's, so B's cache is not called stale.
    await offlineDb.cacheMeta.put({ table_name: "clients", last_refreshed_at: "2026-10-01T00:00:00Z", record_count: 1 });
    await offlineDb.cacheOwner.put({ id: CACHE_OWNER_ID, user_id: A, since: "2026-10-01T00:00:00Z" });
    expect(await isAnyCacheStale()).toBe(false);
    expect(await getCacheStaleness()).toEqual([]);
  });

  it("worker caches are written as the signed-in user's, and another user's are never read", async () => {
    signInAs(A);
    await cacheWorkerShifts("e-a", [{ id: "s-a", tenant_id: T, employee_id: "e-a", client_id: "c-a", shift_date: "2026-11-05", clients: { name: "A-ONLY client" } }]);
    await cacheWorkerAttendance("e-a", [{ id: "att-a", tenant_id: T, employee_id: "e-a", client_id: "c-a", check_in: "2026-11-04T09:00:00Z" }]);
    expect((await readWorkerShifts("e-a")).map((s) => s.id)).toEqual(["s-a"]);
    expect((await readWorkerAttendance("e-a")).map((s) => s.id)).toEqual(["att-a"]);
    expect(await getWorkerCacheStamp()).not.toBeNull();
    expect((await offlineDb.cacheOwner.get(CACHE_OWNER_ID))?.user_id).toBe(A);

    signInAs(B);
    await settle();
    // Left behind with A as owner (the clear never ran): B reads none of it.
    await offlineDb.cacheOwner.put({ id: CACHE_OWNER_ID, user_id: A, since: "2026-11-05T00:00:00Z" });
    await offlineDb.shifts.put({ id: "s-a", tenant_id: T, employee_id: "e-a", client_id: "c-a", shift_date: "2026-11-05" } as never);
    await offlineDb.attendance.put({ id: "att-a", tenant_id: T, employee_id: "e-a", client_id: "c-a", check_in: "2026-11-04T09:00:00Z" });
    await offlineDb.cacheMeta.put({ table_name: "worker_shifts", last_refreshed_at: "2026-11-05T00:00:00Z", record_count: 1 });
    expect(await readWorkerShifts("e-a")).toEqual([]);
    expect(await readWorkerAttendance("e-a")).toEqual([]);
    expect(await getWorkerCacheStamp()).toBeNull();
    await cacheWorkerShifts("e-b", [{ id: "s-b", tenant_id: T, employee_id: "e-b", client_id: "c-b", shift_date: "2026-11-05" }]);
    expect(mentions(await rawCacheRows(), "s-a")).toBe(false);
    expect((await readWorkerShifts("e-b")).map((s) => s.id)).toEqual(["s-b"]);
  });

  it("the sign-out clear never rejects and never waits forever", async () => {
    const spy = vi.spyOn(offlineDb, "transaction");
    try {
      spy.mockImplementationOnce(() => new Promise(() => {}) as never);
      await expect(clearReadCachesAtSignOut(20)).resolves.toBeUndefined();
      spy.mockImplementationOnce(() => Promise.reject(new Error("IndexedDB is gone")) as never);
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      await expect(clearReadCachesAtSignOut(20)).resolves.toBeUndefined();
      expect(warn).toHaveBeenCalled();
      warn.mockRestore();
    } finally {
      spy.mockRestore();
    }
  });

  it("READ_CACHE_TABLES names every read cache", () => {
    expect([...READ_CACHE_TABLES].sort()).toEqual([...CACHE_TABLES].sort());
  });

  it("the v4 upgrade empties the read caches left from before v4 and keeps the queues", async () => {
    await offlineDb.clients.put({ id: "c-x", tenant_id: T, name: "UNOWNED client", status: "active" });
    await offlineDb.attendance.put({ id: "att-x", tenant_id: T, employee_id: "e-a", client_id: "c-x", check_in: "2026-11-04T09:00:00Z" });
    await offlineDb.cacheMeta.put({ table_name: "clients", last_refreshed_at: "2026-11-04T00:00:00Z", record_count: 1 });
    await offlineDb.syncQueue.add({ temp_id: "q-1", table: "client_notes", action: "insert", payload: { id: "q-1" }, owner_user_id: A, created_at: "t", status: "pending", retries: 0, max_retries: 10 });
    expect(fake.upgrades.get(4)).toBe(discardUnownedReadCaches);
    await fake.runUpgrade(4);
    expect(await rawCacheCount()).toBe(0);
    expect(await offlineDb.syncQueue.count()).toBe(1);
  });
});

describe("screens holding queue state hear about a user change", () => {
  it("onSignedInUserChange fires when the signed-in user changes, not on the same user's events", () => {
    const seen: Array<string | null> = [];
    const off = onSignedInUserChange((uid) => seen.push(uid));
    try {
      signInAs(A);
      emitAuthEvent("TOKEN_REFRESHED", A);
      signInAs(B);
      signInAs(null);
      emitAuthEvent("INITIAL_SESSION", null);
    } finally {
      off();
    }
    signInAs(A);
    expect(seen).toEqual([A, B, null]);
  });
});

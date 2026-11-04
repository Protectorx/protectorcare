// Task #12 G4 (FIXES3): offline queues on a shared device. Every queued row (syncQueue writes, offline audit
// rows, cached files) records who queued it; a sync sends only the rows of the user whose session it sends
// with; other users' rows stay queued for their owner. Rows queued before owners were recorded are handled as
// decided in src/lib/offline/owner.ts + db.ts attributeLegacyItems.
//
// The real src/lib/offline code runs against an in-memory Dexie that keeps IndexedDB's key rules
// (helpers/fake-dexie.ts) and a supabase stand-in with one switchable session (helpers/fake-supabase-session.ts)
// that refuses an audit_logs row whose user_id is not the session's user, as the database does after G4.
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";

vi.mock("dexie", async () => {
  const m = await import("./helpers/fake-dexie");
  return { default: m.default, Dexie: m.default };
});
vi.mock("@/integrations/supabase/client", async () => ({
  supabase: (await import("./helpers/fake-supabase-session")).fakeSupabase,
}));

import type FakeDexie from "./helpers/fake-dexie";
import {
  afterEachSend, clearSent, refuseRowsWhere, refuseTable, resetFakeSupabase, sent, signInAs, swapSessionSilently,
} from "./helpers/fake-supabase-session";
import { offlineDb, attributeLegacyItems, type SyncQueueItem, type OfflineAuditEntry, type CachedFile } from "@/lib/offline/db";
import { startOwnerTracking, UNATTRIBUTED_HELD_MESSAGE } from "@/lib/offline/owner";
import {
  enqueueWrite, logOfflineAction, getQueueItems, getQueueSummary, getPendingCount, retryFailedItem, resolveConflict,
  hasShiftPendingCompletion,
} from "@/lib/offline/sync-queue";
import { processSyncQueue } from "@/lib/offline/sync-engine";
import { cacheFileLocally, getPendingFileCount } from "@/lib/offline/file-cache";

const fake = offlineDb as unknown as FakeDexie;
const A = "user-a-0000";
const B = "user-b-0000";
const T = "tenant-1";

const note = (tempId: string, content: string) => ({
  table: "client_notes", action: "insert" as const, tempId, tenantId: T,
  payload: { id: tempId, tenant_id: T, client_id: "client-1", content },
});

/** Everything the device sent that carries this marker anywhere in its rows / path. */
const sentMentioning = (marker: string) => sent().filter((r) => JSON.stringify(r).includes(marker));

/** Queue A's work: a note, a compliance record with a dependent response that names a cached photo. */
async function queueAsA() {
  signInAs(A);
  await enqueueWrite({ ...note("a-note", "A-NOTE"), userId: A });
  await enqueueWrite({
    table: "shift_compliance_records", action: "insert", tempId: "a-rec", tenantId: T, shiftId: "shift-1", userId: A,
    payload: { id: "a-rec", tenant_id: T, shift_id: "shift-1", overall_notes: "A-RECORD" },
  });
  await enqueueWrite({
    table: "shift_compliance_responses", action: "insert", tempId: "a-resp", dependsOn: "a-rec", tenantId: T, userId: A,
    payload: { compliance_record_id: "a-rec", tenant_id: T, photo_path: "compliance/tenant-1/shift-1/A-PHOTO.jpg" },
  });
  const file = new File(["photo-bytes"], "A-PHOTO.jpg", { type: "image/jpeg" });
  await cacheFileLocally({ tempId: "a-file", file, storagePath: "compliance/tenant-1/shift-1/A-PHOTO.jpg" });
}

beforeAll(() => {
  // jsdom's Blob / File have no arrayBuffer(); give them the browser's, read through FileReader.
  if (typeof Blob.prototype.arrayBuffer !== "function") {
    Object.defineProperty(Blob.prototype, "arrayBuffer", {
      configurable: true,
      value(this: Blob) {
        return new Promise<ArrayBuffer>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result as ArrayBuffer);
          reader.onerror = () => reject(reader.error);
          reader.readAsArrayBuffer(this);
        });
      },
    });
  }
  startOwnerTracking();
});

beforeEach(async () => {
  afterEachSend(null);
  signInAs(null);
  resetFakeSupabase();
  await fake.resetAll();
});

describe("the fake keeps IndexedDB's key rules (why the engine filters booleans in memory)", () => {
  it("does not index booleans, so the old where('synced').equals(0) never matched an unsynced row", async () => {
    await offlineDb.auditLog.add({ action: "x", entity_type: "y", timestamp: "t", offline: true, synced: false });
    expect(await offlineDb.auditLog.where("synced").equals(0).count()).toBe(0);
    expect(await offlineDb.auditLog.filter((e) => !e.synced).count()).toBe(1);
    expect(() => offlineDb.auditLog.where("entity_type")).toThrow(/not indexed/);
  });
});

describe("queueing records the signed-in user", () => {
  it("stamps the owner on the write, its audit row and a cached file", async () => {
    await queueAsA();
    const q = await offlineDb.syncQueue.toArray();
    const audit = await offlineDb.auditLog.toArray();
    const files = await offlineDb.files.toArray();
    expect(q.map((i) => i.owner_user_id)).toEqual([A, A, A]);
    expect(audit.map((e) => [e.owner_user_id, e.user_id])).toEqual([[A, A], [A, A], [A, A]]);
    expect(files.map((f) => f.owner_user_id)).toEqual([A]);
  });

  it("refuses to queue when nobody is signed in, or when the caller names another user", async () => {
    await expect(enqueueWrite(note("x1", "nobody"))).rejects.toThrow(/signed out/);
    signInAs(B);
    await expect(enqueueWrite({ ...note("x2", "named-a"), userId: A })).rejects.toThrow(/different user/);
    await expect(logOfflineAction({ user_id: A, action: "a", entity_type: "e", timestamp: "t", offline: true, synced: false }))
      .rejects.toThrow(/different user/);
    expect(await offlineDb.syncQueue.count()).toBe(0);
    expect(await offlineDb.auditLog.count()).toBe(0);
  });

  it("records each signed-in user in the device ledger", async () => {
    signInAs(A);
    signInAs(null);
    signInAs(B);
    await vi.waitFor(async () => expect((await offlineDb.deviceUsers.toArray()).map((u) => u.user_id).sort()).toEqual([A, B]));
  });
});

describe("shared device: A queues, signs out, B signs in and syncs", () => {
  it("sends nothing of A's under B, keeps A's rows queued, and sends them once when A is back", async () => {
    await queueAsA();
    signInAs(null);

    signInAs(B);
    await enqueueWrite({ ...note("b-note", "B-NOTE"), userId: B });
    clearSent();
    await processSyncQueue();

    // Nothing of A's left the device; B's own note and its audit row did, as B.
    expect(sentMentioning("A-").length).toBe(0);
    expect(sentMentioning("a-").length).toBe(0);
    expect(sent().every((r) => r.as === B)).toBe(true);
    expect(sentMentioning("B-NOTE").map((r) => r.table)).toEqual(["client_notes"]);
    expect(sent().filter((r) => r.table === "audit_logs").flatMap((r) => r.rows.map((x) => x.user_id))).toEqual([B]);

    // A's rows are untouched: still pending, audit unsynced, file not uploaded.
    const aItems = await offlineDb.syncQueue.where("owner_user_id").equals(A).toArray();
    expect(aItems.map((i) => [i.temp_id, i.status, i.retries])).toEqual([["a-note", "pending", 0], ["a-rec", "pending", 0], ["a-resp", "pending", 0]]);
    expect((await offlineDb.auditLog.where("owner_user_id").equals(A).toArray()).every((e) => !e.synced)).toBe(true);
    expect((await offlineDb.files.toArray())[0].uploaded).toBe(false);

    // B's queue views show only B's rows.
    expect((await getQueueItems()).map((i) => i.temp_id)).toEqual([]);
    expect((await getQueueSummary()).synced).toBe(1);
    expect(await getPendingCount()).toBe(0);
    expect(await getPendingFileCount()).toBe(0);

    // A signs back in: A's rows go out, as A, each once.
    signInAs(null);
    signInAs(A);
    expect(await getPendingCount()).toBe(3);
    expect(await getPendingFileCount()).toBe(1);
    clearSent();
    await processSyncQueue();
    await processSyncQueue();
    expect(sent().every((r) => r.as === A)).toBe(true);
    const tables = sent().map((r) => r.table);
    expect(tables.filter((t) => t === "client_notes").length).toBe(1);
    expect(tables.filter((t) => t === "shift_compliance_records").length).toBe(1);
    expect(tables.filter((t) => t === "shift_compliance_responses").length).toBe(1);
    expect(tables.filter((t) => t === "storage:files").length).toBe(1);
    const auditRows = sent().filter((r) => r.table === "audit_logs").flatMap((r) => r.rows);
    expect(auditRows.length).toBe(3);
    expect(auditRows.every((r) => r.user_id === A && r.tenant_id === T)).toBe(true);
    expect(sentMentioning("B-NOTE").length).toBe(0);
    // The dependent response went after the record, naming the record's server id.
    const order = sent().map((r) => r.table);
    expect(order.indexOf("shift_compliance_records")).toBeLessThan(order.indexOf("shift_compliance_responses"));
    const rec = await offlineDb.syncQueue.where("temp_id").equals("a-rec").first();
    const resp = sent().find((r) => r.table === "shift_compliance_responses")!;
    expect(resp.rows[0].compliance_record_id).toBe(rec!.server_id);
    expect((await offlineDb.syncQueue.toArray()).every((i) => i.status === "synced")).toBe(true);
    expect((await offlineDb.auditLog.toArray()).every((e) => e.synced)).toBe(true);
  });

  it("with nobody signed in, a sync sends nothing", async () => {
    await queueAsA();
    signInAs(null);
    clearSent();
    await processSyncQueue();
    expect(sent()).toEqual([]);
  });

  it("stops at once if the session changes to another user mid-sync", async () => {
    signInAs(A);
    for (const n of ["one", "two", "three"]) await enqueueWrite({ ...note(`a-${n}`, `A-${n}`), userId: A });
    await cacheFileLocally({ tempId: "a-file", file: new File(["p"], "a.jpg"), storagePath: `compliance/${T}/s/a.jpg` });
    clearSent();
    afterEachSend((req) => { if (req.table === "client_notes") swapSessionSilently(B); });
    await processSyncQueue();
    expect(sent().map((r) => [r.table, r.as])).toEqual([["client_notes", A]]);
    expect(sent().some((r) => r.as === B)).toBe(false);
    const left = await offlineDb.syncQueue.filter((i) => i.status === "pending").toArray();
    expect(left.map((i) => i.temp_id)).toEqual(["a-two", "a-three"]);
    expect((await offlineDb.files.toArray())[0].uploaded).toBe(false);
  });

  it("queues as the last signed-in user when the access token expired offline (no session from getSession)", async () => {
    signInAs(A);
    swapSessionSilently(null); // auth-js keeps the stored session and emits nothing; getSession() returns none
    await enqueueWrite({ ...note("a-late", "A-LATE"), userId: A });
    expect((await offlineDb.syncQueue.toArray())[0].owner_user_id).toBe(A);
  });

  it("marks a dependency cycle only in the syncing user's own rows", async () => {
    signInAs(A);
    await enqueueWrite({ ...note("a-c1", "A-C1"), dependsOn: "a-c2", userId: A });
    await enqueueWrite({ ...note("a-c2", "A-C2"), dependsOn: "a-c1", userId: A });
    signInAs(null);
    signInAs(B);
    await processSyncQueue();
    expect((await offlineDb.syncQueue.toArray()).map((i) => i.status)).toEqual(["pending", "pending"]);
    signInAs(null);
    signInAs(A);
    await processSyncQueue();
    expect((await offlineDb.syncQueue.toArray()).map((i) => i.status)).toEqual(["manual_intervention", "manual_intervention"]);
  });

  it("never fills a dependency with the server id of another user's row", async () => {
    signInAs(B);
    await enqueueWrite({ table: "client_notes", action: "insert", tempId: "shared-temp", tenantId: T, userId: B,
      payload: { tenant_id: T, content: "B-DEP" } });
    await processSyncQueue();
    expect((await offlineDb.syncQueue.toArray())[0].server_id).toMatch(/^srv-/);
    signInAs(null);
    signInAs(A);
    await enqueueWrite({ ...note("a-dep", "A-DEP"), dependsOn: "shared-temp", userId: A,
      payload: { id: "a-dep", tenant_id: T, parent: "shared-temp" } });
    clearSent();
    await processSyncQueue();
    const req = sent().find((r) => r.table === "client_notes")!;
    expect(req.rows[0].parent).toBe("shared-temp");
  });

  it("B can neither retry nor resolve (and so drop) A's queued items", async () => {
    signInAs(A);
    await enqueueWrite({ ...note("a-fail", "A-FAIL"), userId: A });
    await enqueueWrite({
      table: "shift_compliance_records", action: "insert", tempId: "a-conf", tenantId: T, userId: A,
      payload: { id: "a-conf", tenant_id: T },
    });
    const ids = Object.fromEntries((await offlineDb.syncQueue.toArray()).map((i) => [i.temp_id, i.id!]));
    await offlineDb.syncQueue.update(ids["a-fail"], { status: "failed", retries: 10, last_error: "boom" });
    await offlineDb.syncQueue.update(ids["a-conf"], { status: "conflict", retries: 1 });
    signInAs(null);
    signInAs(B);

    expect(await retryFailedItem("a-fail")).toBe(false);
    await expect(resolveConflict("a-conf", "keep_server")).rejects.toThrow(/another user/);
    await expect(resolveConflict("a-conf", "keep_local")).rejects.toThrow(/another user/);
    const after = Object.fromEntries((await offlineDb.syncQueue.toArray()).map((i) => [i.temp_id, [i.status, i.retries]]));
    expect(after).toEqual({ "a-fail": ["failed", 10], "a-conf": ["conflict", 1] });

    // Its owner can.
    signInAs(null);
    signInAs(A);
    expect(await retryFailedItem("a-fail")).toBe(true);
    await resolveConflict("a-conf", "keep_server");
    const mine = Object.fromEntries((await offlineDb.syncQueue.toArray()).map((i) => [i.temp_id, i.status]));
    expect(mine).toEqual({ "a-fail": "pending", "a-conf": "synced" });
  });

  it("a shift completion queued by A still blocks a second completion on this device (device-wide on purpose)", async () => {
    signInAs(A);
    await enqueueWrite({
      table: "client_shifts", action: "update", tempId: "a-done", tenantId: T, userId: A,
      payload: { id: "shift-9", status: "completed" },
    });
    signInAs(null);
    signInAs(B);
    expect(await hasShiftPendingCompletion("shift-9")).toBe(true);
  });
});

describe("cached files", () => {
  it("quota eviction drops only files already uploaded, never one still queued (anyone's)", async () => {
    const mk = (temp_id: string, owner: string, uploaded: boolean, created_at: string): CachedFile => ({
      temp_id, file_name: `${temp_id}.jpg`, mime_type: "image/jpeg", blob: new Blob(["x"]), size: 1,
      storage_path: `compliance/${T}/s/${temp_id}.jpg`, uploaded, created_at, owner_user_id: owner,
    });
    await offlineDb.files.bulkPut([
      mk("a-sent", A, true, "2026-10-01T00:00:00.000Z"),
      mk("a-queued", A, false, "2026-10-01T00:00:01.000Z"),
      mk("b-sent", B, true, "2026-10-01T00:00:02.000Z"),
    ]);
    const estimate = vi.fn(async () => ({ usage: 95, quota: 100 }));
    Object.defineProperty(navigator, "storage", { configurable: true, value: { estimate } });
    try {
      signInAs(B);
      await cacheFileLocally({ tempId: "b-new", file: new File(["y"], "b.jpg"), storagePath: `compliance/${T}/s/b-new.jpg` });
    } finally {
      Object.defineProperty(navigator, "storage", { configurable: true, value: undefined });
    }
    expect((await offlineDb.files.toArray()).map((f) => f.temp_id).sort()).toEqual(["a-queued", "b-new"]);
  });
});

describe("replay failures are kept, not lost", () => {
  it("a refused write stays queued as failed (it used to be marked synced)", async () => {
    signInAs(A);
    await enqueueWrite({ ...note("a-refused", "A-REFUSED"), userId: A });
    refuseTable("client_notes", { code: "42501", message: "new row violates row-level security policy" });
    await processSyncQueue();
    const [item] = await offlineDb.syncQueue.toArray();
    expect([item.status, item.retries, item.last_error]).toEqual(["failed", 1, "new row violates row-level security policy"]);
    refuseTable("client_notes", null);
    await processSyncQueue();
    expect((await offlineDb.syncQueue.toArray())[0].status).toBe("synced");
  });

  it("a refused update stays queued as failed", async () => {
    signInAs(A);
    await enqueueWrite({ table: "client_shifts", action: "update", tempId: "a-upd", tenantId: T, userId: A, payload: { id: "shift-1", notes: "x" } });
    refuseTable("client_shifts", { code: "42501", message: "refused update" });
    await processSyncQueue();
    const [item] = await offlineDb.syncQueue.toArray();
    expect([item.status, item.last_error]).toEqual(["failed", "refused update"]);
  });

  it("a failed last-write-wins merge stays queued as failed", async () => {
    signInAs(A);
    await enqueueWrite({ table: "client_notes", action: "update", tempId: "a-merge", tenantId: T, userId: A, payload: { id: "note-1", content: "x" } });
    refuseTable("client_notes", { code: "23505", message: "duplicate key" });
    await processSyncQueue();
    const [item] = await offlineDb.syncQueue.toArray();
    expect([item.status, item.retries]).toEqual(["failed", 1]);
    expect(sent().filter((r) => r.table === "client_notes").length).toBe(2); // the write, then the merge attempt
  });

  it("refused audit rows move behind the owner's others, past a full chunk", async () => {
    signInAs(A);
    for (let i = 0; i < 50; i++) {
      await logOfflineAction({ tenant_id: T, action: "poison", entity_type: "x", entity_id: `p-${i}`, timestamp: `2026-10-01T00:00:${String(i).padStart(2, "0")}.000Z`, offline: true, synced: false });
    }
    await logOfflineAction({ tenant_id: T, action: "good", entity_type: "x", entity_id: "good", timestamp: "2026-10-02T00:00:00.000Z", offline: true, synced: false });
    refuseRowsWhere("audit_logs", (row) => row.action === "poison");
    await processSyncQueue();
    await processSyncQueue();
    expect((await offlineDb.auditLog.filter((e) => e.entity_id === "good").first())!.synced).toBe(true);
    expect(await offlineDb.auditLog.filter((e) => !e.synced).count()).toBe(50);
  });

  it("an audit row is sent with the session user's id even if its stored user_id was altered", async () => {
    signInAs(A);
    await enqueueWrite({ ...note("a-alt", "A-ALT"), userId: A });
    const [entry] = await offlineDb.auditLog.toArray();
    await offlineDb.auditLog.update(entry.id!, { user_id: B });
    await processSyncQueue();
    expect(sent().filter((r) => r.table === "audit_logs").flatMap((r) => r.rows.map((x) => x.user_id))).toEqual([A]);
    expect((await offlineDb.auditLog.toArray())[0].synced).toBe(true);
  });

  it("one refused audit row does not hold the owner's others back, and is never dropped", async () => {
    signInAs(A);
    for (const n of ["1", "2", "3"]) await enqueueWrite({ ...note(`a-${n}`, `A-${n}`), userId: A });
    refuseRowsWhere("audit_logs", (row) => row.entity_id === "a-2");
    await processSyncQueue();
    const audit = Object.fromEntries((await offlineDb.auditLog.toArray()).map((e) => [e.entity_id, [e.synced, e.sync_attempts ?? 0]]));
    expect(audit).toEqual({ "a-1": [true, 0], "a-2": [false, 1], "a-3": [true, 0] });
    await processSyncQueue();
    expect((await offlineDb.auditLog.filter((e) => e.entity_id === "a-2").first())!.sync_attempts).toBe(2);
    refuseRowsWhere("audit_logs", null);
    await processSyncQueue();
    expect((await offlineDb.auditLog.toArray()).every((e) => e.synced)).toBe(true);
  });
});

// Rows written by the pre-v3 code: no owner_user_id. The old enqueueWrite wrote the queuer's id (user?.id
// from useAuth) on the companion audit row, which is what the v3 upgrade attributes from.
async function seedLegacy(opts: { auditUser?: string; withCompanion?: boolean; tempId: string; photo?: string }) {
  const item: SyncQueueItem = {
    temp_id: opts.tempId, table: "client_notes", action: "insert", created_at: "2026-10-01T00:00:00.000Z",
    status: "pending", retries: 0, max_retries: 10,
    payload: { id: opts.tempId, tenant_id: T, content: `LEGACY-${opts.tempId}`, ...(opts.photo ? { photo_path: opts.photo } : {}) },
  };
  await offlineDb.syncQueue.add(item);
  if (opts.withCompanion !== false) {
    const entry: OfflineAuditEntry = {
      user_id: opts.auditUser, tenant_id: T, action: "insert_client_notes", entity_type: "client_notes",
      entity_id: opts.tempId, timestamp: item.created_at, offline: true, synced: false,
      metadata: { temp_id: opts.tempId },
    };
    await offlineDb.auditLog.add(entry);
  }
}

describe("rows queued before owners were recorded (v3 upgrade)", () => {
  it("db.ts registers attributeLegacyItems as the v3 upgrade", () => {
    expect(fake.upgrades.get(3)).toBe(attributeLegacyItems);
  });

  it("attributes a row to the user recorded with it, which then syncs only as that user, once", async () => {
    await seedLegacy({ tempId: "legacy-a", auditUser: A, photo: "compliance/tenant-1/s/LEGACY-PHOTO.jpg" });
    const legacyFile: CachedFile = {
      temp_id: "legacy-file", file_name: "p.jpg", mime_type: "image/jpeg", blob: new Blob(["x"]), size: 1,
      storage_path: "compliance/tenant-1/s/LEGACY-PHOTO.jpg", uploaded: false, created_at: "2026-10-01T00:00:00.000Z",
    };
    await offlineDb.files.add(legacyFile);
    await offlineDb.sessions.put({ id: "current", user_id: B, access_token: "", refresh_token: "", expires_at: 0, cached_at: "2026-10-02T00:00:00.000Z" });
    await fake.runUpgrade(3);

    expect((await offlineDb.syncQueue.toArray())[0].owner_user_id).toBe(A);
    expect((await offlineDb.auditLog.toArray())[0].owner_user_id).toBe(A);
    expect((await offlineDb.files.toArray())[0].owner_user_id).toBe(A);
    // The ledger is seeded with the session cached before the upgrade.
    expect((await offlineDb.deviceUsers.toArray()).map((u) => u.user_id)).toEqual([B]);

    signInAs(B);
    clearSent();
    await processSyncQueue();
    expect(sentMentioning("LEGACY").length).toBe(0);

    signInAs(null);
    signInAs(A);
    clearSent();
    await processSyncQueue();
    await processSyncQueue();
    expect(sent().filter((r) => r.table === "client_notes").map((r) => r.as)).toEqual([A]);
    expect(sent().filter((r) => r.table === "storage:files").map((r) => r.as)).toEqual([A]);
    expect(sent().filter((r) => r.table === "audit_logs").flatMap((r) => r.rows.map((x) => x.user_id))).toEqual([A]);
  });

  it("holds a row with no recorded user: never sent on its own; only the device's one user may claim it by retry", async () => {
    await seedLegacy({ tempId: "legacy-x", auditUser: undefined });
    await seedLegacy({ tempId: "legacy-y", withCompanion: false });
    await offlineDb.sessions.put({ id: "current", user_id: A, access_token: "", refresh_token: "", expires_at: 0, cached_at: "2026-10-02T00:00:00.000Z" });
    await fake.runUpgrade(3);
    expect((await offlineDb.syncQueue.toArray()).map((i) => i.owner_user_id)).toEqual([undefined, undefined]);

    signInAs(A);
    clearSent();
    await processSyncQueue();
    expect(sentMentioning("LEGACY").length).toBe(0);

    // Surfaced to A (the only user this device has recorded) as held, with the reason.
    const shown = await getQueueItems();
    expect(shown.map((i) => [i.temp_id, i.status, i.last_error])).toEqual([
      ["legacy-x", "manual_intervention", UNATTRIBUTED_HELD_MESSAGE],
      ["legacy-y", "manual_intervention", UNATTRIBUTED_HELD_MESSAGE],
    ]);
    expect((await getQueueSummary()).manual).toBe(2);
    // Stored rows are unchanged by being shown.
    expect((await offlineDb.syncQueue.toArray()).map((i) => i.status)).toEqual(["pending", "pending"]);

    // A claims one: it and its audit row become A's, and go out as A, once.
    expect(await retryFailedItem("legacy-x")).toBe(true);
    const claimed = await offlineDb.auditLog.filter((e) => e.entity_id === "legacy-x").first();
    expect([claimed!.owner_user_id, claimed!.user_id, claimed!.queued_for]).toEqual([A, A, A]);
    clearSent();
    await processSyncQueue();
    await processSyncQueue();
    expect(sent().filter((r) => r.table === "client_notes").map((r) => [r.rows[0].id, r.as])).toEqual([["legacy-x", A]]);
    expect(sent().filter((r) => r.table === "audit_logs").flatMap((r) => r.rows.map((x) => [x.entity_id, x.user_id]))).toEqual([["legacy-x", A]]);
    expect((await offlineDb.syncQueue.filter((i) => i.temp_id === "legacy-y").first())!.status).toBe("pending");
  });

  it("on a device that has recorded several users, nobody can see or claim an unattributed row; it stays held", async () => {
    await seedLegacy({ tempId: "legacy-z", auditUser: undefined });
    await offlineDb.sessions.put({ id: "current", user_id: A, access_token: "", refresh_token: "", expires_at: 0, cached_at: "2026-10-02T00:00:00.000Z" });
    await fake.runUpgrade(3);
    signInAs(B);
    await vi.waitFor(async () => expect(await offlineDb.deviceUsers.count()).toBe(2));
    for (const who of [B, A]) {
      signInAs(null);
      signInAs(who);
      expect(await getQueueItems()).toEqual([]);
      expect(await retryFailedItem("legacy-z")).toBe(false);
      clearSent();
      await processSyncQueue();
      expect(sentMentioning("LEGACY").length).toBe(0);
    }
    const [row] = await offlineDb.syncQueue.toArray();
    expect([row.status, row.owner_user_id]).toEqual(["pending", undefined]);
    const [audit] = await offlineDb.auditLog.toArray();
    expect([audit.synced, audit.owner_user_id]).toEqual([false, undefined]);
  });

  it("a session used by a sync counts as a device user, even with no auth event in this tab", async () => {
    await seedLegacy({ tempId: "legacy-w", auditUser: undefined });
    await fake.runUpgrade(3);
    signInAs(A);
    await vi.waitFor(async () => expect(await offlineDb.deviceUsers.count()).toBe(1));
    swapSessionSilently(B); // another tab signed in as B
    await processSyncQueue();
    swapSessionSilently(A);
    expect((await offlineDb.deviceUsers.toArray()).map((u) => u.user_id).sort()).toEqual([A, B]);
    expect(await retryFailedItem("legacy-w")).toBe(false);
  });

  it("attributes a write only from the audit row the old enqueueWrite wrote with it (same temp id in metadata)", async () => {
    await seedLegacy({ tempId: "legacy-v", withCompanion: false });
    await offlineDb.auditLog.add({
      user_id: A, tenant_id: T, action: "something_else", entity_type: "client_notes", entity_id: "legacy-v",
      timestamp: "t", offline: true, synced: false, metadata: {},
    });
    await fake.runUpgrade(3);
    expect((await offlineDb.syncQueue.toArray())[0].owner_user_id).toBeUndefined();
    expect((await offlineDb.auditLog.toArray())[0].owner_user_id).toBe(A);
  });

  it("does not attribute a row whose recorded users disagree", async () => {
    await seedLegacy({ tempId: "legacy-amb", auditUser: A });
    await offlineDb.auditLog.add({
      user_id: B, tenant_id: T, action: "insert_client_notes", entity_type: "client_notes", entity_id: "legacy-amb",
      timestamp: "t", offline: true, synced: false, metadata: { temp_id: "legacy-amb" },
    });
    await fake.runUpgrade(3);
    expect((await offlineDb.syncQueue.toArray())[0].owner_user_id).toBeUndefined();
  });
});

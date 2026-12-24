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
  afterEachGetSession, afterEachSend, clearSent, expireSessionToken, refuseRowsWhere, refuseTable, resetFakeSupabase, sent,
  signInAs, swapSessionSilently,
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

  // getSession() call 1 is the run's identity, call 2 the check before the first send. A switch right after
  // call 2 lands between that check and the request: the request must still go out as the user checked.
  const switchToBAfterTheCheck = () => afterEachGetSession((call) => { if (call === 2) swapSessionSilently(B); });

  it("a write sent right after the check goes out as the user checked, even if B signed in in between", async () => {
    signInAs(A);
    await enqueueWrite({ ...note("a-race", "A-RACE"), userId: A });
    await enqueueWrite({ ...note("a-next", "A-NEXT"), userId: A });
    clearSent();
    switchToBAfterTheCheck();
    await processSyncQueue();
    expect(sent().map((r) => [r.table, r.as, r.pinned])).toEqual([["client_notes", A, true]]);
    expect((await offlineDb.syncQueue.filter((i) => i.status === "pending").toArray()).map((i) => i.temp_id)).toEqual(["a-next"]);
  });

  it("an audit batch sent right after the check goes out as the user checked", async () => {
    signInAs(A);
    await logOfflineAction({ tenant_id: T, action: "a_action", entity_type: "x", entity_id: "e-1", timestamp: "2026-10-01T00:00:00.000Z", offline: true, synced: false });
    clearSent();
    switchToBAfterTheCheck();
    await processSyncQueue();
    expect(sent().map((r) => [r.table, r.as, r.pinned, r.rows.map((x) => x.user_id)])).toEqual([["audit_logs", A, true, [A]]]);
    expect((await offlineDb.auditLog.toArray())[0].synced).toBe(true);
  });

  it("a file uploaded right after the check goes out as the user checked", async () => {
    signInAs(A);
    await cacheFileLocally({ tempId: "a-pic", file: new File(["p"], "a.jpg"), storagePath: `compliance/${T}/s/a-pic.jpg` });
    clearSent();
    switchToBAfterTheCheck();
    await processSyncQueue();
    expect(sent().map((r) => [r.table, r.as, r.pinned])).toEqual([["storage:files", A, true]]);
  });

  it("every replayed request names its session (writes, merges, audit rows and uploads)", async () => {
    signInAs(A);
    await enqueueWrite({ ...note("a-ins", "A-INS"), userId: A });
    await enqueueWrite({ table: "client_shifts", action: "update", tempId: "a-up", tenantId: T, userId: A, payload: { id: "shift-2", notes: "n" } });
    await cacheFileLocally({ tempId: "a-f", file: new File(["p"], "a.jpg"), storagePath: `compliance/${T}/s/a-f.jpg` });
    clearSent();
    await processSyncQueue();
    expect(sent().map((r) => r.kind).sort()).toEqual(["insert", "insert", "update", "upload"]);
    expect(sent().every((r) => r.pinned && r.as === A)).toBe(true);

    await enqueueWrite({ table: "client_notes", action: "update", tempId: "a-m", tenantId: T, userId: A, payload: { id: "note-2", content: "m" } });
    refuseTable("client_notes", { code: "23505", message: "duplicate key" });
    clearSent();
    await processSyncQueue();
    const writes = sent().filter((r) => r.table === "client_notes");
    expect(writes.length).toBe(2); // the write, then the last-write-wins merge
    expect(writes.every((r) => r.pinned && r.as === A)).toBe(true);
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

  it("a check-out waits while its check-in is not synced, instead of updating no row (SEC7a)", async () => {
    signInAs(A);
    await enqueueWrite({ table: "client_attendance", action: "insert", tempId: "att-1", tenantId: T, userId: A,
      payload: { id: "att-1", tenant_id: T, client_id: "client-1", shift_id: "shift-1", check_in: "2026-12-24T09:00:00Z" } });
    await enqueueWrite({ table: "client_attendance", action: "update", tempId: "att-1-out", tenantId: T, userId: A,
      payload: { id: "att-1", check_out: "2026-12-24T11:00:00Z" } });
    refuseRowsWhere("client_attendance", (r) => r.id === "att-1");
    await processSyncQueue();
    const byTemp = async () => Object.fromEntries((await offlineDb.syncQueue.toArray()).map((i) => [i.temp_id, i.status]));
    expect(await byTemp()).toEqual({ "att-1": "failed", "att-1-out": "pending" });
    expect(sent().filter((r) => r.table === "client_attendance").map((r) => r.kind)).toEqual(["insert"]);
    // once the check-in goes through, the check-out follows
    refuseRowsWhere("client_attendance", null);
    await processSyncQueue();
    await processSyncQueue();
    expect(await byTemp()).toEqual({ "att-1": "synced", "att-1-out": "synced" });
    expect(sent().filter((r) => r.table === "client_attendance").map((r) => r.kind)).toEqual(["insert", "insert", "update"]);
  });

  it("an update of a row not queued here is sent as before", async () => {
    signInAs(A);
    await enqueueWrite({ table: "client_attendance", action: "update", tempId: "att-2-out", tenantId: T, userId: A,
      payload: { id: "att-on-server", check_out: "2026-12-24T11:00:00Z" } });
    await processSyncQueue();
    expect((await offlineDb.syncQueue.toArray())[0].status).toBe("synced");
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

  it("a token that expires right after the batch's check: the batch is refused, each row then goes with the fresh token", async () => {
    signInAs(A);
    for (const n of ["1", "2"]) {
      await logOfflineAction({ tenant_id: T, action: "a_action", entity_type: "x", entity_id: `exp-${n}`, timestamp: `2026-10-01T00:00:0${n}.000Z`, offline: true, synced: false });
    }
    clearSent();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    // getSession() call 1 is the run's identity, call 2 the audit batch's check (no queued writes here).
    afterEachGetSession((call) => { if (call === 2) expireSessionToken(A); });
    await processSyncQueue();
    vi.restoreAllMocks();
    expect(sent().filter((r) => r.table === "audit_logs").map((r) => [r.rows.length, r.as])).toEqual([[2, A], [1, A], [1, A]]);
    expect((await offlineDb.auditLog.toArray()).every((e) => e.synced)).toBe(true);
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
    clearSent();
    await processSyncQueue();
    // the refused batch, then one insert per row: each names A's session
    expect(sent().filter((r) => r.table === "audit_logs").map((r) => [r.rows.length, r.as, r.pinned])).toEqual([
      [3, A, true], [1, A, true], [1, A, true], [1, A, true],
    ]);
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
    // The ledger is seeded with every user the device has evidence of: A's audit row and B's cached session.
    expect((await offlineDb.deviceUsers.toArray()).map((u) => u.user_id).sort()).toEqual([A, B]);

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

  it("seeds the ledger with every user a legacy audit row names, so an unattributed row is claimable by nobody", async () => {
    await seedLegacy({ tempId: "legacy-by-a", auditUser: A });
    await seedLegacy({ tempId: "legacy-anon", auditUser: undefined });
    // B is the session cached before the upgrade; A queued on this device too (the audit row above).
    await offlineDb.sessions.put({ id: "current", user_id: B, access_token: "", refresh_token: "", expires_at: 0, cached_at: "2026-10-02T00:00:00.000Z" });
    await fake.runUpgrade(3);
    expect((await offlineDb.deviceUsers.toArray()).map((u) => u.user_id).sort()).toEqual([A, B]);
    for (const who of [B, A]) {
      signInAs(null);
      signInAs(who);
      expect((await getQueueItems()).map((i) => i.temp_id)).toEqual(who === A ? ["legacy-by-a"] : []);
      expect(await retryFailedItem("legacy-anon")).toBe(false);
    }
    expect((await offlineDb.syncQueue.filter((i) => i.temp_id === "legacy-anon").first())!.owner_user_id).toBeUndefined();
  });

  it("a claim takes the whole held change: the rows queued with it, their audit rows and the photo they name", async () => {
    const at = "2026-10-01T00:00:00.000Z";
    const legacy = (temp_id: string, table: string, extra: Partial<SyncQueueItem> = {}, payload: Record<string, unknown> = {}) =>
      offlineDb.syncQueue.add({ temp_id, table, action: "insert", created_at: at, status: "pending", retries: 0, max_retries: 10,
        payload: { tenant_id: T, marker: `LEGACY-${temp_id}`, ...payload }, ...extra });
    await legacy("rec", "shift_compliance_records", {}, { id: "rec" });
    // a member that failed out before v3 (retries used up): the claim starts it again
    await legacy("resp", "shift_compliance_responses", { depends_on: "rec", status: "failed", retries: 10, last_error: "old" },
      { compliance_record_id: "rec", photo_path: `compliance/${T}/s/held.jpg` });
    await legacy("shift", "client_shifts", { depends_on: "rec", action: "update" }, { id: "shift-7", status: "completed" });
    await legacy("other", "client_notes", {}, { id: "other" });
    // B's own row linked to the held record: a claim never takes another user's row
    await legacy("b-linked", "client_notes", { depends_on: "rec", owner_user_id: B }, { id: "b-linked" });
    for (const temp_id of ["rec", "resp", "shift", "other"]) {
      await offlineDb.auditLog.add({ tenant_id: T, action: "legacy", entity_type: "x", entity_id: temp_id, timestamp: at, offline: true, synced: false, metadata: { temp_id } });
    }
    await offlineDb.files.add({ temp_id: "held-file", file_name: "held.jpg", mime_type: "image/jpeg", blob: new Blob(["x"]), size: 1,
      storage_path: `compliance/${T}/s/held.jpg`, uploaded: false, created_at: at });
    await offlineDb.sessions.put({ id: "current", user_id: A, access_token: "", refresh_token: "", expires_at: 0, cached_at: at });
    await fake.runUpgrade(3);

    signInAs(A);
    expect(await retryFailedItem("shift")).toBe(true); // claimed from a dependent: its record and sibling come too
    const owners = Object.fromEntries((await offlineDb.syncQueue.toArray()).map((i) => [i.temp_id, i.owner_user_id ?? null]));
    expect(owners).toEqual({ rec: A, resp: A, shift: A, other: null, "b-linked": B });
    const resp = await offlineDb.syncQueue.filter((i) => i.temp_id === "resp").first();
    expect([resp!.status, resp!.retries, resp!.last_error]).toEqual(["pending", 0, undefined]);
    const auditOwners = Object.fromEntries((await offlineDb.auditLog.toArray()).map((e) => [e.entity_id, [e.owner_user_id ?? null, e.queued_for ?? null]]));
    expect(auditOwners).toEqual({ rec: [A, A], resp: [A, A], shift: [A, A], other: [null, null] });
    const [file] = await offlineDb.files.toArray();
    expect([file.owner_user_id, file.queued_for]).toEqual([A, A]);

    clearSent();
    await processSyncQueue();
    await processSyncQueue();
    const order = sent().map((r) => r.table);
    expect(order.filter((t) => t !== "audit_logs")).toEqual(["shift_compliance_records", "shift_compliance_responses", "client_shifts", "storage:files"]);
    expect(sent().every((r) => r.as === A)).toBe(true);
    expect(sentMentioning("LEGACY-other").length).toBe(0);
    expect(sentMentioning("LEGACY-b-linked").length).toBe(0);
    expect(sent().filter((r) => r.table === "audit_logs").flatMap((r) => r.rows.map((x) => x.entity_id)).sort()).toEqual(["rec", "resp", "shift"]);
  });

  it("a held row that is no longer open (already sent before v3) cannot be claimed back into the queue", async () => {
    await seedLegacy({ tempId: "legacy-sent", auditUser: undefined });
    const [row] = await offlineDb.syncQueue.toArray();
    await offlineDb.syncQueue.update(row.id!, { status: "synced", server_id: "srv-old" });
    await offlineDb.sessions.put({ id: "current", user_id: A, access_token: "", refresh_token: "", expires_at: 0, cached_at: "2026-10-02T00:00:00.000Z" });
    await fake.runUpgrade(3);
    signInAs(A);
    expect(await retryFailedItem("legacy-sent")).toBe(false);
    expect((await offlineDb.syncQueue.toArray())[0].status).toBe("synced");
    clearSent();
    await processSyncQueue();
    expect(sentMentioning("LEGACY").length).toBe(0);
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

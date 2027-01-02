import { offlineDb, type SyncQueueItem, type OfflineAuditEntry } from "./db";
import { supabase } from "@/integrations/supabase/client";
import { dbUntyped } from "@/integrations/supabase/db";
import type { Json } from "@/integrations/supabase/types";
import { refreshOnlineSession } from "./auth-cache";
import { asSession, getSessionIdentity, recordDeviceUser, startOwnerTracking } from "./owner";

/** The token to send the next replayed request with, or null when the stored session is no longer this user's. */
type OwnToken = () => Promise<string | null>;
const AUTH = "Authorization";

let isSyncing = false;
let syncInterval: ReturnType<typeof setInterval> | null = null;
let lastSyncAt: string | null = null;

const CHUNK_SIZE = 50;
const COMPLIANCE_TABLES = new Set(["client_shifts", "shift_compliance_records", "shift_compliance_responses", "compliance_escalations"]);

export function getLastSyncAt(): string | null {
  return lastSyncAt;
}

/**
 * Detect cycles in dependency graph. Returns temp_ids that are part of a cycle.
 */
function detectCycles(items: SyncQueueItem[]): Set<string> {
  const depMap = new Map<string, string>();
  for (const item of items) {
    if (item.depends_on) depMap.set(item.temp_id, item.depends_on);
  }

  const cycleIds = new Set<string>();
  for (const startId of depMap.keys()) {
    const visited = new Set<string>();
    let current: string | undefined = startId;
    while (current && depMap.has(current)) {
      if (visited.has(current)) {
        // Found a cycle — mark all visited nodes
        visited.forEach(id => cycleIds.add(id));
        break;
      }
      visited.add(current);
      current = depMap.get(current);
    }
  }
  return cycleIds;
}

/** The fields of a supabase-js / PostgREST error (or a thrown Error) the engine looks at. */
function errorInfo(err: unknown): { code?: string; status?: number; message?: string } {
  if (err && typeof err === "object") {
    const e = err as { code?: unknown; status?: unknown; message?: unknown };
    return {
      code: typeof e.code === "string" ? e.code : undefined,
      status: typeof e.status === "number" ? e.status : undefined,
      message: typeof e.message === "string" ? e.message : undefined,
    };
  }
  return { message: typeof err === "string" ? err : undefined };
}

const isOpen = (item: SyncQueueItem) =>
  (item.status === "pending" || item.status === "failed") && item.retries < item.max_retries;

/** This user's pending / failed rows (an index read on [owner_user_id+status]). */
const ownOpenRows = (uid: string) =>
  offlineDb.syncQueue.where("[owner_user_id+status]").anyOf([[uid, "pending"], [uid, "failed"]]).toArray();

/**
 * Process the sync queue in dependency order with deadlock detection and chunking.
 *
 * Only the rows of the user whose session the requests carry are replayed (task #12 G4): syncQueue writes,
 * offline audit rows and cached files whose owner_user_id is that user. Everyone else's rows on this device are
 * left exactly as they are, still queued for their owner. The session's user is re-checked before every send,
 * and the run stops if it changed (another tab signed in as someone else); each send carries the token of the
 * session just checked, so it cannot go out as a user who signed in after the check.
 */
export async function processSyncQueue(): Promise<{ synced: number; failed: number }> {
  if (isSyncing || !navigator.onLine) return { synced: 0, failed: 0 };
  isSyncing = true;

  let syncedCount = 0;
  let failedCount = 0;

  try {
    // Force token refresh before syncing
    await refreshOnlineSession();

    const uid = (await getSessionIdentity())?.uid;
    if (!uid) return { synced: 0, failed: 0 };
    await recordDeviceUser(uid).catch(() => { /* the ledger is best-effort */ });
    const ownToken: OwnToken = async () => {
      const now = await getSessionIdentity();
      return now?.uid === uid ? now.token : null;
    };

    const mine = (await ownOpenRows(uid)).filter(isOpen);

    // Detect deadlocks
    const cycleIds = detectCycles(mine);
    for (const item of mine) {
      if (item.id !== undefined && cycleIds.has(item.temp_id)) {
        // Mark cycle items as manual_intervention
        await offlineDb.syncQueue.update(item.id, {
          status: "manual_intervention",
          last_error: "Dependency cycle detected — requires manual intervention",
        });
      }
    }

    // Re-fetch after marking cycles
    const processable = (await ownOpenRows(uid))
      .filter(isOpen)
      .sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0));

    // Build status map (every row: a dependency on a row that is not synced, whoever's, waits)
    const statusMap = new Map<string, string>();
    const allCurrent = await offlineDb.syncQueue.toArray();
    allCurrent.forEach(item => statusMap.set(item.temp_id, item.status));

    // Process in chunks
    const chunk = processable.slice(0, CHUNK_SIZE);

    for (const item of chunk) {
      // Check dependency. An update also waits for its own row's queued insert: a check-out sent after its check-in was
      // refused would otherwise update no row, raise no error and be marked synced, and the check-out would be lost.
      const dependsOn = item.depends_on
        ?? (item.action === "update" && typeof item.payload.id === "string" ? item.payload.id : undefined);
      if (dependsOn) {
        const depStatus = statusMap.get(dependsOn);
        if (depStatus && depStatus !== "synced") {
          continue;
        }
      }

      const token = await ownToken();
      if (item.id === undefined || !token) break;
      const key = item.id;

      await offlineDb.syncQueue.update(key, { status: "syncing" });

      try {
        const serverId = await syncItem(item, token);
        await offlineDb.syncQueue.update(key, {
          status: "synced",
          server_id: serverId,
          synced_at: new Date().toISOString(),
        });
        statusMap.set(item.temp_id, "synced");
        syncedCount++;
      } catch (err: unknown) {
        const e = errorInfo(err);
        const isConflict = e.code === "23505" || e.status === 409;

        // The server may have committed an insert before its response was lost. On the next attempt the stable,
        // client-generated id produces 23505/409. Read that id back with the same pinned session and accept it only
        // when every sent field matches. A missing, unreadable or different row keeps the normal conflict/failure path.
        if (isConflict && item.action === "insert") {
          const serverId = await committedInsertId(item, token);
          if (serverId) {
            await offlineDb.syncQueue.update(key, {
              status: "synced",
              server_id: serverId,
              synced_at: new Date().toISOString(),
            });
            statusMap.set(item.temp_id, "synced");
            syncedCount++;
            continue;
          }
        }

        if (isConflict && COMPLIANCE_TABLES.has(item.table)) {
          // Compliance-critical conflict — flag for user resolution
          await offlineDb.syncQueue.update(key, {
            status: "conflict",
            retries: (item.retries || 0) + 1,
            last_error: `Compliance conflict: ${e.message || "Data changed on server"}`,
          });
        } else if (isConflict) {
          // Non-critical conflict — last-write-wins auto-merge
          try {
            const merged = await autoMerge(item, token);
            if (merged) {
              await offlineDb.syncQueue.update(key, {
                status: "synced",
                synced_at: new Date().toISOString(),
              });
              statusMap.set(item.temp_id, "synced");
              syncedCount++;
              continue;
            }
          } catch { /* fall through to failed */ }
          await offlineDb.syncQueue.update(key, {
            status: "failed",
            retries: (item.retries || 0) + 1,
            last_error: e.message || "Unknown error",
          });
        } else {
          await offlineDb.syncQueue.update(key, {
            status: "failed",
            retries: (item.retries || 0) + 1,
            last_error: e.message || "Unknown error",
          });
        }
        statusMap.set(item.temp_id, "failed");
        failedCount++;
      }
    }

    // Sync offline audit logs — fail-safe: never drop
    await syncAuditLogs(uid, ownToken);

    // Sync offline files
    await syncPendingFiles(uid, ownToken);

    lastSyncAt = new Date().toISOString();
  } finally {
    isSyncing = false;
  }

  return { synced: syncedCount, failed: failedCount };
}

/**
 * Auto-merge for non-critical fields (last-write-wins).
 */
async function autoMerge(item: SyncQueueItem, token: string): Promise<boolean> {
  if (item.action !== "update" || !item.payload.id) return false;

  const payload = { ...item.payload };
  const id = payload.id;
  delete payload.id;
  delete payload._offline;
  delete payload._temp_id;

  // Force update with our values (last-write-wins)
  const { error } = await dbUntyped
    .from(item.table)
    .update(payload)
    .setHeader(AUTH, asSession(token)[AUTH])
    .eq("id", id);
  return !error;
}

/** Build exactly the JSON object an item sends, including same-owner dependency resolution. */
async function payloadForServer(item: SyncQueueItem): Promise<Record<string, unknown>> {
  const payload = { ...item.payload };

  // Replace temp references with server IDs (only from the same owner's synced row)
  if (item.depends_on) {
    const depItem = await offlineDb.syncQueue.where("temp_id").equals(item.depends_on).first();
    if (depItem?.server_id && depItem.owner_user_id === item.owner_user_id) {
      for (const key of Object.keys(payload)) {
        if (payload[key] === item.depends_on) {
          payload[key] = depItem.server_id;
        }
      }
    }
  }

  delete payload._offline;
  delete payload._temp_id;
  return payload;
}

/** JSON.stringify with object keys ordered recursively; undefined is omitted as it is in the HTTP request body. */
function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, current) => {
    if (!current || typeof current !== "object" || Array.isArray(current)) return current;
    return Object.fromEntries(Object.keys(current).sort().map((key) => [key, current[key]]));
  });
}

/**
 * Return the id of an insert that was actually committed by an earlier attempt, but only when the visible row is
 * exactly the change still queued. RLS scopes this read; a conflicting id containing other data is not success.
 */
async function committedInsertId(item: SyncQueueItem, token: string): Promise<string | null> {
  const id = item.payload.id;
  if (item.action !== "insert" || typeof id !== "string" || !id) return null;
  try {
    const payload = await payloadForServer(item);
    const { data, error } = await dbUntyped
      .from(item.table)
      .select("*")
      .setHeader(AUTH, asSession(token)[AUTH])
      .eq("id", id)
      .maybeSingle();
    if (error || !data) return null;
    const matches = Object.entries(payload).every(([key, value]) => canonicalJson(data[key]) === canonicalJson(value));
    return matches ? id : null;
  } catch {
    return null;
  }
}

/** Send one queued write, as the session `token` belongs to. A refused request throws (it used to be marked synced and lost). */
async function syncItem(item: SyncQueueItem, token: string): Promise<string | undefined> {
  const payload = await payloadForServer(item);

  if (item.action === "insert") {
    const { data, error } = await dbUntyped
      .from(item.table)
      .insert(payload)
      .setHeader(AUTH, asSession(token)[AUTH])
      .select()
      .single();
    if (error) throw error;
    return data?.id;
  } else if (item.action === "update") {
    const id = payload.id;
    delete payload.id;
    const { error } = await dbUntyped
      .from(item.table)
      .update(payload)
      .setHeader(AUTH, asSession(token)[AUTH])
      .eq("id", id);
    if (error) throw error;
    return typeof id === "string" ? id : undefined;
  } else if (item.action === "rpc") {
    // A queued server call (SEC9: complete_shift). Only functions on this list run from the queue.
    if (!QUEUEABLE_RPCS.has(item.table)) throw new Error(`Queued call to ${item.table} is not allowed`);
    const { error } = await dbUntyped
      .rpc(item.table, payload)
      .setHeader(AUTH, asSession(token)[AUTH]);
    if (error) throw error;
    return undefined;
  }
}

/** Server functions a queued item may call. */
const QUEUEABLE_RPCS = new Set(["complete_shift"]);

const byAttemptsThen = <T>(attempts: (x: T) => number, at: (x: T) => string) => (a: T, b: T) =>
  attempts(a) - attempts(b) || (at(a) < at(b) ? -1 : at(a) > at(b) ? 1 : 0);

/**
 * Audit log fail-safe: keep retrying indefinitely, never drop audit entries.
 * Only this user's rows, each sent with user_id = this user (= auth.uid() of the request). If the batch is
 * refused, rows are sent one by one so one refused row cannot hold the rest back; a refused row stays queued
 * and moves behind the others.
 */
async function syncAuditLogs(uid: string, ownToken: OwnToken) {
  const unsynced = (await offlineDb.auditLog.where("queued_for").equals(uid).toArray())
    .sort(byAttemptsThen<OfflineAuditEntry>(l => l.sync_attempts ?? 0, l => l.timestamp));
  const unsyncedLogs = unsynced.slice(0, CHUNK_SIZE);
  if (unsyncedLogs.length === 0) return;

  const toRow = (log: OfflineAuditEntry) => ({
    tenant_id: log.tenant_id!,
    user_id: uid,
    action: log.action,
    entity_type: log.entity_type,
    entity_id: log.entity_id || null,
    created_at: log.timestamp,
    new_data: { offline: true, device_info: log.device_info, ...log.metadata } as Json,
  });
  // A row without a tenant can never be inserted (the insert policy needs the caller's tenant): as before,
  // it is marked done without being sent.
  const sendable = unsyncedLogs.filter(log => log.tenant_id);
  const markSynced = async (logs: OfflineAuditEntry[]) => {
    const ids = logs.map(l => l.id!).filter(id => id !== undefined);
    if (ids.length) await offlineDb.auditLog.where("id").anyOf(ids).modify({ synced: true, queued_for: undefined });
  };

  const token = await ownToken();
  if (!token) return;
  if (sendable.length > 0) {
    const { error } = await supabase.from("audit_logs").insert(sendable.map(toRow)).setHeader(AUTH, asSession(token)[AUTH]);
    if (error) {
      console.warn("[SyncEngine] Audit log sync failed, retrying row by row:", error.message);
      for (const log of sendable) {
        const rowToken = await ownToken();
        if (!rowToken) return;
        const { error: rowError } = await supabase.from("audit_logs").insert(toRow(log)).setHeader(AUTH, asSession(rowToken)[AUTH]);
        if (rowError) {
          await offlineDb.auditLog.update(log.id!, { sync_attempts: (log.sync_attempts ?? 0) + 1, last_error: rowError.message });
        } else {
          await markSynced([log]);
        }
      }
      await markSynced(unsyncedLogs.filter(log => !log.tenant_id));
      return;
    }
  }

  await markSynced(unsyncedLogs);
}

/** Upload this user's cached files (never another user's: the upload would be made as this user). */
async function syncPendingFiles(uid: string, ownToken: OwnToken) {
  const files = (await offlineDb.files.where("queued_for").equals(uid).toArray())
    .sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0))
    .slice(0, 10);
  for (const file of files) {
    if (!file.storage_path) continue;
    const token = await ownToken();
    if (!token) return;
    try {
      await offlineDb.files.where("id").equals(file.id!).modify({ upload_progress: 10 });

      const { error } = await supabase.storage.from("files").upload(file.storage_path, file.blob, {
        contentType: file.mime_type,
        headers: asSession(token),
      });
      if (error && !error.message.includes("already exists")) throw error;

      await offlineDb.files.where("id").equals(file.id!).modify({ uploaded: true, upload_progress: 100, queued_for: undefined });
    } catch {
      await offlineDb.files.where("id").equals(file.id!).modify({ upload_progress: 0 });
      // Will retry next cycle
    }
  }
}

/**
 * Start periodic sync polling.
 *
 * Page-Visibility aware: when the tab is hidden the interval is
 * cleared so we don't burn battery / waste connections polling for
 * users who aren't looking. Resumes on visibility change -> visible
 * or when the network comes back online.
 */
export function startSyncEngine() {
  startOwnerTracking();
  if (syncInterval) return;

  const runOnce = () => {
    if (navigator.onLine && document.visibilityState === "visible") {
      processSyncQueue();
    }
  };

  const tick = () => {
    if (document.visibilityState !== "visible") {
      if (syncInterval) {
        clearInterval(syncInterval);
        syncInterval = null;
      }
      return;
    }
    runOnce();
  };

  const start = () => {
    if (syncInterval) return;
    runOnce();
    syncInterval = setInterval(tick, 30_000);
  };

  start();

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      start();
    } else if (syncInterval) {
      clearInterval(syncInterval);
      syncInterval = null;
    }
  });

  window.addEventListener("online", () => {
    processSyncQueue();
    start();
  });
}

export function stopSyncEngine() {
  if (syncInterval) {
    clearInterval(syncInterval);
    syncInterval = null;
  }
}

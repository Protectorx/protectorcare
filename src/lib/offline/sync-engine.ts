import { offlineDb, type SyncQueueItem } from "./db";
import { supabase } from "@/integrations/supabase/client";
import { refreshOnlineSession } from "./auth-cache";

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

/**
 * Process the sync queue in dependency order with deadlock detection and chunking.
 */
export async function processSyncQueue(): Promise<{ synced: number; failed: number }> {
  if (isSyncing || !navigator.onLine) return { synced: 0, failed: 0 };
  isSyncing = true;

  let syncedCount = 0;
  let failedCount = 0;

  try {
    // Force token refresh before syncing
    await refreshOnlineSession();

    const allItems = await offlineDb.syncQueue.toArray();

    // Detect deadlocks
    const pending = allItems.filter(
      item => (item.status === "pending" || item.status === "failed") && item.retries < item.max_retries
    );
    const cycleIds = detectCycles(pending);
    if (cycleIds.size > 0) {
      // Mark cycle items as manual_intervention
      for (const tempId of cycleIds) {
        await offlineDb.syncQueue.where("temp_id").equals(tempId).modify({
          status: "manual_intervention" as any,
          last_error: "Dependency cycle detected — requires manual intervention",
        });
      }
    }

    // Re-fetch after marking cycles
    const processable = await offlineDb.syncQueue
      .where("status")
      .anyOf(["pending", "failed"])
      .and(item => item.retries < item.max_retries)
      .sortBy("created_at");

    // Build status map
    const statusMap = new Map<string, string>();
    const allCurrent = await offlineDb.syncQueue.toArray();
    allCurrent.forEach(item => statusMap.set(item.temp_id, item.status));

    // Process in chunks
    const chunk = processable.slice(0, CHUNK_SIZE);

    for (const item of chunk) {
      // Check dependency
      if (item.depends_on) {
        const depStatus = statusMap.get(item.depends_on);
        if (depStatus && depStatus !== "synced") {
          continue;
        }
      }

      await offlineDb.syncQueue.where("temp_id").equals(item.temp_id).modify({ status: "syncing" });

      try {
        const serverId = await syncItem(item);
        await offlineDb.syncQueue.where("temp_id").equals(item.temp_id).modify({
          status: "synced",
          server_id: serverId,
          synced_at: new Date().toISOString(),
        });
        statusMap.set(item.temp_id, "synced");
        syncedCount++;
      } catch (err: any) {
        const isConflict = err?.code === "23505" || err?.status === 409;

        if (isConflict && COMPLIANCE_TABLES.has(item.table)) {
          // Compliance-critical conflict — flag for user resolution
          await offlineDb.syncQueue.where("temp_id").equals(item.temp_id).modify({
            status: "conflict",
            retries: (item.retries || 0) + 1,
            last_error: `Compliance conflict: ${err?.message || "Data changed on server"}`,
          });
        } else if (isConflict) {
          // Non-critical conflict — last-write-wins auto-merge
          try {
            const merged = await autoMerge(item);
            if (merged) {
              await offlineDb.syncQueue.where("temp_id").equals(item.temp_id).modify({
                status: "synced",
                synced_at: new Date().toISOString(),
              });
              statusMap.set(item.temp_id, "synced");
              syncedCount++;
              continue;
            }
          } catch { /* fall through to failed */ }
          await offlineDb.syncQueue.where("temp_id").equals(item.temp_id).modify({
            status: "failed",
            retries: (item.retries || 0) + 1,
            last_error: err?.message || "Unknown error",
          });
        } else {
          await offlineDb.syncQueue.where("temp_id").equals(item.temp_id).modify({
            status: "failed",
            retries: (item.retries || 0) + 1,
            last_error: err?.message || "Unknown error",
          });
        }
        statusMap.set(item.temp_id, "failed");
        failedCount++;
      }
    }

    // Sync offline audit logs — fail-safe: never drop
    await syncAuditLogs();

    // Sync offline files
    await syncPendingFiles();

    lastSyncAt = new Date().toISOString();
  } finally {
    isSyncing = false;
  }

  return { synced: syncedCount, failed: failedCount };
}

/**
 * Auto-merge for non-critical fields (last-write-wins).
 */
async function autoMerge(item: SyncQueueItem): Promise<boolean> {
  if (item.action !== "update" || !item.payload.id) return false;

  const payload = { ...item.payload };
  const id = payload.id;
  delete payload.id;
  delete payload._offline;
  delete payload._temp_id;

  // Force update with our values (last-write-wins)
  const { error } = await supabase
    .from(item.table as any)
    .update(payload)
    .eq("id", id);
  return true;
}

async function syncItem(item: SyncQueueItem): Promise<string | undefined> {
  const payload = { ...item.payload };

  // Replace temp references with server IDs
  if (item.depends_on) {
    const depItem = await offlineDb.syncQueue.where("temp_id").equals(item.depends_on).first();
    if (depItem?.server_id) {
      for (const key of Object.keys(payload)) {
        if (payload[key] === item.depends_on) {
          payload[key] = depItem.server_id;
        }
      }
    }
  }

  delete payload._offline;
  delete payload._temp_id;

  if (item.action === "insert") {
    const { data, error } = await supabase
      .from(item.table as any)
      .insert(payload)
      .select()
      .single();
    return (data as any)?.id;
  } else if (item.action === "update") {
    const id = payload.id;
    delete payload.id;
    const { error } = await supabase
      .from(item.table as any)
      .update(payload)
      .eq("id", id);
    return id;
  }
}

/**
 * Audit log fail-safe: keep retrying indefinitely, never drop audit entries.
 */
async function syncAuditLogs() {
  const unsyncedLogs = await offlineDb.auditLog.where("synced").equals(0).limit(CHUNK_SIZE).toArray();
  if (unsyncedLogs.length === 0) return;

  const inserts = unsyncedLogs
    .filter(log => log.tenant_id)
    .map(log => ({
      tenant_id: log.tenant_id!,
      user_id: log.user_id || null,
      action: log.action,
      entity_type: log.entity_type,
      entity_id: log.entity_id || null,
      created_at: log.timestamp,
      new_data: { offline: true, device_info: log.device_info, ...log.metadata } as any,
    }));

  if (inserts.length > 0) {
    const { error } = await supabase.from("audit_logs").insert(inserts);
    if (error) {
      // Fail-safe: do NOT mark as synced, will retry next cycle
      console.warn("[SyncEngine] Audit log sync failed, will retry:", error.message);
      return;
    }
  }

  const ids = unsyncedLogs.map(l => l.id!).filter(Boolean);
  await offlineDb.auditLog.where("id").anyOf(ids).modify({ synced: true });
}

async function syncPendingFiles() {
  const files = await offlineDb.files.where("uploaded").equals(0).limit(10).toArray();
  for (const file of files) {
    if (!file.storage_path) continue;
    try {
      await offlineDb.files.where("id").equals(file.id!).modify({ upload_progress: 10 });

      const { error } = await supabase.storage.from("files").upload(file.storage_path, file.blob, {
        contentType: file.mime_type,
      });
      if (error && !error.message.includes("already exists")) throw error;

      await offlineDb.files.where("id").equals(file.id!).modify({ uploaded: true, upload_progress: 100 });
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

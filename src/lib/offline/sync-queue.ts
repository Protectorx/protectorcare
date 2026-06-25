import { offlineDb, type SyncQueueItem, type OfflineAuditEntry } from "./db";

/**
 * Enqueue a write operation for offline-first processing.
 */
export async function enqueueWrite(params: {
  table: string;
  action: "insert" | "update";
  payload: Record<string, any>;
  tempId: string;
  dependsOn?: string;
  userId?: string;
  tenantId?: string;
  shiftId?: string;
}): Promise<string> {
  const item: SyncQueueItem = {
    temp_id: params.tempId,
    table: params.table,
    action: params.action,
    payload: params.payload,
    created_at: new Date().toISOString(),
    status: "pending",
    retries: 0,
    max_retries: 10,
    depends_on: params.dependsOn,
  };

  await offlineDb.syncQueue.add(item);

  await logOfflineAction({
    user_id: params.userId,
    tenant_id: params.tenantId,
    shift_id: params.shiftId,
    action: `${params.action}_${params.table}`,
    entity_type: params.table,
    entity_id: params.tempId,
    timestamp: item.created_at,
    offline: !navigator.onLine,
    synced: false,
    device_info: navigator.userAgent,
    metadata: { temp_id: params.tempId, depends_on: params.dependsOn },
  });

  return params.tempId;
}

export async function logOfflineAction(entry: Omit<OfflineAuditEntry, "id">) {
  await offlineDb.auditLog.add(entry as OfflineAuditEntry);
}

export async function getPendingCount(): Promise<number> {
  return offlineDb.syncQueue.where("status").anyOf(["pending", "syncing"]).count();
}

export async function getFailedCount(): Promise<number> {
  return offlineDb.syncQueue.where("status").equals("failed").count();
}

export async function getManualInterventionCount(): Promise<number> {
  return offlineDb.syncQueue.where("status").equals("manual_intervention").count();
}

export async function getPendingItems(): Promise<SyncQueueItem[]> {
  return offlineDb.syncQueue.where("status").equals("pending").sortBy("created_at");
}

export async function getQueueSummary() {
  const [pending, syncing, failed, synced, conflict, manual] = await Promise.all([
    offlineDb.syncQueue.where("status").equals("pending").count(),
    offlineDb.syncQueue.where("status").equals("syncing").count(),
    offlineDb.syncQueue.where("status").equals("failed").count(),
    offlineDb.syncQueue.where("status").equals("synced").count(),
    offlineDb.syncQueue.where("status").equals("conflict").count(),
    offlineDb.syncQueue.where("status").equals("manual_intervention").count(),
  ]);
  return { pending, syncing, failed, synced, conflict, manual, total: pending + syncing + failed + conflict + manual };
}

export async function getQueueItems(): Promise<SyncQueueItem[]> {
  return offlineDb.syncQueue
    .where("status")
    .anyOf(["pending", "syncing", "failed", "conflict", "manual_intervention"])
    .sortBy("created_at");
}

export async function retryFailedItem(tempId: string) {
  await offlineDb.syncQueue.where("temp_id").equals(tempId).modify({
    status: "pending",
    retries: 0,
    last_error: undefined,
  });
}

export async function hasShiftPendingCompletion(shiftId: string): Promise<boolean> {
  const items = await offlineDb.syncQueue
    .where("table")
    .equals("client_shifts")
    .and(item => item.status !== "synced" && item.payload?.id === shiftId && item.payload?.status === "completed")
    .count();
  return items > 0;
}

export async function resolveServerId(tempId: string): Promise<string | undefined> {
  const item = await offlineDb.syncQueue.where("temp_id").equals(tempId).first();
  return item?.server_id;
}

/**
 * Resolve a conflict by choosing local or server version.
 */
export async function resolveConflict(tempId: string, resolution: "keep_local" | "keep_server" | "escalate") {
  if (resolution === "keep_server") {
    // Discard local change
    await offlineDb.syncQueue.where("temp_id").equals(tempId).modify({
      status: "synced",
      last_error: "Resolved: kept server version",
      synced_at: new Date().toISOString(),
    });
  } else if (resolution === "keep_local") {
    // Retry with force
    await offlineDb.syncQueue.where("temp_id").equals(tempId).modify({
      status: "pending",
      retries: 0,
      last_error: undefined,
    });
  } else {
    // Mark as manual intervention for coordinator
    await offlineDb.syncQueue.where("temp_id").equals(tempId).modify({
      status: "manual_intervention",
      last_error: "Escalated to coordinator for resolution",
    });
  }
}

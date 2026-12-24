import { offlineDb, type SyncQueueItem, type OfflineAuditEntry, type QueuedPayload, type SyncStatus } from "./db";
import { getSignedInUserId, mayClaimUnattributed, resolveQueueOwner, QueueOwnerError, UNATTRIBUTED_HELD_MESSAGE } from "./owner";

/*
 * Every queued row records its owner (owner.ts). The read and housekeeping helpers below act only on the
 * signed-in user's own rows: another login's queued work on this device is neither shown, retried, resolved
 * nor dropped here. hasShiftPendingCompletion is the one device-wide check (it stops a second completion of a
 * shift whose completion is already queued on this device, whoever queued it).
 */

const OPEN_STATUSES: SyncStatus[] = ["pending", "syncing", "failed", "conflict", "manual_intervention"];
const OWNER_STATUS = "[owner_user_id+status]";

/**
 * Enqueue a write operation for offline-first processing. The row and its audit entry are recorded as the
 * signed-in user's; it refuses (throws) when nobody is signed in or `userId` names someone else.
 */
export async function enqueueWrite(params: {
  table: string;
  action: "insert" | "update" | "rpc";
  payload: QueuedPayload;
  tempId: string;
  dependsOn?: string;
  userId?: string;
  tenantId?: string;
  shiftId?: string;
}): Promise<string> {
  const owner = await resolveQueueOwner(params.userId);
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
    owner_user_id: owner,
  };

  await offlineDb.syncQueue.add(item);

  await addAuditEntry(owner, {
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

type AuditEntryInput = Omit<OfflineAuditEntry, "id" | "owner_user_id" | "user_id" | "queued_for">;

async function addAuditEntry(owner: string, entry: AuditEntryInput) {
  await offlineDb.auditLog.add({ ...entry, user_id: owner, owner_user_id: owner, ...(entry.synced ? {} : { queued_for: owner }) });
}

/** Queue an offline audit row as the signed-in user's (`user_id`, if given, must be that user). */
export async function logOfflineAction(entry: Omit<OfflineAuditEntry, "id" | "owner_user_id" | "queued_for">) {
  const owner = await resolveQueueOwner(entry.user_id);
  const { user_id: _ignored, ...rest } = entry;
  await addAuditEntry(owner, rest);
}

/** The signed-in user's own items in these statuses (an index read: synced history is never loaded). */
async function ownItems(uid: string, statuses: SyncStatus[]): Promise<SyncQueueItem[]> {
  return offlineDb.syncQueue.where(OWNER_STATUS).anyOf(statuses.map((s) => [uid, s])).toArray();
}

async function ownCount(uid: string, status: SyncStatus): Promise<number> {
  return offlineDb.syncQueue.where(OWNER_STATUS).equals([uid, status]).count();
}

/** Held owner-less (pre-v3, unattributed) open items, shown as needing review; only to a user who may claim them. */
async function heldItems(uid: string): Promise<SyncQueueItem[]> {
  if (!(await mayClaimUnattributed(uid))) return [];
  return (await offlineDb.syncQueue.where("status").anyOf(OPEN_STATUSES).filter((i) => !i.owner_user_id).toArray())
    .map((i) => ({ ...i, status: "manual_intervention" as const, last_error: UNATTRIBUTED_HELD_MESSAGE }));
}

const byCreatedAt = (a: SyncQueueItem, b: SyncQueueItem) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0);

export async function getPendingCount(): Promise<number> {
  const uid = await getSignedInUserId();
  if (!uid) return 0;
  return (await ownCount(uid, "pending")) + (await ownCount(uid, "syncing"));
}

export async function getFailedCount(): Promise<number> {
  const uid = await getSignedInUserId();
  return uid ? ownCount(uid, "failed") : 0;
}

export async function getManualInterventionCount(): Promise<number> {
  const uid = await getSignedInUserId();
  if (!uid) return 0;
  return (await ownCount(uid, "manual_intervention")) + (await heldItems(uid)).length;
}

export async function getPendingItems(): Promise<SyncQueueItem[]> {
  const uid = await getSignedInUserId();
  return uid ? (await ownItems(uid, ["pending"])).sort(byCreatedAt) : [];
}

export async function getQueueSummary() {
  const uid = await getSignedInUserId();
  if (!uid) return { pending: 0, syncing: 0, failed: 0, synced: 0, conflict: 0, manual: 0, total: 0 };
  const [pending, syncing, failed, synced, conflict, ownManual, held] = await Promise.all([
    ownCount(uid, "pending"),
    ownCount(uid, "syncing"),
    ownCount(uid, "failed"),
    ownCount(uid, "synced"),
    ownCount(uid, "conflict"),
    ownCount(uid, "manual_intervention"),
    heldItems(uid),
  ]);
  const manual = ownManual + held.length;
  return { pending, syncing, failed, synced, conflict, manual, total: pending + syncing + failed + conflict + manual };
}

export async function getQueueItems(): Promise<SyncQueueItem[]> {
  const uid = await getSignedInUserId();
  return uid ? queueItemsOf(uid) : [];
}

/**
 * `uid`'s open items (optionally only those writing to `table`), plus the held owner-less items when `uid` is
 * the one user who may claim them: what getQueueItems shows that user. own-data.ts ownQueuedWrites reads the
 * queue through this for a screen's user.
 */
export async function queueItemsOf(uid: string, table?: string): Promise<SyncQueueItem[]> {
  const items = [...(await ownItems(uid, OPEN_STATUSES)), ...(await heldItems(uid))];
  return (table === undefined ? items : items.filter((i) => i.table === table)).sort(byCreatedAt);
}

/**
 * The held owner-less open items queued together with `start`: those linked to it through depends_on, either
 * way and transitively (one offline shift completion is a compliance record and the rows that depend on it).
 */
async function unattributedGroup(start: SyncQueueItem): Promise<SyncQueueItem[]> {
  const held = await offlineDb.syncQueue.where("status").anyOf(OPEN_STATUSES).filter((i) => !i.owner_user_id).toArray();
  const group = new Map<string, SyncQueueItem>([[start.temp_id, start]]);
  const todo = [start];
  while (todo.length > 0) {
    const cur = todo.pop()!;
    for (const i of held) {
      if (group.has(i.temp_id)) continue;
      if (i.depends_on === cur.temp_id || cur.depends_on === i.temp_id) {
        group.set(i.temp_id, i);
        todo.push(i);
      }
    }
  }
  return [...group.values()];
}

/**
 * Retry one of the signed-in user's items. On a held owner-less item (shown only to the device's one recorded
 * user) this is the explicit claim: the item and the held items queued with it (unattributedGroup), their audit
 * entries and the cached photos they name become that user's, in one transaction, and are sent as theirs.
 * Returns false, changing nothing, for another user's item, a held item that is no longer open, or when nobody
 * is signed in.
 */
export async function retryFailedItem(tempId: string): Promise<boolean> {
  const uid = await getSignedInUserId();
  if (!uid) return false;
  const item = await offlineDb.syncQueue.where("temp_id").equals(tempId).first();
  if (!item?.id) return false;
  if (item.owner_user_id === uid) {
    await offlineDb.syncQueue.update(item.id, { status: "pending", retries: 0, last_error: undefined });
    return true;
  }
  if (item.owner_user_id || !OPEN_STATUSES.includes(item.status) || !(await mayClaimUnattributed(uid))) return false;

  const group = await unattributedGroup(item);
  const tempIds = new Set(group.map((i) => i.temp_id));
  const photoPaths = new Set(group.map((i) => i.payload?.photo_path).filter((p): p is string => typeof p === "string" && p !== ""));
  await offlineDb.transaction("rw", offlineDb.syncQueue, offlineDb.auditLog, offlineDb.files, async () => {
    for (const g of group) {
      await offlineDb.syncQueue.update(g.id!, { owner_user_id: uid, status: "pending", retries: 0, last_error: undefined });
    }
    await offlineDb.auditLog
      .filter((a) => !a.owner_user_id && typeof a.entity_id === "string" && tempIds.has(a.entity_id))
      .modify((a) => {
        a.owner_user_id = uid;
        a.user_id = uid;
        if (!a.synced) a.queued_for = uid;
      });
    await offlineDb.files
      .filter((f) => !f.owner_user_id && typeof f.storage_path === "string" && photoPaths.has(f.storage_path))
      .modify((f) => {
        f.owner_user_id = uid;
        if (!f.uploaded) f.queued_for = uid;
      });
  });
  return true;
}

/** Device-wide on purpose (see the note at the top). */
export async function hasShiftPendingCompletion(shiftId: string): Promise<boolean> {
  // A queued complete_shift call (SEC9) that will still be sent, or a direct completed write queued before that change on
  // this device. A call the server kept refusing (out of retries, or held for manual action) no longer counts, so the
  // worker can complete the shift again online and see why.
  const stillSending = (i: { status: string; retries: number; max_retries: number }) =>
    i.status === "pending" || i.status === "syncing" || (i.status === "failed" && i.retries < i.max_retries);
  const calls = await offlineDb.syncQueue
    .where("table")
    .equals("complete_shift")
    .and(item => item.action === "rpc" && item.payload?.p_shift_id === shiftId && stillSending(item))
    .toArray();
  // A call waiting on a form that will never be sent (refused past its retries, in conflict, held for manual action)
  // will never run either: it does not block completing the shift again.
  let rpc = 0;
  for (const call of calls) {
    const dep = call.depends_on ? await offlineDb.syncQueue.where("temp_id").equals(call.depends_on).first() : undefined;
    if (!dep || dep.status === "synced" || stillSending(dep)) rpc += 1;
  }
  const legacy = await offlineDb.syncQueue
    .where("table")
    .equals("client_shifts")
    .and(item => item.status !== "synced" && item.payload?.id === shiftId && item.payload?.status === "completed")
    .count();
  return rpc + legacy > 0;
}

/** True once the queued write with this temporary id has reached the server. */
export async function queuedWriteSynced(tempId: string): Promise<boolean> {
  const item = await offlineDb.syncQueue.where("temp_id").equals(tempId).first();
  return item?.status === "synced";
}

export async function resolveServerId(tempId: string): Promise<string | undefined> {
  const item = await offlineDb.syncQueue.where("temp_id").equals(tempId).first();
  return item?.server_id;
}

/**
 * Resolve a conflict by choosing local or server version. Only the item's owner can: "keep server" discards
 * the local change, so it must never be applied to another user's queued work.
 */
export async function resolveConflict(tempId: string, resolution: "keep_local" | "keep_server" | "escalate") {
  const uid = await getSignedInUserId();
  const item = await offlineDb.syncQueue.where("temp_id").equals(tempId).first();
  if (!item?.id) return;
  if (!uid || item.owner_user_id !== uid) {
    throw new QueueOwnerError("This queued change was made by another user on this device. Only they can resolve it.");
  }
  if (resolution === "keep_server") {
    // Discard local change
    await offlineDb.syncQueue.update(item.id, {
      status: "synced",
      last_error: "Resolved: kept server version",
      synced_at: new Date().toISOString(),
    });
  } else if (resolution === "keep_local") {
    // Retry with force
    await offlineDb.syncQueue.update(item.id, {
      status: "pending",
      retries: 0,
      last_error: undefined,
    });
  } else {
    // Mark as manual intervention for coordinator
    await offlineDb.syncQueue.update(item.id, {
      status: "manual_intervention",
      last_error: "Escalated to coordinator for resolution",
    });
  }
}

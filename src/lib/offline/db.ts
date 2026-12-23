import Dexie, { type Table, type Transaction } from "dexie";

export interface CachedShift {
  id: string;
  tenant_id: string;
  client_id: string;
  employee_id: string;
  shift_date: string;
  start_time: string;
  end_time: string;
  status: string;
  compliance_status: string;
  checklist_id?: string;
  notes?: string;
  completed_at?: string;
  created_at: string;
  updated_at: string;
  employee_name?: string;
  client_name?: string;
}

export interface CachedClient {
  id: string;
  tenant_id: string;
  name: string;
  email?: string;
  phone?: string;
  address?: string;
  status: string;
}

export interface CachedChecklist {
  id: string;
  tenant_id: string;
  name: string;
  is_default?: boolean;
  is_active?: boolean;
}

export interface CachedChecklistItem {
  id: string;
  checklist_id: string;
  tenant_id: string;
  label: string;
  description?: string;
  item_type: string;
  is_mandatory?: boolean;
  requires_photo?: boolean;
  requires_notes?: boolean;
  condition_trigger?: string;
  options?: unknown;
  sort_order?: number;
}

export interface CachedEmployee {
  id: string;
  tenant_id?: string;
  full_name: string;
  user_id?: string;
  is_active: boolean;
}

export interface CachedAttendance {
  id: string;
  tenant_id: string;
  client_id: string;
  employee_id: string;
  check_in: string;
  check_out?: string;
  check_in_lat?: number;
  check_in_lng?: number;
  check_out_lat?: number;
  check_out_lng?: number;
  worked_hours?: number;
  employee_name?: string;
}

export type SyncStatus = "pending" | "syncing" | "synced" | "failed" | "conflict" | "manual_intervention";

/** The row a queued write sends: column -> value (`id` names the row an update changes). */
export type QueuedPayload = { id?: string; status?: string; [column: string]: unknown };

/*
 * Who queued it (task #12 G4). Every syncQueue, auditLog and files row records `owner_user_id`: the signed-in
 * user when it was queued (src/lib/offline/owner.ts). The sync engine replays a row only while the session it
 * sends with belongs to that user, so on a shared device one login's queued work is never sent as another's,
 * and it stays queued until its owner signs in again. auditLog and files rows also carry `queued_for` (the owner,
 * while the row still has to be sent; removed once sent), a sparse index of each owner's unsent rows, since
 * IndexedDB cannot index the `synced` / `uploaded` booleans. Rows queued before v3 carry no owner; the v3 upgrade
 * (attributeLegacyItems below) gives them the user id the old code recorded with them, and leaves the rest
 * without an owner: those are held, never replayed automatically (owner.ts: claimable only by explicit retry,
 * and only by the one user this device has recorded).
 */
export interface SyncQueueItem {
  id?: number;
  temp_id: string;
  /** The table written, or for action "rpc" the server function called (SEC9: complete_shift). */
  table: string;
  action: "insert" | "update" | "rpc";
  payload: QueuedPayload;
  owner_user_id?: string;
  created_at: string;
  status: SyncStatus;
  retries: number;
  max_retries: number;
  last_error?: string;
  depends_on?: string;
  server_id?: string;
  synced_at?: string;
}

export interface OfflineAuditEntry {
  id?: number;
  /** The audit row's actor; always the owner for rows queued since v3. */
  user_id?: string;
  owner_user_id?: string;
  /** = owner_user_id until the row is sent (see the note above SyncQueueItem). */
  queued_for?: string;
  tenant_id?: string;
  shift_id?: string;
  action: string;
  entity_type: string;
  entity_id?: string;
  timestamp: string;
  offline: boolean;
  device_info?: string;
  metadata?: Record<string, unknown>;
  synced: boolean;
  /** Failed replay attempts (rows that keep failing go to the back of the owner's next chunk). */
  sync_attempts?: number;
  last_error?: string;
}

export interface CachedFile {
  id?: number;
  temp_id: string;
  file_name: string;
  mime_type: string;
  blob: Blob;
  size: number;
  hash?: string;
  storage_path?: string;
  uploaded: boolean;
  created_at: string;
  upload_progress?: number;
  owner_user_id?: string;
  /** = owner_user_id until the file is uploaded. */
  queued_for?: string;
}

export interface CachedSession {
  id: string; // always "current"
  user_id: string;
  tenant_id?: string;
  access_token: string;
  refresh_token: string;
  expires_at: number;
  cached_at: string;
  offline_session_start?: string;
  profile?: Record<string, unknown>;
}

export interface CacheMeta {
  table_name: string;
  last_refreshed_at: string;
  record_count: number;
}

/** A user whose session this device has seen (from v3 on; seeded with the session cached before v3). */
export interface DeviceUser {
  user_id: string;
  first_seen_at: string;
  last_seen_at: string;
}

/*
 * Whose rows the read caches hold (task #12 H2). The read caches (READ_CACHE_TABLES: the offline copies of
 * shifts, clients, checklists, employees and attendance, and the refresh stamps in cacheMeta) hold one login's
 * rows at a time: the user named by the one cacheOwner row. Reads return nothing unless that is the signed-in
 * user, a write by anyone else empties them first (own-data.ts), and they are emptied at sign-out and when a
 * different user signs in (owner.ts). The queues (syncQueue, auditLog, files) are not read caches: each of
 * their rows has its own owner_user_id and they survive sign-out, so queued work waits for its owner.
 */
export interface CacheOwner {
  id: typeof CACHE_OWNER_ID;
  user_id: string;
  since: string;
}

export const CACHE_OWNER_ID = "current";

export const READ_CACHE_TABLES = ["shifts", "clients", "checklists", "checklistItems", "employees", "attendance", "cacheMeta"] as const;
export type ReadCacheTable = (typeof READ_CACHE_TABLES)[number];

const isUserId = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";

/**
 * v3 upgrade: give every row queued before owners were recorded the user id the old code recorded with it.
 * - auditLog: its own `user_id` (the old enqueueWrite wrote the signed-in user, `user?.id` from useAuth, there).
 * - syncQueue: the user_id of its companion audit row, which the same old enqueueWrite call wrote with
 *   entity_id = metadata.temp_id = the item's temp_id.
 * - files: the owner of the queued write whose payload.photo_path names the file's storage_path.
 * A row with no recorded user, or with two different ones, keeps no owner (held; see owner.ts).
 * The device ledger is seeded with every user this device has evidence of before the upgrade: each user id
 * on an audit row (the old code never removed one: none was ever marked sent) and the user of the session
 * cached before the upgrade, read here before any new code can overwrite it. The more users it holds, the
 * fewer can claim a held row (owner.ts mayClaimUnattributed), so seeding errs towards more.
 */
export async function attributeLegacyItems(tx: Pick<Transaction, "table">): Promise<void> {
  const auditLog = tx.table<OfflineAuditEntry, number>("auditLog");
  const syncQueue = tx.table<SyncQueueItem, number>("syncQueue");
  const files = tx.table<CachedFile, number>("files");
  const sessions = tx.table<CachedSession, string>("sessions");
  const deviceUsers = tx.table<DeviceUser, string>("deviceUsers");

  const AMBIGUOUS = "";
  const note = (map: Map<string, string>, key: string, uid: string) => {
    const seen = map.get(key);
    map.set(key, seen === undefined || seen === uid ? uid : AMBIGUOUS);
  };

  const seen = new Map<string, { first: string; last: string }>();
  const sawUser = (uid: string, at: string | undefined) => {
    const when = at || new Date().toISOString();
    const s = seen.get(uid);
    seen.set(uid, s ? { first: when < s.first ? when : s.first, last: when > s.last ? when : s.last } : { first: when, last: when });
  };

  const ownerByTempId = new Map<string, string>();
  for (const a of await auditLog.toArray()) {
    if (isUserId(a.user_id)) sawUser(a.user_id, a.timestamp);
    if (a.owner_user_id || !isUserId(a.user_id)) continue;
    await auditLog.update(a.id!, a.synced ? { owner_user_id: a.user_id } : { owner_user_id: a.user_id, queued_for: a.user_id });
    const tempId = a.metadata?.temp_id;
    if (typeof tempId === "string" && tempId === a.entity_id) note(ownerByTempId, tempId, a.user_id);
  }

  const ownerByPath = new Map<string, string>();
  for (const q of await syncQueue.toArray()) {
    let owner = q.owner_user_id;
    if (!owner) {
      const hint = ownerByTempId.get(q.temp_id);
      if (hint) {
        owner = hint;
        await syncQueue.update(q.id!, { owner_user_id: hint });
      }
    }
    const path = q.payload?.photo_path;
    if (owner && typeof path === "string" && path) note(ownerByPath, path, owner);
  }

  for (const f of await files.toArray()) {
    if (f.owner_user_id || !f.storage_path) continue;
    const hint = ownerByPath.get(f.storage_path);
    if (hint) await files.update(f.id!, f.uploaded ? { owner_user_id: hint } : { owner_user_id: hint, queued_for: hint });
  }

  const cached = await sessions.get("current");
  if (cached && isUserId(cached.user_id)) sawUser(cached.user_id, cached.cached_at);
  for (const [user_id, s] of seen) {
    await deviceUsers.put({ user_id, first_seen_at: s.first, last_seen_at: s.last });
  }
}

/**
 * v4 upgrade (task #12 H2): empty the read caches. Before v4 they were filled device-wide by whoever was
 * signed in, merged across logins (bulkPut, never cleared), and recorded no owner, so nothing on the device
 * says whose rows they hold. They are copies of server rows: the next refresh while signed in refills them.
 */
export async function discardUnownedReadCaches(tx: Pick<Transaction, "table">): Promise<void> {
  for (const name of READ_CACHE_TABLES) await tx.table(name).clear();
}

class OfflineDatabase extends Dexie {
  shifts!: Table<CachedShift, string>;
  clients!: Table<CachedClient, string>;
  checklists!: Table<CachedChecklist, string>;
  checklistItems!: Table<CachedChecklistItem, string>;
  employees!: Table<CachedEmployee, string>;
  attendance!: Table<CachedAttendance, string>;
  syncQueue!: Table<SyncQueueItem, number>;
  auditLog!: Table<OfflineAuditEntry, number>;
  files!: Table<CachedFile, number>;
  sessions!: Table<CachedSession, string>;
  cacheMeta!: Table<CacheMeta, string>;
  deviceUsers!: Table<DeviceUser, string>;
  cacheOwner!: Table<CacheOwner, string>;

  constructor() {
    super("ndis-compliance-offline");
    this.version(1).stores({
      shifts: "id, tenant_id, employee_id, client_id, status, shift_date",
      clients: "id, tenant_id, name",
      checklists: "id, tenant_id, is_default",
      checklistItems: "id, checklist_id, tenant_id, sort_order",
      employees: "id, user_id, tenant_id",
      attendance: "id, tenant_id, client_id, employee_id",
      syncQueue: "++id, temp_id, table, status, depends_on, created_at",
      auditLog: "++id, tenant_id, user_id, synced, timestamp",
      files: "++id, temp_id, uploaded",
      sessions: "id",
    });
    this.version(2).stores({
      shifts: "id, tenant_id, employee_id, client_id, status, shift_date",
      clients: "id, tenant_id, name",
      checklists: "id, tenant_id, is_default",
      checklistItems: "id, checklist_id, tenant_id, sort_order",
      employees: "id, user_id, tenant_id",
      attendance: "id, tenant_id, client_id, employee_id",
      syncQueue: "++id, temp_id, table, status, depends_on, created_at",
      auditLog: "++id, tenant_id, user_id, synced, timestamp",
      files: "++id, temp_id, uploaded",
      sessions: "id",
      cacheMeta: "table_name",
    });
    // v3 (task #12 G4): owner_user_id on the three replayed queues ([owner_user_id+status] for the per-user
    // counts the status chip polls), queued_for on auditLog / files, and the device ledger. IndexedDB does not
    // index booleans, so the old where("synced").equals(0) / where("uploaded").equals(0) never matched a row:
    // offline audit rows and cached photos were never sent before v3.
    this.version(3).stores({
      shifts: "id, tenant_id, employee_id, client_id, status, shift_date",
      clients: "id, tenant_id, name",
      checklists: "id, tenant_id, is_default",
      checklistItems: "id, checklist_id, tenant_id, sort_order",
      employees: "id, user_id, tenant_id",
      attendance: "id, tenant_id, client_id, employee_id",
      syncQueue: "++id, temp_id, table, status, depends_on, created_at, owner_user_id, [owner_user_id+status]",
      auditLog: "++id, tenant_id, user_id, synced, timestamp, owner_user_id, queued_for",
      files: "++id, temp_id, uploaded, owner_user_id, queued_for",
      sessions: "id",
      cacheMeta: "table_name",
      deviceUsers: "user_id",
    }).upgrade(attributeLegacyItems);
    // v4 (task #12 H2): the read caches record whose rows they hold (cacheOwner); the unowned ones from
    // before v4 are emptied.
    this.version(4).stores({
      shifts: "id, tenant_id, employee_id, client_id, status, shift_date",
      clients: "id, tenant_id, name",
      checklists: "id, tenant_id, is_default",
      checklistItems: "id, checklist_id, tenant_id, sort_order",
      employees: "id, user_id, tenant_id",
      attendance: "id, tenant_id, client_id, employee_id",
      syncQueue: "++id, temp_id, table, status, depends_on, created_at, owner_user_id, [owner_user_id+status]",
      auditLog: "++id, tenant_id, user_id, synced, timestamp, owner_user_id, queued_for",
      files: "++id, temp_id, uploaded, owner_user_id, queued_for",
      sessions: "id",
      cacheMeta: "table_name",
      deviceUsers: "user_id",
      cacheOwner: "id",
    }).upgrade(discardUnownedReadCaches);
  }
}

export const offlineDb = new OfflineDatabase();

/** The read-cache tables plus the cacheOwner row, the set every read-cache transaction locks. */
export const readCacheScope = () => [offlineDb.cacheOwner, ...READ_CACHE_TABLES.map((name) => offlineDb.table(name))];

/**
 * Empty the read caches and forget their owner, in one transaction (sign-out). With `session`, also drop the
 * cached auth session (the signed-out user's access token). The queues are not touched.
 */
export async function clearReadCaches(opts: { session?: boolean } = {}): Promise<void> {
  const tables = [...readCacheScope(), ...(opts.session ? [offlineDb.sessions] : [])];
  await offlineDb.transaction("rw", tables, async () => {
    for (const t of tables) await t.clear();
  });
}

/** Empty the read caches if they hold another user's rows (a different user signed in on this device). */
export async function clearReadCachesUnlessOwnedBy(userId: string): Promise<void> {
  const tables = readCacheScope();
  await offlineDb.transaction("rw", tables, async () => {
    const owner = await offlineDb.cacheOwner.get(CACHE_OWNER_ID);
    if (owner && owner.user_id !== userId) {
      for (const t of tables) await t.clear();
    }
  });
}

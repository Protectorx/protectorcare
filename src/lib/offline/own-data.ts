import type { Table } from "dexie";
import {
  CACHE_OWNER_ID, clearReadCaches, offlineDb, readCacheScope,
  type CachedAttendance, type CachedChecklist, type CachedChecklistItem, type CachedClient, type CachedEmployee, type CachedShift,
  type CacheMeta, type ReadCacheTable, type SyncQueueItem,
} from "./db";
import { getSessionIdentity, getSignedInUserId, lastReportedUserId } from "./owner";
import { queueItemsOf } from "./sync-queue";

/*
 * The one way the app reads this device's offline data (task #12 H2). One IndexedDB database holds every
 * login's offline data on a shared device, so a screen reads it only through these helpers, and gets only the
 * signed-in user's own:
 * - ownQueuedWrites: the user's own queued writes (drafts and the sync badges on rows they changed). Each
 *   queued row records its owner (owner.ts); other users' rows stay queued for them and are never returned.
 * - readOwnCache: the read caches (offline copies of shifts, clients, checklists, employees, attendance and
 *   their refresh stamps). They hold one user's rows at a time (db.ts cacheOwner); a read returns nothing
 *   unless that user is the one signed in.
 * - writeOwnCache: every write to the read caches. If they hold another user's rows, they are emptied first.
 *   Nothing is written once the writer is no longer signed in (a refresh that finished after a sign-out).
 * Screens pass the user they show as signed in (useAuth().user?.id). When that is not the user the offline
 * layer knows as signed in (owner.ts, from the same auth events), they get nothing.
 */

export interface ReadCacheRows {
  shifts: CachedShift;
  clients: CachedClient;
  checklists: CachedChecklist;
  checklistItems: CachedChecklistItem;
  employees: CachedEmployee;
  attendance: CachedAttendance;
  cacheMeta: CacheMeta;
}

/** The read-cache tables, typed, as a read or write callback gets them. */
export type ReadCaches = { [K in ReadCacheTable]: Table<ReadCacheRows[K], string> };

const readCaches = (): ReadCaches => ({
  shifts: offlineDb.shifts,
  clients: offlineDb.clients,
  checklists: offlineDb.checklists,
  checklistItems: offlineDb.checklistItems,
  employees: offlineDb.employees,
  attendance: offlineDb.attendance,
  cacheMeta: offlineDb.cacheMeta,
});

/** `uid` when it is the user signed in to the offline layer, else null (also for no uid). */
async function signedIn(uid: string | null | undefined): Promise<string | null> {
  if (!uid) return null;
  return (await getSignedInUserId()) === uid ? uid : null;
}

/** Synchronous re-check (usable inside a transaction): no auth event since has named anyone else. */
function stillSignedIn(uid: string): boolean {
  const now = lastReportedUserId();
  return now === undefined || now === uid;
}

/**
 * `uid`'s own open queued writes (drafts, sync badges), optionally only those to `table`, plus the held
 * owner-less ones when `uid` may claim them (sync-queue.ts queueItemsOf); [] unless `uid` is the signed-in user.
 */
export async function ownQueuedWrites(uid: string | null | undefined, table?: string): Promise<SyncQueueItem[]> {
  const me = await signedIn(uid);
  if (!me) return [];
  const items = await queueItemsOf(me, table);
  return stillSignedIn(me) ? items : [];
}

/**
 * Rows of one read cache, when the caches are `uid`'s and `uid` is the signed-in user; [] otherwise.
 * `select` narrows the read (default: every row).
 */
export async function readOwnCache<K extends ReadCacheTable>(
  table: K,
  uid: string | null | undefined,
  select: (t: ReadCaches[K]) => Promise<ReadCacheRows[K][]> = (t) => t.toArray(),
): Promise<ReadCacheRows[K][]> {
  const me = await signedIn(uid);
  if (!me) return [];
  const t = readCaches()[table];
  return offlineDb.transaction("r", [offlineDb.cacheOwner, t], async () => {
    const owner = await offlineDb.cacheOwner.get(CACHE_OWNER_ID);
    if (owner?.user_id !== me || !stillSignedIn(me)) return [];
    return select(t);
  });
}

/**
 * Write to the read caches as `uid`'s. If they hold another user's rows (or rows of no recorded user), they are
 * emptied first and become `uid`'s. Returns false, writing nothing, when `uid` is not (or no longer) the
 * signed-in user. One transaction, so a sign-out's clear lands wholly before or after it.
 */
export async function writeOwnCache(uid: string | null | undefined, write: (c: ReadCaches) => Promise<unknown>): Promise<boolean> {
  const me = await signedIn(uid);
  if (!me) return false;
  return offlineDb.transaction("rw", readCacheScope(), async () => {
    if (!stillSignedIn(me)) return false;
    const owner = await offlineDb.cacheOwner.get(CACHE_OWNER_ID);
    if (owner?.user_id !== me) {
      for (const t of readCacheScope()) await t.clear();
      await offlineDb.cacheOwner.put({ id: CACHE_OWNER_ID, user_id: me, since: new Date().toISOString() });
    }
    await write(readCaches());
    return true;
  });
}

/**
 * Who a cache refresh fetches as: the stored session, when it is the signed-in user's (null otherwise). The
 * refresh sends that session's token (owner.ts asSession) and then writes with writeOwnCache(uid), so the rows
 * it caches as a user's were read as that user.
 */
export async function cacheRefreshIdentity(): Promise<{ uid: string; token: string } | null> {
  const id = await getSessionIdentity();
  if (!id || (await getSignedInUserId()) !== id.uid) return null;
  return id;
}

/**
 * Sign-out: empty the read caches and drop the cached auth session before the page goes to the login screen.
 * Never rejects, and gives up waiting after `timeoutMs` (reads stay scoped to the owner regardless). The
 * queues are kept: the user's unsent work waits for them to sign in again.
 */
export async function clearReadCachesAtSignOut(timeoutMs = 3000): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      clearReadCaches({ session: true }),
      new Promise<void>((resolve) => { timer = setTimeout(resolve, timeoutMs); }),
    ]);
  } catch (e) {
    console.warn("[offline] could not empty the read caches at sign-out:", e);
  } finally {
    clearTimeout(timer);
  }
}

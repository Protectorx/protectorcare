import { supabase } from "@/integrations/supabase/client";
import { clearReadCaches, clearReadCachesUnlessOwnedBy, offlineDb } from "./db";

/**
 * Who a queued offline change belongs to (task #12 G4).
 *
 * The offline queues (syncQueue, auditLog, files) live in one IndexedDB database per browser profile, so on a
 * shared device they hold every login's queued work. Each row records `owner_user_id`, the user signed in
 * when it was queued, and the sync engine sends a row only while the session it sends with is that user's.
 * Other users' rows stay queued, untouched, until their owner signs in on this device again.
 *
 * Two identities are used:
 * - Queueing: the signed-in user as of the last auth event of this supabase client (the same events
 *   AuthContext's user comes from; startOwnerTracking, started with the sync engine); until the first event,
 *   the stored auth session's user. It survives an access token that expired while offline (auth-js keeps the
 *   session and emits nothing on a failed refresh, while getSession() alone returns no session then).
 * - Replaying: the user of the stored session (getSessionIdentity), checked before each send; the send then
 *   carries that session's token (asSession), so it goes out as exactly the user just checked.
 *
 * Rows queued before owners were recorded and with no user id recorded alongside them (db.ts
 * attributeLegacyItems) have no owner. They are never replayed automatically. They are shown to, and can be
 * claimed by explicit retry by, only the one user this device has recorded (the device ledger); on a device
 * that has recorded several users nobody can claim them, and they stay held.
 */

// undefined: no auth event seen yet; null: the last one said nobody is signed in.
let reportedUserId: string | null | undefined;
let tracking = false;

/** Follow this client's auth events (idempotent). The callback touches only IndexedDB, never supabase. */
export function startOwnerTracking(): void {
  if (tracking) return;
  tracking = true;
  supabase.auth.onAuthStateChange((event, session) => setOfflineQueueUser(session?.user?.id ?? null, event));
}

/**
 * Record who is signed in now (null when signed out); called on every auth event. The read caches follow
 * (task #12 H2): a sign-out (SIGNED_OUT) empties them, and so does a sign-in by a user other than the one whose
 * rows they hold. A session that is merely unreadable for now (INITIAL_SESSION without one, e.g. an access
 * token that expired offline) keeps them: reads show nothing while nobody is signed in, and the same user
 * gets them back. Best-effort and not awaited; reads are scoped to the owner either way (own-data.ts).
 */
export function setOfflineQueueUser(userId: string | null, event?: string): void {
  const changed = reportedUserId !== userId;
  reportedUserId = userId;
  if (changed) {
    for (const listener of [...userChangeListeners]) {
      try { listener(userId); } catch (e) { console.warn("[offline] a user-change listener failed:", e); }
    }
  }
  const release = userId ? () => clearReadCachesUnlessOwnedBy(userId) : event === "SIGNED_OUT" ? () => clearReadCaches({ session: true }) : null;
  if (release) bestEffort("could not empty the read caches", release);
  if (!userId) return;
  bestEffort("could not record the device user", () => recordDeviceUser(userId));
}

const userChangeListeners = new Set<(userId: string | null) => void>();

/**
 * Call `listener` whenever the signed-in user changes (sign-in, sign-out, another user), right after the
 * offline layer starts answering for the new user; returns the unsubscribe. Screens that hold queue counts or
 * items in state use it to drop the previous user's at once (task #12 H2).
 */
export function onSignedInUserChange(listener: (userId: string | null) => void): () => void {
  userChangeListeners.add(listener);
  return () => { userChangeListeners.delete(listener); };
}

function bestEffort(what: string, run: () => Promise<unknown>): void {
  try {
    run().catch((e) => console.warn(`[offline] ${what}:`, e));
  } catch (e) {
    console.warn(`[offline] ${what}:`, e);
  }
}

/**
 * The user the last auth event named: undefined before the first event, null when it said nobody is signed
 * in. Synchronous, so a check inside an IndexedDB transaction can use it (own-data.ts writeOwnCache).
 */
export function lastReportedUserId(): string | null | undefined {
  return reportedUserId;
}

/** The stored session's user and access token, or null when there is none. */
export async function getSessionIdentity(): Promise<{ uid: string; token: string } | null> {
  try {
    const { data, error } = await supabase.auth.getSession();
    const uid = data.session?.user?.id;
    const token = data.session?.access_token;
    if (error || !uid || !token) return null;
    return { uid, token };
  } catch {
    return null;
  }
}

/** The user of the session the next request will carry, or null. */
export async function getSessionUserId(): Promise<string | null> {
  return (await getSessionIdentity())?.uid ?? null;
}

/**
 * Headers that send a request as exactly this session. supabase-js reads the stored session again for every
 * request and only adds its own Authorization header when the request has none, so a replay that names the
 * token it has just checked cannot go out as another user who signed in (in another tab) in between.
 */
export const asSession = (token: string) => ({ Authorization: `Bearer ${token}` });

/** The user the app shows as signed in, or null. */
export async function getSignedInUserId(): Promise<string | null> {
  if (reportedUserId !== undefined) return reportedUserId;
  return getSessionUserId();
}

export class QueueOwnerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "QueueOwnerError";
  }
}

/**
 * The owner to record on a row being queued now. Refuses (throws) when nobody is signed in, or when the caller
 * names a different user than the signed-in one: a change is never queued under someone else's name.
 */
export async function resolveQueueOwner(callerUserId?: string | null): Promise<string> {
  const owner = await getSignedInUserId();
  if (!owner) {
    throw new QueueOwnerError("You're signed out, so this change can't be saved on this device. Sign in and try again.");
  }
  if (callerUserId && callerUserId !== owner) {
    throw new QueueOwnerError("This change names a different user than the one signed in, so it was not saved. Reload and try again.");
  }
  return owner;
}

/** Note that this user's session has been used on this device. */
export async function recordDeviceUser(userId: string): Promise<void> {
  const now = new Date().toISOString();
  const seen = await offlineDb.deviceUsers.get(userId);
  await offlineDb.deviceUsers.put({ user_id: userId, first_seen_at: seen?.first_seen_at ?? now, last_seen_at: now });
}

/** The only user this device has recorded, or null when it has recorded none or more than one. */
export async function soleDeviceUser(): Promise<string | null> {
  const users = await offlineDb.deviceUsers.toArray();
  return users.length === 1 ? users[0].user_id : null;
}

/** May this user see and claim the owner-less (pre-v3, unattributed) rows? Only the device's one recorded user. */
export async function mayClaimUnattributed(userId: string | null): Promise<boolean> {
  if (!userId) return false;
  return (await soleDeviceUser()) === userId;
}

export const UNATTRIBUTED_HELD_MESSAGE =
  "Saved on this device before it recorded who made each change, so it is held. Tap retry only if you made it: it, and the changes saved with it, are then sent as yours.";

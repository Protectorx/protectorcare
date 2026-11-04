import { supabase } from "@/integrations/supabase/client";
import { offlineDb } from "./db";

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
 * - Replaying: the user of the session the request will carry (getSessionUserId), checked before each send.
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
  supabase.auth.onAuthStateChange((_event, session) => setOfflineQueueUser(session?.user?.id ?? null));
}

/** Record who is signed in now (null when signed out); called on every auth event. */
export function setOfflineQueueUser(userId: string | null): void {
  reportedUserId = userId;
  if (!userId) return;
  try {
    recordDeviceUser(userId).catch((e) => console.warn("[offline] could not record the device user:", e));
  } catch (e) {
    console.warn("[offline] could not record the device user:", e);
  }
}

/** The user of the session the next request will carry, or null. */
export async function getSessionUserId(): Promise<string | null> {
  try {
    const { data, error } = await supabase.auth.getSession();
    if (error) return null;
    return data.session?.user?.id ?? null;
  } catch {
    return null;
  }
}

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
  "Saved on this device before it recorded who made each change, so it is held. Tap retry only if you made it: it is then sent as yours.";

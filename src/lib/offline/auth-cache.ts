import { offlineDb, type CachedSession } from "./db";
import { supabase } from "@/integrations/supabase/client";

const OFFLINE_MAX_DAYS = 7;
const OFFLINE_MAX_MS = OFFLINE_MAX_DAYS * 24 * 60 * 60 * 1000;

/**
 * Cache the current session for offline access.
 */
export async function cacheSession(session: {
  user_id: string;
  tenant_id?: string;
  access_token: string;
  refresh_token: string;
  expires_at: number;
  profile?: Record<string, any>;
}) {
  const existing = await offlineDb.sessions.get("current");
  const entry: CachedSession = {
    id: "current",
    user_id: session.user_id,
    tenant_id: session.tenant_id,
    access_token: session.access_token,
    // Do NOT persist the long-lived refresh token in IndexedDB (I1). Nothing
    // reads it from the cache — refreshes go through supabase.auth (localStorage
    // session) — and storing it here only widened the blast radius of any XSS
    // (a stolen refresh token stays valid for days offline). Keep the short-lived
    // access_token for the offline UX; drop the refresh token.
    refresh_token: "",
    expires_at: session.expires_at,
    cached_at: new Date().toISOString(),
    offline_session_start: existing?.offline_session_start,
    profile: session.profile,
  };
  await offlineDb.sessions.put(entry);
}

/**
 * Get cached session. Allows up to 7 days offline.
 */
export async function getCachedSession(): Promise<CachedSession | null> {
  const session = await offlineDb.sessions.get("current");
  if (!session) return null;

  if (!navigator.onLine) {
    // Track offline session start
    if (!session.offline_session_start) {
      await offlineDb.sessions.update("current", {
        offline_session_start: new Date().toISOString(),
      });
      session.offline_session_start = new Date().toISOString();
    }

    // Check 7-day offline limit
    const offlineStart = new Date(session.offline_session_start).getTime();
    if (Date.now() - offlineStart > OFFLINE_MAX_MS) {
      return null; // Offline too long
    }

    return session;
  }

  // Online — standard expiry check with 5-min grace
  const now = Math.floor(Date.now() / 1000);
  if (session.expires_at < now - 300) {
    return null;
  }

  // Clear offline session start when back online
  if (session.offline_session_start) {
    await offlineDb.sessions.update("current", { offline_session_start: undefined });
  }

  return session;
}

/**
 * Check if offline session has exceeded 7-day limit (read-only mode).
 */
export async function isOfflineSessionExpired(): Promise<boolean> {
  const session = await offlineDb.sessions.get("current");
  if (!session || !session.offline_session_start) return false;
  return Date.now() - new Date(session.offline_session_start).getTime() > OFFLINE_MAX_MS;
}

export async function hasValidOfflineSession(): Promise<boolean> {
  const session = await getCachedSession();
  return session !== null;
}

/**
 * Try to refresh the session when back online.
 */
export async function refreshOnlineSession(): Promise<boolean> {
  if (!navigator.onLine) return false;
  try {
    const { data, error } = await supabase.auth.refreshSession();
    if (error || !data.session) return false;

    await cacheSession({
      user_id: data.session.user.id,
      access_token: data.session.access_token,
      refresh_token: data.session.refresh_token,
      expires_at: data.session.expires_at || 0,
    });
    return true;
  } catch {
    return false;
  }
}

export async function clearCachedSession() {
  await offlineDb.sessions.delete("current");
}

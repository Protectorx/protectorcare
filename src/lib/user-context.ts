import { supabase } from "@/integrations/supabase/client";

/**
 * Shared cached user context — avoids redundant supabase.auth.getUser() calls
 * across event-bus, session-logger, module-action, security-monitor, etc.
 * 
 * TTL: 30 seconds. Auto-clears on auth state change.
 */

interface UserContext {
  userId: string;
  tenantId: string;
  user: any;
}

let cachedContext: UserContext | null = null;
let contextTimestamp = 0;
const CONTEXT_TTL = 30_000;

export async function getUserContext(): Promise<UserContext | null> {
  const now = Date.now();
  if (cachedContext && now - contextTimestamp < CONTEXT_TTL) {
    return cachedContext;
  }

  const { data: { user } } = await supabase.auth.getUser();
  if (!user) {
    cachedContext = null;
    return null;
  }

  let tenantId = (user.user_metadata as any)?.tenant_id;
  if (!tenantId) {
    const { data: profile } = await supabase
      .from("profiles")
      .select("tenant_id")
      .eq("id", user.id)
      .single();
    tenantId = profile?.tenant_id;
  }

  if (!tenantId) {
    cachedContext = null;
    return null;
  }

  cachedContext = { userId: user.id, tenantId, user };
  contextTimestamp = now;
  return cachedContext;
}

/**
 * Invalidate the cached context (e.g., on sign-out).
 */
export function clearUserContext() {
  cachedContext = null;
  contextTimestamp = 0;
}

// Auto-clear on auth state changes
supabase.auth.onAuthStateChange((event) => {
  if (event === "SIGNED_OUT" || event === "TOKEN_REFRESHED") {
    clearUserContext();
  }
});

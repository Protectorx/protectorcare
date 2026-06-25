import { useEffect, useRef, useCallback } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { logAuditAction } from "@/lib/audit-log";
import { dbUntyped } from "@/integrations/supabase/db";

const IDLE_TIMEOUT_MS = 120000; // 2 minutes idle → stop tracking
const HEARTBEAT_INTERVAL_MS = 30000; // 30 second heartbeats
const MIN_SESSION_SECONDS = 10; // Don't bill < 10 seconds

interface SessionState {
  sessionId: string | null;
  clientId: string | null;
  activityType: string;
  startedAt: number;
  activeSeconds: number;
  lastActivity: number;
  heartbeatTimer: ReturnType<typeof setInterval> | null;
  idleTimer: ReturnType<typeof setTimeout> | null;
}

/**
 * Hook: Tracks coordinator time spent on a client profile.
 * - Starts session when clientId is provided
 * - Tracks active vs idle time
 * - Ends session on unmount or clientId change
 * - Auto-creates billing entry on session end
 *
 * Usage:
 * ```tsx
 * const { reportActivity } = useCoordinatorSession(clientId, "profile_view");
 * // Call reportActivity() on user interactions (clicks, typing, scrolling)
 * ```
 */
export function useCoordinatorSession(
  clientId: string | null | undefined,
  activityType: string = "profile_view"
) {
  const { user, tenant } = useAuth();
  const stateRef = useRef<SessionState>({
    sessionId: null,
    clientId: null,
    activityType,
    startedAt: 0,
    activeSeconds: 0,
    lastActivity: 0,
    heartbeatTimer: null,
    idleTimer: null,
  });

  const tenantId = tenant?.id;
  const userId = user?.id;

  // Start a new session
  const startSession = useCallback(async (cId: string) => {
    if (!tenantId || !userId) return;
    const idempotencyKey = `coord_${userId}_${cId}_${Date.now()}`;

    const { data } = await dbUntyped
      .from("coordinator_sessions")
      .insert({
        tenant_id: tenantId,
        user_id: userId,
        client_id: cId,
        activity_type: activityType,
        started_at: new Date().toISOString(),
        idempotency_key: idempotencyKey,
      })
      .select("id")
      .single();

    const now = Date.now();
    stateRef.current = {
      ...stateRef.current,
      sessionId: data?.id || null,
      clientId: cId,
      startedAt: now,
      activeSeconds: 0,
      lastActivity: now,
      activityType,
    };

    // Start heartbeat
    stateRef.current.heartbeatTimer = setInterval(() => {
      const s = stateRef.current;
      const idleMs = Date.now() - s.lastActivity;
      if (idleMs < IDLE_TIMEOUT_MS) {
        s.activeSeconds += HEARTBEAT_INTERVAL_MS / 1000;
      }
    }, HEARTBEAT_INTERVAL_MS);
  }, [tenantId, userId, activityType]);

  // End current session and create billing entry
  const endSession = useCallback(async () => {
    const s = stateRef.current;
    if (s.heartbeatTimer) clearInterval(s.heartbeatTimer);
    if (s.idleTimer) clearTimeout(s.idleTimer);

    if (!s.sessionId || !tenantId || !userId) return;

    const totalSeconds = Math.round((Date.now() - s.startedAt) / 1000);
    const idleSeconds = Math.max(0, totalSeconds - s.activeSeconds);

    // Update session record
    await dbUntyped
      .from("coordinator_sessions")
      .update({
        ended_at: new Date().toISOString(),
        active_duration_seconds: Math.round(s.activeSeconds),
        idle_duration_seconds: idleSeconds,
      })
      .eq("id", s.sessionId);

    // Create billing entry if session was meaningful
    if (s.activeSeconds >= MIN_SESSION_SECONDS && s.clientId) {
      const durationMinutes = Math.round((s.activeSeconds / 60) * 100) / 100;
      const billingKey = `billing_${s.sessionId}`;

      await dbUntyped
        .from("coordinator_billing_entries")
        .insert({
          tenant_id: tenantId,
          session_id: s.sessionId,
          client_id: s.clientId,
          user_id: userId,
          segment: "ndis", // Will be determined by client's care plan
          description: `Coordinator ${s.activityType} — ${durationMinutes} min`,
          duration_minutes: durationMinutes,
          status: "draft",
          idempotency_key: billingKey,
        });

      logAuditAction(tenantId, userId, "coordinator_session_billed", "coordinator_sessions", s.sessionId, null, {
        client_id: s.clientId,
        duration_minutes: durationMinutes,
        activity_type: s.activityType,
      });
    }

    // Mark session billing as processed
    await dbUntyped
      .from("coordinator_sessions")
      .update({ billing_processed: true })
      .eq("id", s.sessionId);

    stateRef.current.sessionId = null;
    stateRef.current.clientId = null;
  }, [tenantId, userId]);

  // Report user activity (call on clicks, typing, scrolling)
  const reportActivity = useCallback(() => {
    stateRef.current.lastActivity = Date.now();
  }, []);

  // Lifecycle: start/end session based on clientId changes
  useEffect(() => {
    if (!clientId || !tenantId || !userId) return;

    // If clientId changed, end old session and start new
    if (stateRef.current.clientId !== clientId) {
      const prevSession = stateRef.current.sessionId;
      if (prevSession) {
        endSession();
      }
      startSession(clientId);
    }

    return () => {
      endSession();
    };
  }, [clientId, tenantId, userId]);

  return { reportActivity };
}

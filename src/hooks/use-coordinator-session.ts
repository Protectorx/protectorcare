import { orgToday } from "@/lib/org-date";
import { useEffect, useRef, useCallback, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { logAuditAction } from "@/lib/audit-log";
import { dbUntyped } from "@/integrations/supabase/db";

const IDLE_TIMEOUT_MS = 120000; // 2 minutes idle → stop tracking
const HEARTBEAT_INTERVAL_MS = 30000; // 30 second heartbeats
const MIN_SESSION_SECONDS = 10; // Don't bill < 10 seconds

// NDIS "Coordination of Supports" (Support Coordination Level 2) — the billable item for
// coordinator time (profile management + participant phone calls).
const COORD_ITEM = "07_002_0106_8_3";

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

/** Price coordinator time against the 0106 catalogue rate and insert a DRAFT billing
 *  entry for review. Shared by profile-time sessions and phone-call sessions. */
async function createDraftCoordinationEntry(
  tenantId: string,
  userId: string,
  clientId: string,
  sessionId: string,
  activityType: string,
  seconds: number,
) {
  const durationMinutes = Math.round((seconds / 60) * 100) / 100;
  let unitPrice = 0;
  try {
    // Cast: ndis_price_cap post-dates the generated Supabase types.
    const { data: cap } = await (supabase.rpc as unknown as (
      fn: string, args: Record<string, unknown>,
    ) => Promise<{ data: unknown }>)("ndis_price_cap", {
      _item_number: COORD_ITEM,
      _geography: "national",
      _service_date: orgToday(),
    });
    unitPrice = Number(cap) || 0;
  } catch { /* leave unpriced — surfaced for review */ }
  const totalAmount = Math.round((durationMinutes / 60) * unitPrice * 100) / 100;

  await dbUntyped.from("coordinator_billing_entries").insert({
    tenant_id: tenantId,
    session_id: sessionId,
    client_id: clientId,
    user_id: userId,
    segment: "ndis",
    support_item_number: COORD_ITEM,
    description: `Support Coordination — ${activityType} (${durationMinutes} min)`,
    duration_minutes: durationMinutes,
    unit_price: unitPrice,
    total_amount: totalAmount,
    status: "draft",
    idempotency_key: `billing_${sessionId}`,
  });

  logAuditAction(tenantId, userId, "coordinator_session_billed", "coordinator_sessions", sessionId, null, {
    client_id: clientId, duration_minutes: durationMinutes, activity_type: activityType,
    support_item_number: COORD_ITEM, unit_price: unitPrice, total_amount: totalAmount,
  });
}

/**
 * Tracks coordinator time on a client profile (active vs idle) AND ad-hoc phone calls,
 * producing priced DRAFT 0106 billing entries for review. Returns:
 * - reportActivity(): call on interactions to keep the profile session "active"
 * - startCall()/stopCall(): bracket a participant phone call (its own billable entry)
 * - isCallActive, callSeconds: live call-timer state for the UI
 */
export function useCoordinatorSession(
  clientId: string | null | undefined,
  activityType: string = "profile_view"
) {
  const { user, tenant } = useAuth();
  const stateRef = useRef<SessionState>({
    sessionId: null, clientId: null, activityType, startedAt: 0, activeSeconds: 0,
    lastActivity: 0, heartbeatTimer: null, idleTimer: null,
  });

  const tenantId = tenant?.id;
  const userId = user?.id;

  // ── Phone-call timer ──
  const callRef = useRef<{ sessionId: string | null; startedAt: number }>({ sessionId: null, startedAt: 0 });
  const [isCallActive, setIsCallActive] = useState(false);
  const [callSeconds, setCallSeconds] = useState(0);
  const callTickRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const startCall = useCallback(async () => {
    if (!tenantId || !userId || !clientId || callRef.current.sessionId) return;
    const { data } = await dbUntyped.from("coordinator_sessions").insert({
      tenant_id: tenantId, user_id: userId, client_id: clientId,
      activity_type: "phone_call", started_at: new Date().toISOString(),
      idempotency_key: `coordcall_${userId}_${clientId}_${Date.now()}`,
    }).select("id").single();
    callRef.current = { sessionId: data?.id || null, startedAt: Date.now() };
    setIsCallActive(true);
    setCallSeconds(0);
    callTickRef.current = setInterval(() => {
      setCallSeconds(Math.round((Date.now() - callRef.current.startedAt) / 1000));
    }, 1000);
  }, [tenantId, userId, clientId]);

  const stopCall = useCallback(async () => {
    const c = callRef.current;
    if (callTickRef.current) { clearInterval(callTickRef.current); callTickRef.current = null; }
    setIsCallActive(false);
    if (!c.sessionId || !tenantId || !userId || !clientId) { callRef.current = { sessionId: null, startedAt: 0 }; return; }
    const seconds = Math.round((Date.now() - c.startedAt) / 1000);
    await dbUntyped.from("coordinator_sessions").update({
      ended_at: new Date().toISOString(),
      active_duration_seconds: seconds, idle_duration_seconds: 0,
    }).eq("id", c.sessionId);
    if (seconds >= MIN_SESSION_SECONDS) {
      await createDraftCoordinationEntry(tenantId, userId, clientId, c.sessionId, "phone_call", seconds);
    }
    await dbUntyped.from("coordinator_sessions").update({ billing_processed: true }).eq("id", c.sessionId);
    callRef.current = { sessionId: null, startedAt: 0 };
    setCallSeconds(0);
  }, [tenantId, userId, clientId]);

  // ── Profile-time session ──
  const startSession = useCallback(async (cId: string) => {
    if (!tenantId || !userId) return;
    const { data } = await dbUntyped.from("coordinator_sessions").insert({
      tenant_id: tenantId, user_id: userId, client_id: cId, activity_type: activityType,
      started_at: new Date().toISOString(),
      idempotency_key: `coord_${userId}_${cId}_${Date.now()}`,
    }).select("id").single();

    const now = Date.now();
    stateRef.current = {
      ...stateRef.current, sessionId: data?.id || null, clientId: cId,
      startedAt: now, activeSeconds: 0, lastActivity: now, activityType,
    };
    stateRef.current.heartbeatTimer = setInterval(() => {
      const s = stateRef.current;
      if (Date.now() - s.lastActivity < IDLE_TIMEOUT_MS) s.activeSeconds += HEARTBEAT_INTERVAL_MS / 1000;
    }, HEARTBEAT_INTERVAL_MS);
  }, [tenantId, userId, activityType]);

  const endSession = useCallback(async () => {
    const s = stateRef.current;
    if (s.heartbeatTimer) clearInterval(s.heartbeatTimer);
    if (s.idleTimer) clearTimeout(s.idleTimer);
    if (!s.sessionId || !tenantId || !userId) return;

    const totalSeconds = Math.round((Date.now() - s.startedAt) / 1000);
    const idleSeconds = Math.max(0, totalSeconds - s.activeSeconds);

    await dbUntyped.from("coordinator_sessions").update({
      ended_at: new Date().toISOString(),
      active_duration_seconds: Math.round(s.activeSeconds), idle_duration_seconds: idleSeconds,
    }).eq("id", s.sessionId);

    if (s.activeSeconds >= MIN_SESSION_SECONDS && s.clientId) {
      await createDraftCoordinationEntry(tenantId, userId, s.clientId, s.sessionId, s.activityType, s.activeSeconds);
    }

    await dbUntyped.from("coordinator_sessions").update({ billing_processed: true }).eq("id", s.sessionId);
    stateRef.current.sessionId = null;
    stateRef.current.clientId = null;
  }, [tenantId, userId]);

  const reportActivity = useCallback(() => { stateRef.current.lastActivity = Date.now(); }, []);

  useEffect(() => {
    if (!clientId || !tenantId || !userId) return;
    if (stateRef.current.clientId !== clientId) {
      if (stateRef.current.sessionId) endSession();
      startSession(clientId);
    }
    return () => { endSession(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clientId, tenantId, userId]);

  return { reportActivity, startCall, stopCall, isCallActive, callSeconds };
}

import { useEffect, useRef, useCallback, useState } from "react";
import { useAuth } from "@/contexts/AuthContext";
import { dbUntyped } from "@/integrations/supabase/db";

// Coordinator time is counted by the server (SEC11, 20261225150100). coordinator_session_start opens a session (and
// closes any other the person has open: one at a time), coordinator_session_ping says it is still live (each ping
// counts the time since the last one, at most 60 seconds), and coordinator_session_end closes it and makes the
// priced DRAFT 0106 entry. This hook only decides when to ping: every 30 seconds while the person has interacted
// with the profile in the last 2 minutes, and every 30 seconds throughout a phone call.
const IDLE_TIMEOUT_MS = 120000; // 2 minutes with no interaction: stop pinging the profile session
const HEARTBEAT_INTERVAL_MS = 30000; // ping every 30 seconds

type Rpc = (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>;
const rpc: Rpc = (fn, args) => dbUntyped.rpc(fn, args) as unknown as ReturnType<Rpc>;

async function startServerSession(clientId: string, activityType: string): Promise<string | null> {
  const { data, error } = await rpc("coordinator_session_start", { _client_id: clientId, _activity_type: activityType });
  if (error) { console.warn("Coordinator session not started:", error.message); return null; }
  return (data as string | null) ?? null;
}

async function endServerSession(sessionId: string): Promise<void> {
  const { error } = await rpc("coordinator_session_end", { _session_id: sessionId });
  if (error) console.warn("Coordinator session not ended:", error.message);
}

/** Ping; onEnded runs when the server says the session is closed (another tab started one: one open session per
 *  person), so the page stops pinging it. */
function pingServerSession(sessionId: string, onEnded: () => void): void {
  void rpc("coordinator_session_ping", { _session_id: sessionId }).then(({ error }) => {
    if (!error) return;
    if (error.message === "session_ended" || error.message === "session_not_found") onEnded();
    else console.warn("Coordinator session ping failed:", error.message);
  });
}

/** The page's tab names become the session's activity type (lowercase letters and underscores, as the server takes). */
export function activityTypeOf(name: string): string {
  const t = name.toLowerCase().replace(/[^a-z_]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40);
  return t || "profile_view";
}

/**
 * Tracks coordinator time on a client profile (active vs idle) AND ad-hoc phone calls; the server counts the time
 * and makes priced DRAFT 0106 billing entries for review. Returns:
 * - reportActivity(): call on interactions to keep the profile session "active"
 * - startCall()/stopCall(): bracket a participant phone call (its own billable entry; profile time pauses meanwhile)
 * - isCallActive, callSeconds: live call-timer state for the UI (display only: the server times the call)
 */
export function useCoordinatorSession(
  clientId: string | null | undefined,
  activityType: string = "profile_view"
) {
  const { user, tenant } = useAuth();
  const tenantId = tenant?.id;
  const userId = user?.id;

  // The profile session. `generation` changes whenever the page leaves a participant, so a start that resolves late
  // (after a switch or unmount) closes its own session instead of adopting it.
  const profile = useRef<{ sessionId: string | null; clientId: string | null; generation: number; timer: ReturnType<typeof setInterval> | null }>(
    { sessionId: null, clientId: null, generation: 0, timer: null });
  const lastActivity = useRef(0);
  const activityRef = useRef(activityType);
  activityRef.current = activityType;

  // The phone call: its own server session; the profile session is closed while it runs (one open session per person).
  const call = useRef<{ sessionId: string | null; starting: boolean; startedAt: number; timer: ReturnType<typeof setInterval> | null; tick: ReturnType<typeof setInterval> | null }>(
    { sessionId: null, starting: false, startedAt: 0, timer: null, tick: null });
  // Changes when the page leaves the participant: a call that finishes opening after that is closed at once.
  const callGeneration = useRef(0);
  const [isCallActive, setIsCallActive] = useState(false);
  const [callSeconds, setCallSeconds] = useState(0);

  const stopProfileTimer = () => {
    if (profile.current.timer) { clearInterval(profile.current.timer); profile.current.timer = null; }
  };

  const openProfile = useCallback(async (cId: string) => {
    const generation = profile.current.generation;
    const sessionId = await startServerSession(cId, activityTypeOf(activityRef.current));
    if (profile.current.generation !== generation || profile.current.clientId !== cId || call.current.sessionId || call.current.starting) {
      // The page moved on (another participant, unmount, or a call started) while this one was opening.
      if (sessionId) await endServerSession(sessionId);
      return;
    }
    profile.current.sessionId = sessionId;
    if (!sessionId) return;
    lastActivity.current = Date.now();
    stopProfileTimer();
    profile.current.timer = setInterval(() => {
      const id = profile.current.sessionId;
      if (id && Date.now() - lastActivity.current < IDLE_TIMEOUT_MS) {
        pingServerSession(id, () => {
          if (profile.current.sessionId === id) { stopProfileTimer(); profile.current.sessionId = null; }
        });
      }
    }, HEARTBEAT_INTERVAL_MS);
  }, []);

  const closeProfile = useCallback(async () => {
    stopProfileTimer();
    profile.current.generation += 1;
    const id = profile.current.sessionId;
    profile.current.sessionId = null;
    if (id) await endServerSession(id);
  }, []);

  const stopCallTimers = () => {
    if (call.current.timer) { clearInterval(call.current.timer); call.current.timer = null; }
    if (call.current.tick) { clearInterval(call.current.tick); call.current.tick = null; }
  };

  const stopCall = useCallback(async () => {
    stopCallTimers();
    const id = call.current.sessionId;
    call.current = { sessionId: null, starting: false, startedAt: 0, timer: null, tick: null };
    setIsCallActive(false);
    setCallSeconds(0);
    if (id) await endServerSession(id);
    // Back to profile time on the participant still open.
    const cId = profile.current.clientId;
    if (cId && !profile.current.sessionId) void openProfile(cId);
  }, [openProfile]);

  const startCall = useCallback(async () => {
    if (!tenantId || !userId || !clientId || call.current.sessionId || call.current.starting) return;
    const generation = callGeneration.current;
    call.current.starting = true;
    // The server closes the profile session when the call opens; stop pinging it here.
    stopProfileTimer();
    profile.current.generation += 1;
    profile.current.sessionId = null;
    const sessionId = await startServerSession(clientId, "phone_call");
    if (callGeneration.current !== generation) {
      // The page left the participant while the call was opening.
      if (sessionId) await endServerSession(sessionId);
      return;
    }
    call.current.starting = false;
    if (!sessionId) {
      const cId = profile.current.clientId;
      if (cId) void openProfile(cId);
      return;
    }
    call.current.sessionId = sessionId;
    call.current.startedAt = Date.now();
    setIsCallActive(true);
    setCallSeconds(0);
    call.current.tick = setInterval(() => {
      setCallSeconds(Math.round((Date.now() - call.current.startedAt) / 1000));
    }, 1000);
    call.current.timer = setInterval(() => {
      const id = call.current.sessionId;
      if (id) pingServerSession(id, () => { if (call.current.sessionId === id) void stopCall(); });
    }, HEARTBEAT_INTERVAL_MS);
  }, [tenantId, userId, clientId, openProfile, stopCall]);

  const reportActivity = useCallback(() => { lastActivity.current = Date.now(); }, []);

  useEffect(() => {
    if (!clientId || !tenantId || !userId) return;
    // profile.current is one object for the hook's life (its fields change, the object does not).
    const prof = profile.current;
    prof.clientId = clientId;
    prof.generation += 1;
    void openProfile(clientId);
    return () => {
      prof.clientId = null;
      callGeneration.current += 1;
      // Leaving the participant ends a call on them as well.
      if (call.current.sessionId || call.current.starting) {
        stopCallTimers();
        const id = call.current.sessionId;
        call.current = { sessionId: null, starting: false, startedAt: 0, timer: null, tick: null };
        setIsCallActive(false);
        setCallSeconds(0);
        if (id) void endServerSession(id);
      }
      void closeProfile();
    };
  }, [clientId, tenantId, userId, openProfile, closeProfile]);

  return { reportActivity, startCall, stopCall, isCallActive, callSeconds };
}

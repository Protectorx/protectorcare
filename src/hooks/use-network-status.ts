import { useState, useEffect, useCallback, useRef } from "react";
import { getQueueSummary } from "@/lib/offline/sync-queue";
import { getLastSyncAt } from "@/lib/offline/sync-engine";
import { isAnyCacheStale } from "@/lib/offline/cache";
import { onSignedInUserChange } from "@/lib/offline/owner";

interface NetworkStatus {
  isOnline: boolean;
  isReconnecting: boolean;
  pendingCount: number;
  failedCount: number;
  conflictCount: number;
  manualCount: number;
  lastSyncAt: string | null;
  staleCacheWarning: boolean;
}

export function useNetworkStatus(): NetworkStatus {
  const [isOnline, setIsOnline] = useState(navigator.onLine);
  const [isReconnecting, setIsReconnecting] = useState(false);
  const [pendingCount, setPendingCount] = useState(0);
  const [failedCount, setFailedCount] = useState(0);
  const [conflictCount, setConflictCount] = useState(0);
  const [manualCount, setManualCount] = useState(0);
  const [lastSyncAtState, setLastSyncAtState] = useState<string | null>(null);
  const [staleCacheWarning, setStaleCacheWarning] = useState(false);

  // The counts are the signed-in user's own (getQueueSummary, isAnyCacheStale). Only the latest refresh may
  // set them, so one started for the previous user that finishes after a sign-in change is dropped (H2).
  const refreshSeq = useRef(0);
  const refreshCounts = useCallback(async () => {
    const seq = ++refreshSeq.current;
    try {
      const summary = await getQueueSummary();
      if (seq !== refreshSeq.current) return;
      setPendingCount(summary.pending + summary.syncing);
      setFailedCount(summary.failed);
      setConflictCount(summary.conflict);
      setManualCount(summary.manual);
      setLastSyncAtState(getLastSyncAt());
      const stale = await isAnyCacheStale();
      if (seq !== refreshSeq.current) return;
      setStaleCacheWarning(stale);
    } catch { /* keep the last counts */ }
  }, []);

  // Another user signed in (or out): recount at once instead of showing the previous user's for up to 5s.
  useEffect(() => onSignedInUserChange(() => { void refreshCounts(); }), [refreshCounts]);

  useEffect(() => {
    const handleOnline = () => {
      setIsReconnecting(true);
      setIsOnline(true);
      // Brief reconnecting state
      setTimeout(() => setIsReconnecting(false), 3000);
    };
    const handleOffline = () => {
      setIsOnline(false);
      setIsReconnecting(false);
    };

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);

    refreshCounts();
    const interval = setInterval(refreshCounts, 5000);

    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
      clearInterval(interval);
    };
  }, [refreshCounts]);

  return { isOnline, isReconnecting, pendingCount, failedCount, conflictCount, manualCount, lastSyncAt: lastSyncAtState, staleCacheWarning };
}

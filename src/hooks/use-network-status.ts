import { useState, useEffect, useCallback } from "react";
import { getQueueSummary } from "@/lib/offline/sync-queue";
import { getLastSyncAt } from "@/lib/offline/sync-engine";
import { isAnyCacheStale } from "@/lib/offline/cache";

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

  const refreshCounts = useCallback(async () => {
    try {
      const summary = await getQueueSummary();
      setPendingCount(summary.pending + summary.syncing);
      setFailedCount(summary.failed);
      setConflictCount(summary.conflict);
      setManualCount(summary.manual);
      setLastSyncAtState(getLastSyncAt());
      const stale = await isAnyCacheStale();
      setStaleCacheWarning(stale);
    } catch {}
  }, []);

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

import { useNetworkStatus } from "@/hooks/use-network-status";
import { WifiOff, RefreshCw, AlertCircle, CheckCircle2, Wifi, Clock, ChevronDown, RotateCcw } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { processSyncQueue } from "@/lib/offline/sync-engine";
import { refreshAllCaches } from "@/lib/offline/cache";
import { getQueueItems, retryFailedItem } from "@/lib/offline/sync-queue";
import { useState, useEffect } from "react";
import type { SyncQueueItem } from "@/lib/offline/db";
import { useAuth } from "@/contexts/AuthContext";

export function OfflineIndicator() {
  const { isOnline, isReconnecting, pendingCount, failedCount, conflictCount, manualCount, lastSyncAt, staleCacheWarning } = useNetworkStatus();
  const { tenant } = useAuth();
  const [syncing, setSyncing] = useState(false);
  const [showQueue, setShowQueue] = useState(false);
  const [queueItems, setQueueItems] = useState<SyncQueueItem[]>([]);

  const handleManualSync = async () => {
    setSyncing(true);
    try {
      await processSyncQueue();
      if (tenant?.id) {
        await refreshAllCaches(tenant.id);
      }
    } finally {
      setSyncing(false);
    }
  };

  const loadQueueItems = async () => {
    const items = await getQueueItems();
    setQueueItems(items);
  };

  useEffect(() => {
    if (showQueue) loadQueueItems();
  }, [showQueue]);

  const handleRetry = async (tempId: string) => {
    await retryFailedItem(tempId);
    await loadQueueItems();
    handleManualSync();
  };

  const totalIssues = pendingCount + failedCount + conflictCount + manualCount;

  // Nothing to show when online with no issues and no stale cache
  if (isOnline && !isReconnecting && totalIssues === 0 && !staleCacheWarning) return null;

  const formatTime = (iso: string) => {
    const d = new Date(iso);
    const mins = Math.round((Date.now() - d.getTime()) / 60000);
    if (mins < 1) return "just now";
    if (mins < 60) return `${mins}m ago`;
    return `${Math.round(mins / 60)}h ago`;
  };

  // Group queue items by table
  const grouped = queueItems.reduce((acc, item) => {
    const key = item.table;
    if (!acc[key]) acc[key] = [];
    acc[key].push(item);
    return acc;
  }, {} as Record<string, SyncQueueItem[]>);

  const hasStaleItems = queueItems.some(item => {
    const age = Date.now() - new Date(item.created_at).getTime();
    return age > 24 * 60 * 60 * 1000;
  });

  return (
    <>
      <button
        onClick={() => {
          if (totalIssues > 0) {
            setShowQueue(true);
          } else if (staleCacheWarning) {
            handleManualSync();
          }
        }}
        className={`flex shrink-0 items-center gap-1.5 px-2 sm:gap-2 sm:px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${
          !isOnline
            ? "bg-warning/15 text-warning-emphasis border border-warning/15"
            : isReconnecting
            ? "bg-info/15 text-info border border-info/15 animate-pulse"
            : failedCount > 0 || conflictCount > 0 || manualCount > 0
            ? "bg-destructive/10 text-destructive border border-destructive/30"
            : staleCacheWarning
            ? "bg-warning/15 text-warning-emphasis border border-warning/15"
            : "bg-primary/10 text-primary border border-primary/30"
        }`}
      >
        {!isOnline ? (
          <>
            <WifiOff className="h-3.5 w-3.5" />
            <span>Offline</span>
            {pendingCount > 0 && (
              <Badge variant="secondary" className="text-[10px] px-1.5 py-0">{pendingCount} queued</Badge>
            )}
            {/* Phones: the header has no room for it — the queue view (tap) shows the detail. */}
            {lastSyncAt && <span className="hidden text-[10px] opacity-70 sm:inline">Last sync: {formatTime(lastSyncAt)}</span>}
          </>
        ) : isReconnecting ? (
          <>
            <Wifi className="h-3.5 w-3.5" />
            <span>Reconnecting…</span>
          </>
        ) : failedCount > 0 || conflictCount > 0 ? (
          <>
            <AlertCircle className="h-3.5 w-3.5" />
            <span>{failedCount + conflictCount + manualCount} need attention</span>
            <Button variant="ghost" size="sm" className="h-5 px-2 text-[10px]" onClick={(e) => { e.stopPropagation(); handleManualSync(); }} disabled={syncing}>
              <RefreshCw className={`h-3 w-3 mr-1 ${syncing ? "animate-spin" : ""}`} />Retry
            </Button>
            <ChevronDown className="h-3 w-3 opacity-50" />
          </>
        ) : pendingCount > 0 ? (
          <>
            <RefreshCw className={`h-3.5 w-3.5 ${syncing ? "animate-spin" : ""}`} />
            <span>Syncing {pendingCount}…</span>
          </>
        ) : staleCacheWarning ? (
          <>
            {syncing ? (
              <>
                <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                <span>Refreshing cache…</span>
              </>
            ) : (
              <>
                <Clock className="h-3.5 w-3.5" />
                <span className="sm:hidden">Cache &gt;24h old</span>
                <span className="hidden sm:inline">Cache stale &gt;24h — tap to refresh</span>
              </>
            )}
          </>
        ) : null}
      </button>

      {/* Queue Detail Modal */}
      <Dialog open={showQueue} onOpenChange={setShowQueue}>
        <DialogContent className="max-w-lg max-h-[80vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base">
              <RefreshCw className="h-4 w-4" /> Sync Queue
              {lastSyncAt && <span className="text-xs font-normal text-muted-foreground ml-auto">Last sync: {formatTime(lastSyncAt)}</span>}
            </DialogTitle>
          </DialogHeader>

          {hasStaleItems && (
            <div className="flex items-center gap-2 px-3 py-2 rounded-md bg-destructive/10 text-destructive border border-destructive/30 text-xs">
              <AlertCircle className="h-3.5 w-3.5" />
              Critical items queued for &gt;24 hours — sync immediately
            </div>
          )}

          {queueItems.length === 0 ? (
            <p className="text-center py-8 text-muted-foreground text-sm">Queue is empty — all synced</p>
          ) : (
            <div className="space-y-3">
              {Object.entries(grouped).map(([table, items]) => (
                <div key={table}>
                  <h4 className="text-xs font-semibold text-muted-foreground uppercase mb-1.5">{table.replace(/_/g, " ")} ({items.length})</h4>
                  <div className="space-y-1.5">
                    {items.map(item => {
                      const age = Date.now() - new Date(item.created_at).getTime();
                      const isOld = age > 24 * 60 * 60 * 1000;
                      return (
                        <div key={item.temp_id} className={`flex items-center gap-2 p-2 rounded-md border text-xs ${isOld ? "border-destructive/40 bg-destructive/5" : "border-border"}`}>
                          <SyncStatusBadge status={
                            item.status === "pending" ? "queued"
                            : item.status === "syncing" ? "syncing"
                            : item.status === "synced" ? "synced"
                            : item.status === "conflict" ? "conflict"
                            : item.status === "manual_intervention" ? "manual"
                            : "failed"
                          } />
                          <div className="flex-1 min-w-0">
                            <p className="truncate font-medium">{item.action} • {item.payload?.id?.slice(0, 8) || "—"}</p>
                            <p className="text-muted-foreground truncate">{formatTime(item.created_at)}{item.last_error ? ` • ${item.last_error}` : ""}</p>
                          </div>
                          {(item.status === "failed" || item.status === "conflict" || item.status === "manual_intervention") && (
                            <Button variant="ghost" size="icon" className="h-6 w-6" onClick={() => handleRetry(item.temp_id)}>
                              <RotateCcw className="h-3 w-3" />
                            </Button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="flex justify-end pt-2">
            <Button size="sm" onClick={handleManualSync} disabled={syncing}>
              <RefreshCw className={`h-3.5 w-3.5 mr-1.5 ${syncing ? "animate-spin" : ""}`} />
              Sync All
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

/**
 * Small inline badge showing queue status for individual items.
 */
export function SyncStatusBadge({ status }: { status: "queued" | "syncing" | "synced" | "failed" | "conflict" | "manual" }) {
  const config = {
    queued: { icon: WifiOff, label: "Queued", variant: "secondary" as const },
    syncing: { icon: RefreshCw, label: "Syncing", variant: "secondary" as const },
    synced: { icon: CheckCircle2, label: "Synced", variant: "default" as const },
    failed: { icon: AlertCircle, label: "Failed", variant: "destructive" as const },
    conflict: { icon: AlertCircle, label: "Conflict", variant: "destructive" as const },
    manual: { icon: AlertCircle, label: "Review", variant: "destructive" as const },
  };
  const c = config[status];
  return (
    <Badge variant={c.variant} className="text-[10px] gap-1">
      <c.icon className={`h-2.5 w-2.5 ${status === "syncing" ? "animate-spin" : ""}`} />
      {c.label}
    </Badge>
  );
}

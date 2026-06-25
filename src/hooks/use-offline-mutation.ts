import { useMutation, useQueryClient } from "@tanstack/react-query";
import { enqueueWrite } from "@/lib/offline/sync-queue";
import { processSyncQueue } from "@/lib/offline/sync-engine";
import { toast } from "sonner";

/**
 * Offline-aware mutation hook.
 * When online: tries direct Supabase write, falls back to queue on failure.
 * When offline: enqueues write and shows "queued" status.
 */
export function useOfflineMutation(params: {
  table: string;
  action: "insert" | "update";
  invalidateKeys?: string[][];
  onSuccess?: () => void;
  userId?: string;
  tenantId?: string;
  shiftId?: string;
}) {
  const qc = useQueryClient();

  return useMutation({
    mutationFn: async (data: {
      tempId: string;
      payload: Record<string, any>;
      dependsOn?: string;
      onlineFn?: () => Promise<any>; // Direct Supabase call for online mode
    }) => {
      const isOnline = navigator.onLine;

      if (isOnline && data.onlineFn) {
        try {
          const result = await data.onlineFn();
          return { mode: "online" as const, result };
        } catch (err) {
          // Network failed mid-request — fall through to queue
          console.warn("Online write failed, queuing offline:", err);
        }
      }

      // Enqueue for offline/fallback
      await enqueueWrite({
        table: params.table,
        action: params.action,
        payload: data.payload,
        tempId: data.tempId,
        dependsOn: data.dependsOn,
        userId: params.userId,
        tenantId: params.tenantId,
        shiftId: params.shiftId,
      });

      // Attempt immediate sync if online
      if (isOnline) {
        setTimeout(() => processSyncQueue(), 500);
      }

      return { mode: "queued" as const };
    },
    onSuccess: (result) => {
      if (params.invalidateKeys) {
        params.invalidateKeys.forEach(key => qc.invalidateQueries({ queryKey: key }));
      }

      if (result.mode === "queued") {
        toast.info("Action queued — will sync when connected", {
          icon: "📶",
          duration: 3000,
        });
      }

      params.onSuccess?.();
    },
    onError: (err: Error) => {
      toast.error(err.message);
    },
  });
}

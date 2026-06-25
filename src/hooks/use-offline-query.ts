import { useQuery, type UseQueryOptions } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { offlineDb } from "@/lib/offline/db";

/**
 * Offline-aware query hook.
 * Returns cached data from IndexedDB immediately, fetches from network in background.
 * Falls back to cache-only when offline.
 */
export function useOfflineQuery<T>(params: {
  queryKey: any[];
  queryFn: () => Promise<T>;
  cacheTable: string; // Dexie table name
  cacheFilter?: (item: any) => boolean;
  enabled?: boolean;
}) {
  const [cachedData, setCachedData] = useState<T | undefined>(undefined);
  const isOnline = navigator.onLine;

  // Load from IndexedDB immediately
  useEffect(() => {
    async function loadCache() {
      try {
        const table = (offlineDb as any)[params.cacheTable];
        if (!table) return;
        let data = await table.toArray();
        if (params.cacheFilter) {
          data = data.filter(params.cacheFilter);
        }
        setCachedData(data as T);
      } catch {}
    }
    if (params.enabled !== false) loadCache();
  }, [params.cacheTable, params.enabled]);

  // Use React Query for network fetch
  const query = useQuery({
    queryKey: params.queryKey,
    queryFn: params.queryFn,
    enabled: (params.enabled !== false) && isOnline,
    staleTime: 30_000,
    retry: isOnline ? 2 : 0,
  });

  // Return network data if available, otherwise cached
  return {
    ...query,
    data: query.data ?? cachedData,
    isOffline: !isOnline,
    isCached: !query.data && !!cachedData,
  };
}

import { useQuery, type QueryKey } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useAuth } from "@/contexts/AuthContext";
import { readOwnCache, type ReadCacheRows } from "@/lib/offline/own-data";
import type { ReadCacheTable } from "@/lib/offline/db";

/**
 * Offline-aware query hook.
 * Returns cached data from IndexedDB immediately, fetches from network in background.
 * Falls back to cache-only when offline.
 * The cached copy is the signed-in user's own only (task #12 H2, own-data.ts readOwnCache): on a shared
 * device another login's cached rows are never returned, and the copy is reloaded when the user changes.
 */
export function useOfflineQuery<T, K extends ReadCacheTable = ReadCacheTable>(params: {
  queryKey: QueryKey;
  queryFn: () => Promise<T>;
  cacheTable: K; // read-cache table name
  cacheFilter?: (item: ReadCacheRows[K]) => boolean;
  enabled?: boolean;
}) {
  const { user } = useAuth();
  const uid = user?.id ?? null;
  const [cachedData, setCachedData] = useState<T | undefined>(undefined);
  const isOnline = navigator.onLine;
  // The latest filter, without reloading the cache on every render (callers pass inline functions).
  const cacheFilter = useRef(params.cacheFilter);
  cacheFilter.current = params.cacheFilter;

  // Load from IndexedDB immediately
  useEffect(() => {
    let active = true;
    setCachedData(undefined);
    async function loadCache() {
      try {
        let data = await readOwnCache(params.cacheTable, uid);
        const filter = cacheFilter.current;
        if (filter) {
          data = data.filter(filter);
        }
        if (active) setCachedData(data as unknown as T);
      } catch { /* no cached copy */ }
    }
    if (params.enabled !== false) loadCache();
    return () => { active = false; };
  }, [params.cacheTable, params.enabled, uid]);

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

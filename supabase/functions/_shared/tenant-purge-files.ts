// Pure helpers for billing/purge-files (vitest loads this): group claimed files by bucket and cut them into
// Storage API remove() calls.

export interface PendingPurgeFile {
  purge_id: string;
  bucket_id: string;
  name: string;
  attempts: number;
}

/** At most this many paths per Storage API remove() call. */
export const PURGE_REMOVE_CHUNK = 100;

/** The claimed files as [bucket, paths in chunks] pairs, buckets in a stable order, each path once. */
export function purgeBatches(rows: PendingPurgeFile[], chunk = PURGE_REMOVE_CHUNK): Array<[string, string[]]> {
  const byBucket = new Map<string, Set<string>>();
  for (const r of rows) {
    if (!r?.bucket_id || !r?.name) continue;
    const set = byBucket.get(r.bucket_id) ?? new Set<string>();
    set.add(r.name);
    byBucket.set(r.bucket_id, set);
  }
  const out: Array<[string, string[]]> = [];
  for (const bucket of [...byBucket.keys()].sort()) {
    const names = [...byBucket.get(bucket)!].sort();
    for (let i = 0; i < names.length; i += Math.max(1, chunk)) out.push([bucket, names.slice(i, i + Math.max(1, chunk))]);
  }
  return out;
}

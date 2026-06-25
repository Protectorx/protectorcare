/**
 * Guarded Supabase Client
 * 
 * In development mode, intercepts direct .insert/.update/.delete calls
 * and logs warnings to encourage use of migrateMutation() instead.
 * 
 * In production, allows writes but logs for monitoring.
 */

const IS_DEV = import.meta.env.DEV;

// Track mutation call sites for debugging
const mutationWarnings = new Map<string, number>();

/**
 * Log a warning when direct mutation is detected.
 */
export function warnDirectMutation(table: string, action: string): void {
  const key = `${table}.${action}`;
  const count = (mutationWarnings.get(key) || 0) + 1;
  mutationWarnings.set(key, count);

  if (IS_DEV) {
    console.warn(
      `⚠️ [GuardedSupabase] Direct ${action} on "${table}" detected. ` +
      `Use migrateMutation("${table}", "${action}", payload) instead. ` +
      `(${count} occurrences)`
    );
  }
}

/**
 * Get a report of all direct mutation warnings.
 */
export function getMutationReport(): Record<string, number> {
  return Object.fromEntries(mutationWarnings);
}

/**
 * Check if there are any unguarded mutations.
 */
export function hasUnguardedMutations(): boolean {
  return mutationWarnings.size > 0;
}

/**
 * Reset mutation tracking (useful for tests).
 */
export function resetMutationTracking(): void {
  mutationWarnings.clear();
}

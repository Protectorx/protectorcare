/**
 * Supabase escape-hatch helpers — TEMPORARY TYPE DEBT.
 *
 * The generated `types.ts` (`Database`) lags behind the live schema: several
 * tables and RPC functions added in recent migrations are not yet in it.
 * Until types are regenerated, calls to those tables/functions don't
 * type-check, so the codebase had ~280 scattered casts.
 *
 * This module replaces those scattered casts with two centralized helpers.
 *
 * Paydown path:
 *   1. supabase gen types typescript --project-id <id> > src/integrations/supabase/types.ts
 *   2. Grep for `dbUntyped` / `dbRpc`; migrate each back to the typed client.
 *   3. Delete this file.
 *
 * Rules:
 *   - Do NOT use these for tables/RPCs that ARE in `Database`. Use the typed
 *     `supabase` client directly so you keep full type safety.
 *   - Every use of `dbUntyped` / `dbRpc` is, by definition, tracked tech debt.
 */
import { supabase } from "./client";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const dbUntyped = supabase as any;

export function dbRpc<T = unknown>(
  fn: string,
  args?: Record<string, unknown>,
): Promise<{ data: T | null; error: { message: string } | null }> {
  // supabase.rpc() returns a PostgREST builder: a lazy thenable with no .catch/.finally that only
  // sends the request when something calls .then(). The old `as Promise` cast hid that, so
  // `dbRpc(...).catch(...)` threw "dbRpc(...).catch is not a function" (E2E #9: every Knowledge Hub
  // article crashed) and a bare `void dbRpc(...)` never ran at all. Promise.resolve() adopts the
  // builder — the request is sent now — and hands back a real Promise, so the declared type is true.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return Promise.resolve((supabase.rpc as any)(fn, args));
}

import type { Query } from "@tanstack/react-query";

/**
 * Fetch failures must never look like "nothing here". Every queryFn throws its Supabase error
 * (audit 2026-09: 176 fetchers used to discard it); this module turns the thrown value into a
 * sentence and decides when the app-wide toast should fire.
 *
 * Screens that render their own error state (QueryError) mark the query with
 * `meta: { errorInline: true }` so the user is not told twice.
 */
export function queryErrorMessage(err: unknown): string {
  if (!err) return "Unknown error";
  if (typeof err === "string") return err;
  const e = err as { message?: unknown; details?: unknown; hint?: unknown; code?: unknown };
  const msg = typeof e.message === "string" && e.message.trim() ? e.message.trim() : null;
  if (msg && /Failed to fetch|NetworkError|Load failed/i.test(msg)) {
    return "The server could not be reached. Check your connection and try again.";
  }
  if (e.code === "42501" || (msg && /permission denied/i.test(msg))) {
    return `You don't have access to this data${msg ? ` (${msg})` : ""}.`;
  }
  if (e.code === "PGRST301" || (msg && /JWT expired/i.test(msg))) {
    return "Your session has expired — sign in again.";
  }
  return msg ?? "Unknown error";
}

export interface QueryErrorMeta {
  /** The screen shows its own error state for this query; skip the global toast. */
  errorInline?: boolean;
  /** Short noun for the global toast ("invoices", "participants"). */
  what?: string;
}

/** Whether the app-wide toast should be shown for this failed query. */
export function shouldToastQueryError(query: Pick<Query, "meta">): boolean {
  const meta = (query.meta ?? {}) as QueryErrorMeta;
  return !meta.errorInline;
}

export function queryErrorToast(err: unknown, query: Pick<Query, "meta" | "queryHash">): { id: string; title: string; description: string } {
  const meta = (query.meta ?? {}) as QueryErrorMeta;
  return {
    id: `query-error:${query.queryHash}`,
    title: meta.what ? `Couldn't load ${meta.what}` : "Couldn't load some data on this page",
    description: `${queryErrorMessage(err)} What you see may be incomplete — retry before acting on it.`,
  };
}

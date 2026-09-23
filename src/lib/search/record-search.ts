/**
 * Record search — the RPC half of GlobalSearch.
 *
 * Calls public.global_search(_q text, _limit int) — SECURITY INVOKER, so what comes back is exactly
 * what the caller's RLS lets them read (no client-supplied tenant id; see
 * supabase/migrations/20260923120000_global_search.sql). Failures are THROWN, not swallowed — the
 * component decides how to surface them.
 */
import { dbUntyped } from "@/integrations/supabase/db";

export type RecordKind = "client" | "employee" | "care_plan" | "invoice";

export interface RecordHit {
  kind: RecordKind | string;
  id: string;
  title: string;
  subtitle: string | null;
  route: string;
}

export interface RecordGroup {
  kind: string;
  label: string;
  items: RecordHit[];
}

/** Below this the RPC is not called at all (the SQL also refuses < 2 chars). */
export const MIN_RECORD_QUERY = 2;
/** Mirrors the SQL's length cap so the wire query and the executed query are the same string. */
export const MAX_RECORD_QUERY = 100;

export const KIND_LABELS: Record<string, string> = {
  client: "Clients",
  employee: "Staff",
  care_plan: "Care plans",
  invoice: "Invoices",
};
const KIND_ORDER = ["client", "employee", "care_plan", "invoice"];

export function prepareRecordQuery(raw: string): string {
  return (raw ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_RECORD_QUERY);
}

export function isAbortError(e: unknown): boolean {
  if (!e || typeof e !== "object") return false;
  const err = e as { name?: string; message?: string; code?: string };
  return err.name === "AbortError" || err.code === "20" || /abort/i.test(err.message ?? "");
}

export async function searchRecords(
  rawQuery: string,
  opts: { limit?: number; signal?: AbortSignal } = {},
): Promise<RecordHit[]> {
  const q = prepareRecordQuery(rawQuery);
  if (q.length < MIN_RECORD_QUERY) return [];
  let builder = dbUntyped.rpc("global_search", { _q: q, _limit: opts.limit ?? 20 });
  if (opts.signal && typeof builder.abortSignal === "function") builder = builder.abortSignal(opts.signal);
  const { data, error } = await builder;
  if (error) throw error;
  return ((data ?? []) as RecordHit[]).filter((r) => r && r.id && r.route);
}

/** Group hits by kind in a stable display order (clients, staff, care plans, invoices, then others). */
export function groupRecordHits(hits: readonly RecordHit[]): RecordGroup[] {
  const byKind = new Map<string, RecordHit[]>();
  for (const h of hits) {
    const list = byKind.get(h.kind) ?? [];
    list.push(h);
    byKind.set(h.kind, list);
  }
  const rank = (k: string) => {
    const i = KIND_ORDER.indexOf(k);
    return i === -1 ? KIND_ORDER.length : i;
  };
  const kinds = [...byKind.keys()].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  return kinds.map((kind) => ({
    kind,
    label: KIND_LABELS[kind] ?? kind.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase()),
    items: byKind.get(kind) ?? [],
  }));
}

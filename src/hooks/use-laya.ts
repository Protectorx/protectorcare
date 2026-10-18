// Laya decisions — data hooks. Reads are RLS-scoped (managers / admins of the tenant); writes are RPCs.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { dbRpc, dbUntyped } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { edgeFunctionMessage } from "@/lib/edge-function-error";
import { layaRpcError, type LayaCheckFailures, type LayaDecision, type LayaSettings, type LayaStatusReport } from "@/lib/laya";

const DECISION_COLS =
  "id, tenant_id, feature, schema_name, source_table, source_id, context_table, context_id, mode, status, error_code, error_detail, " +
  "suggestions, flags, notes, model, latency_ms, long_text, review_status, review_note, reviewed_at, created_at, completed_at";

async function rpc<T>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await dbRpc<T>(fn, args);
  if (error) throw new Error(layaRpcError(error as { message?: string; hint?: string }));
  return data as T;
}

export function useLayaSettings(enabled = true) {
  const { tenantId } = useAuth();
  return useQuery({
    queryKey: ["laya_settings", tenantId],
    enabled: enabled && !!tenantId,
    meta: { errorInline: true },
    queryFn: () => rpc<LayaSettings>("laya_settings_get"),
    staleTime: 30_000,
  });
}

/** Whether the sidebar offers the Laya review queue: Laya is switched on for the tenant. A plain RLS read
 *  (laya_settings_read shows the row to the tenant's staff only), so anyone else gets no link. A failed
 *  read is announced by the app-wide query toast, not hidden. */
export function useLayaNavVisible(enabled: boolean): boolean {
  const { tenantId } = useAuth();
  const q = useQuery({
    queryKey: ["laya_nav", tenantId],
    enabled: enabled && !!tenantId,
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("laya_settings").select("enabled").eq("tenant_id", tenantId).maybeSingle();
      if (error) throw new Error(error.message);
      return (data as { enabled?: boolean } | null)?.enabled === true;
    },
    staleTime: 5 * 60_000,
  });
  return q.data === true;
}

export function useUpdateLayaSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (s: Pick<LayaSettings, "enabled" | "mode" | "features"> & { overrides: Record<string, number> }) =>
      rpc<LayaSettings>("laya_update_settings", { _enabled: s.enabled, _mode: s.mode, _features: s.features, _thresholds: s.overrides }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["laya_settings"] });
      qc.invalidateQueries({ queryKey: ["laya_nav"] });
      qc.invalidateQueries({ queryKey: ["laya_decision_log"] });
      toast.success("Laya settings saved");
    },
    onError: (e: Error) => toast.error(e.message),
  });
}

/** laya-status edge function. `probe` runs one fixed, person-free test question (admins only). */
async function fetchStatus(probe: boolean): Promise<LayaStatusReport> {
  const { data, error } = await supabase.functions.invoke("laya-status", { body: { action: probe ? "probe" : "status" } });
  if (error) throw new Error(await edgeFunctionMessage(error, data, "Couldn't check the Laya connection."));
  return data as LayaStatusReport;
}

export function useLayaStatus(enabled = true) {
  const { tenantId } = useAuth();
  return useQuery({
    queryKey: ["laya_status", tenantId],
    enabled: enabled && !!tenantId,
    meta: { errorInline: true },
    queryFn: () => fetchStatus(false),
    staleTime: 60_000,
    retry: false,
  });
}

export function useLayaProbe() {
  const qc = useQueryClient();
  const { tenantId } = useAuth();
  return useMutation({
    mutationFn: () => fetchStatus(true),
    onSuccess: (r) => qc.setQueryData(["laya_status", tenantId], r),
    onError: (e: Error) => toast.error(e.message),
  });
}

/** Decisions (Suggest mode only — Shadow decisions stay off the working screens) for some records. */
export function useLayaDecisions(sourceTable: string, ids: string[], by: "source_id" | "context_id" = "source_id", enabled = true) {
  const { tenantId } = useAuth();
  const key = [...ids].sort().join(",");
  return useQuery({
    queryKey: ["laya_decisions", tenantId, sourceTable, by, key],
    enabled: enabled && !!tenantId && ids.length > 0,
    meta: { errorInline: true },
    queryFn: async () => {
      let q = dbUntyped.from("laya_decisions").select(DECISION_COLS).eq("mode", "suggest").order("created_at", { ascending: false }).limit(500);
      q = by === "source_id" ? q.eq("source_table", sourceTable).in("source_id", ids) : q.eq("context_table", sourceTable).in("context_id", ids);
      const { data, error } = await q;
      if (error) throw error;
      return (data ?? []) as LayaDecision[];
    },
    refetchInterval: 20_000,
  });
}

export function useReviewLayaDecision() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (a: { id: string; outcome: "accepted" | "overridden" | "dismissed"; final?: Record<string, unknown> | null; note?: string | null }) =>
      rpc<{ ok: boolean }>("laya_review_decision", { _decision_id: a.id, _outcome: a.outcome, _final: a.final ?? null, _note: a.note ?? null }),
    onSuccess: () => {
      for (const k of ["laya_decisions", "laya_review_queue", "laya_decision_log"]) qc.invalidateQueries({ queryKey: [k] });
    },
    onError: (e: Error) => toast.error(e.message),
  });
}

/** Apply a Helpdesk suggestion and record "accepted" in one server call. The server re-checks raise-only
 *  against the ticket's priority as it is now (laya_apply_helpdesk_suggestion), so a stale "high" can
 *  never lower a ticket someone has since made "urgent". */
export function useApplyLayaHelpdeskSuggestion() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (a: { id: string; kinds: Array<"priority" | "category">; note?: string | null }) =>
      rpc<unknown>("laya_apply_helpdesk_suggestion", { _decision_id: a.id, _kinds: a.kinds, _note: a.note ?? null }),
    onSuccess: () => {
      for (const k of ["laya_decisions", "laya_decision_log", "helpdesk_queue", "helpdesk_ticket", "helpdesk_mine"]) qc.invalidateQueries({ queryKey: [k] });
      toast.success("Request updated.");
    },
    onError: (e: Error) => {
      // A refused (stale) suggestion: refresh, so the panel stops offering it.
      for (const k of ["laya_decisions", "helpdesk_ticket"]) qc.invalidateQueries({ queryKey: [k] });
      toast.error(e.message);
    },
  });
}

/** Checks behind the review queue that failed or never answered (last 7 days) — counts and the latest
 *  reason only. */
export function useLayaCheckFailures(enabled = true) {
  const { tenantId } = useAuth();
  return useQuery({
    queryKey: ["laya_check_failures", tenantId],
    enabled: enabled && !!tenantId,
    meta: { errorInline: true },
    queryFn: () => rpc<LayaCheckFailures>("laya_check_failures", { _days: 7 }),
    refetchInterval: 60_000,
  });
}

export interface LayaQueueItem {
  id: string; feature: string; flags: string[]; suggestions: LayaDecision["suggestions"]; model: string | null; long_text: boolean | null;
  created_at: string; review_status: LayaDecision["review_status"]; reviewed_at: string | null; review_note: string | null;
  source_table: string; source_id: string; subject: string | null; excerpt: string | null; link: string | null;
  answers: Record<string, { type: string; p_true?: number; answer_confidence?: number }> | null;
}

export function useLayaReviewQueue(includeReviewed: boolean) {
  const { tenantId } = useAuth();
  return useQuery({
    queryKey: ["laya_review_queue", tenantId, includeReviewed],
    enabled: !!tenantId,
    meta: { errorInline: true },
    queryFn: () => rpc<LayaQueueItem[]>("laya_review_queue", { _include_reviewed: includeReviewed }),
    refetchInterval: 30_000,
  });
}

export interface LayaLog {
  counts: { total: number; done: number; error: number; pending: number; flagged: number; reviewed: number; accepted: number };
  items: Array<Pick<LayaDecision, "id" | "feature" | "mode" | "status" | "error_code" | "error_detail" | "flags" | "suggestions" | "model" | "latency_ms" | "review_status" | "created_at">>;
}

export function useLayaDecisionLog(enabled: boolean) {
  const { tenantId } = useAuth();
  return useQuery({
    queryKey: ["laya_decision_log", tenantId],
    enabled: enabled && !!tenantId,
    meta: { errorInline: true },
    queryFn: () => rpc<LayaLog>("laya_decision_log", { _limit: 50 }),
    refetchInterval: 60_000,
  });
}

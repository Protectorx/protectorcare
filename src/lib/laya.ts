// Laya decisions — browser-side types, labels and the small rules every screen shares.
// Server: supabase/migrations/20261019150000_laya_decisions.sql, supabase/functions/laya-engine,
// supabase/functions/laya-status. Laya's answers are suggestions for a person; nothing here applies one.
import { LAYA_THRESHOLD_DEFAULTS, type LayaThresholdKey } from "../../supabase/functions/_shared/laya";

export { LAYA_THRESHOLD_DEFAULTS };
export type { LayaThresholdKey };

export type LayaFeatureKey = "family_chat" | "helpdesk" | "care_note" | "feedback" | "document" | "agent_events";
export type LayaFlag = "urgent" | "safety" | "churn" | "possible_incident" | "doc_type_mismatch";
export type LayaSuggestionKind = "priority" | "category" | "department" | "document_type";

export interface LayaSuggestion {
  kind: LayaSuggestionKind;
  value: string;
  current: string | null;
  confidence: number;
  threshold: number;
  question: string;
}

export interface LayaDecision {
  id: string;
  tenant_id: string;
  feature: Exclude<LayaFeatureKey, "agent_events">;
  schema_name: string;
  source_table: string;
  source_id: string;
  context_table: string | null;
  context_id: string | null;
  mode: "shadow" | "suggest";
  status: "pending" | "done" | "error";
  error_code: string | null;
  error_detail: string | null;
  suggestions: LayaSuggestion[];
  flags: LayaFlag[];
  notes: string[];
  model: string | null;
  latency_ms: number | null;
  long_text: boolean | null;
  review_status: "accepted" | "overridden" | "dismissed" | null;
  review_note: string | null;
  reviewed_at: string | null;
  created_at: string;
  completed_at: string | null;
}

export interface LayaSettings {
  enabled: boolean;
  mode: "shadow" | "suggest";
  features: Record<LayaFeatureKey, boolean>;
  thresholds: Record<LayaThresholdKey, number>;
  overrides: Partial<Record<LayaThresholdKey, number>>;
  defaults: Record<LayaThresholdKey, number>;
  ai_module_enabled: boolean;
  can_manage: boolean;
  agent: { id: string; status: string } | null;
  updated_at: string | null;
  updated_by_name: string | null;
}

export interface LayaHealthOk { ok: true; status: string; loaded: string[]; revisions: Record<string, string | null>; device: string | null; latency_ms: number }
export interface LayaHealthFail { ok: false; code: string; detail: string; upstream_status?: number }
export interface LayaStatusReport {
  configured: boolean;
  detail: string | null;
  host: string | null;
  region: string | null;
  model: string | null;
  timeout_ms: number | null;
  health: LayaHealthOk | LayaHealthFail | null;
  healthy: boolean;
  model_loaded: boolean | null;
  probe: null | { ok: true; latency_ms: number; model: string; p_true: number } | { ok: false; code: string; detail: string };
  checked_at: string;
}

export const LAYA_FEATURES: Array<{ key: LayaFeatureKey; label: string; help: string }> = [
  { key: "family_chat", label: "Live Chat urgency", help: "Each family message is checked for urgency or a safety concern and a likely team. Staff see a badge; Laya never replies or changes the chat." },
  { key: "helpdesk", label: "Helpdesk triage", help: "New requests get a suggested category and, only ever upwards, a suggested priority. Staff apply or ignore it." },
  { key: "care_note", label: "Incident check on shift notes", help: "Shift and progress notes that may describe an incident with no incident lodged go to the review queue. Laya never lodges or skips an incident." },
  { key: "feedback", label: "Incident check on feedback", help: "Feedback and complaints that may describe harm go to the review queue." },
  { key: "document", label: "Document type check", help: "Uploaded documents get a suggested type, flagged when it differs from what was filed. Laya never marks a document verified." },
  { key: "agent_events", label: "Agent events", help: "Runs the Laya agent on agent events (inbound communications, document and feedback events). Its suggestions go to Agents → Approvals." },
];

export const LAYA_THRESHOLDS: Array<{ key: LayaThresholdKey; label: string; help: string }> = [
  { key: "urgent", label: "Possibly urgent", help: "Probability of the top urgency level. Flags chat and helpdesk requests; suggests 'urgent'." },
  { key: "high", label: "High priority", help: "Probability of the top two urgency levels. Suggests 'high' for helpdesk requests." },
  { key: "safety", label: "Safety concern", help: "Probability the message describes a risk to someone's safety or wellbeing." },
  { key: "incident", label: "Possible incident", help: "Probability a note or feedback describes an incident. Lower means more review items, fewer misses." },
  { key: "churn", label: "Cancelling / leaving", help: "Probability the writer wants to stop the service. Badge only — no notification." },
  { key: "department", label: "Team / category", help: "Confidence needed before a team or category is suggested." },
  { key: "doc_type", label: "Document type", help: "Confidence needed before a different document type is suggested." },
];

export const FLAG_LABEL: Record<LayaFlag, string> = {
  urgent: "Possibly urgent",
  safety: "Possible safety concern",
  churn: "May want to cancel or leave",
  possible_incident: "May describe an unreported incident",
  doc_type_mismatch: "May be filed under the wrong type",
};

export const TEAM_LABEL: Record<string, string> = {
  care: "Care", shift: "Rostering", billing: "Billing", pay: "Worker pay", leave: "Leave",
  technical: "Technical", access: "Access / login", compliance: "Compliance", general: "General", other: "Other",
};

export const pct = (p: number | null | undefined) => (typeof p === "number" ? `${Math.round(p * 100)}%` : "—");

/** A pending decision older than this has, in practice, been lost (pg_net / laya-engine never
 *  answered). Shown as "no result" — never as "nothing flagged". */
export const LAYA_STALE_PENDING_MS = 10 * 60_000;

export type LayaDecisionState =
  | { kind: "pending" }
  | { kind: "lost" }
  | { kind: "error"; message: string }
  | { kind: "done" };

const ERROR_TEXT: Record<string, string> = {
  laya_not_configured: "No Laya server is connected (an administrator needs to set it up).",
  laya_unavailable: "The Laya server could not be reached or did not answer in time.",
  laya_invalid_response: "The Laya server gave an answer that did not match the questions.",
  laya_rejected_request: "The Laya server refused the request.",
  laya_disabled: "Laya was switched off before this was checked.",
  dispatch_not_configured: "The database could not call Laya (the platform's service key is not set).",
  dispatch_failed: "The database could not send this to Laya.",
  no_text: "There was no text to check.",
};

export function decisionState(d: Pick<LayaDecision, "status" | "error_code" | "error_detail" | "created_at">, now = Date.now()): LayaDecisionState {
  if (d.status === "done") return { kind: "done" };
  if (d.status === "error") {
    const base = (d.error_code && ERROR_TEXT[d.error_code]) || "Laya could not check this.";
    return { kind: "error", message: d.error_detail ? `${base} (${d.error_detail})` : base };
  }
  return now - new Date(d.created_at).getTime() > LAYA_STALE_PENDING_MS ? { kind: "lost" } : { kind: "pending" };
}

/** Plain-language reason for an RPC error from the Laya functions. */
export function layaRpcError(e: { message?: string; hint?: string } | null | undefined): string {
  const m = e?.message ?? "";
  const known: Record<string, string> = {
    not_authorised: "Only a company admin can change Laya settings.",
    ai_module_off: "Switch on the AI Assistant module (your organisation's AI setting) before turning Laya on.",
    invalid_threshold: "Each threshold must be a number from 0.05 to 0.95.",
    decision_not_reviewable: "Only a completed Laya check can be reviewed.",
    decision_not_found: "That Laya decision is not available.",
  };
  return known[m] ?? (e?.hint || m || "Something went wrong.");
}

/** Newest decision per source id (the list is newest-first from the query). */
export function latestBySource(rows: LayaDecision[], key: "source_id" | "context_id" = "source_id"): Map<string, LayaDecision> {
  const out = new Map<string, LayaDecision>();
  for (const r of rows) {
    const k = r[key];
    if (k && !out.has(k)) out.set(k, r);
  }
  return out;
}

/** Flags still worth a badge: done, flagged, and nobody has reviewed it yet. */
export const openFlags = (d: LayaDecision | undefined | null): LayaFlag[] =>
  d && d.status === "done" && !d.review_status ? d.flags : [];

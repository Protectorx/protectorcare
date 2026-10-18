// Laya decisions — browser-side types, labels and the small rules every screen shares.
// Server: supabase/migrations/20261019150000_laya_decisions.sql, supabase/functions/laya-engine,
// supabase/functions/laya-status. Laya's answers are suggestions for a person; nothing here applies one.
import {
  HELPDESK_PRIORITIES, LAYA_THRESHOLD_DEFAULTS, LAYA_THRESHOLD_NO_SIGNAL, type LayaThresholdKey,
} from "../../supabase/functions/_shared/laya";

export { LAYA_THRESHOLD_DEFAULTS, LAYA_THRESHOLD_NO_SIGNAL };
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
  /** The server is up but does not serve LAYA_MODEL — every check would be refused. */
  model_problem: string | null;
  probe: null | { ok: true; latency_ms: number; model: string; p_true: number } | { ok: false; code: string; detail: string };
  checked_at: string;
}

/** `unavailable`: the switch is shown off and disabled with this reason (the server refuses it too). */
export const LAYA_FEATURES: Array<{ key: LayaFeatureKey; label: string; help: string; unavailable?: string }> = [
  { key: "family_chat", label: "Live Chat urgency", help: "Each family message is checked for urgency or a safety concern and a likely team. Staff see a badge; Laya never replies or changes the chat." },
  { key: "helpdesk", label: "Helpdesk triage", help: "New requests get a suggested category and, only ever upwards, a suggested priority. Staff apply or ignore it." },
  { key: "care_note", label: "Incident check on shift notes", help: "Shift and progress notes that may describe an incident with no incident lodged go to the review queue. Laya never lodges or skips an incident." },
  { key: "feedback", label: "Incident check on feedback", help: "Feedback and complaints that may describe harm go to the review queue." },
  { key: "document", label: "Document type check", help: "Uploaded documents get a suggested type, flagged when it differs from what was filed. Laya never marks a document verified." },
  {
    key: "agent_events", label: "Agent events",
    help: "Would run the Laya agent on inbound-email, document and feedback events and file its suggestions in Agents → Approvals.",
    // Review fix (PR #58): nothing on the platform emits communication_received, document_uploaded or
    // feedback_received, so the switch would have created an agent that never runs — an unwired feature
    // that looks like "Laya found nothing". laya_update_settings refuses it as well.
    unavailable: "Not wired yet: nothing on the platform sends the events this agent listens for. Feedback and uploaded documents are already checked by their own switches above.",
  },
];

export const LAYA_THRESHOLDS: Array<{ key: LayaThresholdKey; label: string; help: string }> = [
  { key: "urgent", label: "Possibly urgent", help: "Probability of the top of three urgency levels (a no-signal answer gives 0.33). Flags chat and helpdesk requests; suggests 'urgent'." },
  { key: "high", label: "High priority", help: "Probability of the top two urgency levels (a no-signal answer gives 0.67). Suggests 'high' for helpdesk requests." },
  { key: "safety", label: "Safety concern", help: "Probability the message describes a risk to someone's safety or wellbeing (no signal: 0.5). Notifies managers." },
  { key: "incident", label: "Possible incident", help: "Probability a note or feedback describes an incident (no signal: 0.5). Lower means more review items and notifications, fewer misses." },
  { key: "churn", label: "Cancelling / leaving", help: "Probability the writer wants to stop the service (no signal: 0.5). Badge only — no notification." },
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
  laya_rate_limited: "Not sent: the hourly limit of checks for your organisation (or for public website forms) was reached.",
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

/** A threshold at or below what an answer with NO signal gives (a uniform probability) flags chance-level
 *  answers — and for urgent / safety / incident, notifies every manager for them. Null when it is above. */
export function thresholdWarning(key: LayaThresholdKey, value: number): string | null {
  const floor = LAYA_THRESHOLD_NO_SIGNAL[key];
  if (!(typeof value === "number" && Number.isFinite(value)) || value > floor) return null;
  return `At or below ${floor.toFixed(2)} Laya flags answers that carry no signal at all.`;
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
    decision_already_reviewed: "Someone has already recorded a decision on this suggestion.",
    suggestion_outdated: "The request has changed since Laya looked at it, so this suggestion no longer applies. Laya never lowers a priority.",
    feature_not_available: "Agent events are not wired yet, so they can't be switched on.",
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

// ─────────────────────────────── Helpdesk: raise-only, against the live ticket ───────────────────────────────

const priorityRank = (p: string | null | undefined) => (HELPDESK_PRIORITIES as readonly string[]).indexOf(String(p ?? ""));

/** The suggestions still worth offering on a ticket AS IT IS NOW. A priority suggestion is offered only
 *  while it is still HIGHER than the ticket's live priority — Laya's "high" on a ticket someone has since
 *  raised to "urgent" is not offered (applying it would lower the ticket). `current` is the live value,
 *  not the one stored when Laya looked (review fix, PR #58; laya_apply_helpdesk_suggestion enforces the
 *  same rule on the server). */
export function liveHelpdeskSuggestions(
  suggestions: LayaSuggestion[], ticket: { priority: string; category: string },
): LayaSuggestion[] {
  const out: LayaSuggestion[] = [];
  for (const s of suggestions) {
    if (s.kind === "priority") {
      const want = priorityRank(s.value);
      const now = priorityRank(ticket.priority);
      if (want >= 0 && want > (now < 0 ? 1 : now)) out.push({ ...s, current: ticket.priority });
    } else if (s.kind === "category") {
      if (s.value !== ticket.category) out.push({ ...s, current: ticket.category });
    }
  }
  return out;
}

// ─────────────────────────────── Live Chat: open flags survive a failed latest check ───────────────────────────────

export interface ChatPanelView {
  /** The decision the panel shows: the newest check, or — when the newest is not done — the newest done
   *  check with open flags. Its flags include every still-open flag in the chat. */
  shown: LayaDecision;
  /** Decisions with open flags (done, flagged, unreviewed): what "Seen" / "Not urgent" review. */
  open: LayaDecision[];
  /** Set when the newest check is not done but older open flags are shown instead: its state is said
   *  out loud, never hidden — and it never hides the open flags either. */
  latest: Exclude<LayaDecisionState, { kind: "done" }> | null;
}

/** All decisions for one chat session (newest first) → what the Live Chat panel shows. An earlier,
 *  still-open safety or urgency flag stays on screen, with its acknowledge buttons, while the newest
 *  check is pending, failed or lost (review fix, PR #58: the error state used to replace it). */
export function chatPanelView(decisions: LayaDecision[], now = Date.now()): ChatPanelView | null {
  if (decisions.length === 0) return null;
  const newest = decisions[0];
  const open = decisions.filter((d) => openFlags(d).length > 0);
  const flags = [...new Set(open.flatMap((d) => d.flags))];
  const st = decisionState(newest, now);
  if (st.kind === "done") return { shown: { ...newest, flags: [...new Set([...newest.flags, ...flags])] }, open, latest: null };
  if (open.length === 0) return { shown: newest, open, latest: null };
  return { shown: { ...open[0], flags }, open, latest: st };
}

// ─────────────────────────────── Review queue: failing checks are said out loud ───────────────────────────────

export interface LayaCheckFailures {
  days: number;
  failed: number;
  lost: number;
  by_feature: Record<string, number>;
  last: { feature: string; status: string; error_code: string | null; error_detail: string | null; created_at: string } | null;
  last_done_at: string | null;
}

const QUEUE_FEATURE_NAME: Record<string, string> = { care_note: "shift notes", feedback: "feedback", document: "documents" };

/** The banner /laya-review shows when incident or document checks could not run — so an empty queue is
 *  never read as "Laya found nothing" while every check is failing (review fix, PR #58). Null when none
 *  failed. */
export function checkFailureNotice(f: LayaCheckFailures | null | undefined): string | null {
  if (!f || f.failed + f.lost === 0) return null;
  const n = f.failed + f.lost;
  const what = Object.keys(f.by_feature).map((k) => QUEUE_FEATURE_NAME[k] ?? k).join(", ");
  const reason = f.last
    ? decisionState({ status: f.last.status as LayaDecision["status"], error_code: f.last.error_code, error_detail: f.last.error_detail, created_at: f.last.created_at })
    : null;
  const why = reason && reason.kind === "error" ? ` Latest reason: ${reason.message}` : reason && reason.kind === "lost" ? " Latest: Laya never returned a result." : "";
  return `${n} Laya check${n === 1 ? "" : "s"} in the last ${f.days} days could not run (${what}), so Laya has not checked ${n === 1 ? "that record" : "those records"} — they are not in this queue. Read them as you would without Laya.${why}`;
}

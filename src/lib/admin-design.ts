// Pure helpers for the Tenant Admin / PRTCAS pages (Desktop design). Kept free of React and
// Supabase so the rules are unit-tested.

export type IncidentCode =
  | "death" | "serious_injury" | "abuse_or_neglect" | "unlawful_sexual_or_physical_contact"
  | "sexual_misconduct" | "unauthorised_restrictive_practice";

/** The six NDIS reportable-incident types, in the design's order, with their notice priority. */
export const INCIDENT_TYPES: Array<{ code: IncidentCode; label: string; priority: 1 | 2 }> = [
  { code: "death", label: "Death", priority: 1 },
  { code: "serious_injury", label: "Serious injury", priority: 1 },
  { code: "abuse_or_neglect", label: "Abuse or neglect", priority: 1 },
  { code: "unlawful_sexual_or_physical_contact", label: "Unlawful contact", priority: 1 },
  { code: "sexual_misconduct", label: "Sexual misconduct", priority: 1 },
  { code: "unauthorised_restrictive_practice", label: "Unauthorised restrictive practice", priority: 2 },
];

/** The statutory window line under the type picker. */
export function noticeWindow(priority: 1 | 2 | null): string {
  if (priority == null) return "Select a type — the notice window is set automatically.";
  return priority === 2
    ? "Notify within 5 business days of being aware."
    : "Notify within 24 hours; full report within 5 business days.";
}

const RPC_ERRORS: Record<string, string> = {
  not_authorised: "You don't have permission to do that.",
  prtcas_only: "Only PRTCAS platform admins can do that.",
  mfa_required: "This needs a session verified with two-factor authentication. Turn MFA on in Settings → Security (or sign in again with your code), then try again.",
  second_approver_required: "A second Tier 2 approver must approve this — not the person who requested or first approved it.",
  payment_request_required: "Request the payment first — a second Tier 2 approver then pays it.",
  dual_factor_off: "Dual approval is off — mark it paid directly.",
  already_restricted: "That ABN is already under restriction.",
  invalid_abn: "An ABN has 11 digits.",
  missing_fields: "Fill in every field.",
  not_restricted: "This payee is no longer restricted.",
  no_release_requested: "No release has been requested yet.",
  client_not_found: "Pick a participant from your organisation.",
  unknown_category: "Pick an incident type.",
  description_required: "Describe what happened.",
  aware_in_future: "The time you became aware can't be in the future.",
  invalid_name: "The provider name must be 2–120 characters.",
  invalid_logo_url: "The logo must be an uploaded image.",
  excluded_from_training: "Excluded paths are never trained.",
  invalid_hours: "Log between 0.1 and 1,000 hours at a time.",
  not_a_trained_automation: "Only Tier 1 automations can auto-act.",
  note_required: "Say what went wrong.",
  already_acknowledged: "Already acknowledged.",
  invalid_period: "Check the period dates.",
  not_found: "Not found — it may have been changed by someone else.",
  export_needs_approval: "This export needs an approved request — ask a second PRTCAS operator to approve it.",
  reason_required: "Give a reason (at least 3 characters).",
  not_pending: "This request has already been decided.",
  request_expired: "This request lapsed after 7 days without a decision — raise a new one.",
  invalid_export_kind: "Unknown export type.",
  period_too_large: "More than 50,000 entries in that period — choose a shorter period.",
  invalid_state: "Pick a valid state.",
  message_required: "Write a status message of at least 10 characters.",
};

/** Matching rule for an audit export request (the server checks the same fields). */
export type AuditExportKind = "evidence_pack" | "shift_sample" | "screening_audit" | "audit_log";
export type AuditExportRequest = {
  id: string; tenant_id: string; tenant_name: string; kind: AuditExportKind; period_from: string | null; period_to: string | null;
  reason: string; requested_by: string; requested_by_name: string; requested_at: string; status: "pending" | "approved" | "declined" | "expired";
  decided_by_name: string | null; decided_at: string | null; decision_note: string | null; auto_approved: boolean;
  expires_at: string | null; export_count: number; last_export_at: string | null; mine: boolean; can_decide: boolean; usable: boolean;
};
export const EXPORT_KIND_LABEL: Record<AuditExportKind, string> = {
  evidence_pack: "Compliance evidence pack", shift_sample: "Shift-record sample (n=50)",
  screening_audit: "Screening & qualification audit", audit_log: "Audit log",
};
export function matchingExportRequest(
  rows: AuditExportRequest[], tenant: string, kind: AuditExportKind, from: string | null, to: string | null,
): AuditExportRequest | undefined {
  const dated = kind !== "screening_audit";
  return rows.find((r) => r.mine && r.tenant_id === tenant && r.kind === kind
    && (dated ? r.period_from === from && r.period_to === to : r.period_from == null && r.period_to == null)
    && (r.status === "pending" || r.usable));
}
export function rpcMessage(msg?: string | null): string {
  const m = (msg ?? "").trim();
  return RPC_ERRORS[m] ?? (m || "Something went wrong.");
}

// ── Tier 2 dual approval (20261002050000) ────────────────────────────────────────────────────
/** What the current user can do with an unpaid remittance under the Tier 2 rule. */
export type RemittancePayStep = "pay" | "request" | "approve" | "awaiting_other";
export function remittancePayStep(o: { dual: boolean; requestedBy: string | null | undefined; me: string | null | undefined }): RemittancePayStep {
  if (!o.dual) return "pay";
  if (!o.requestedBy) return "request";
  return o.requestedBy === o.me ? "awaiting_other" : "approve";
}

/** What the current user can do with a pending profile change under the Tier 2 rule. */
export type ProfileChangeStep = "approve" | "first_approval" | "second_approval" | "awaiting_other";
export function profileChangeStep(o: { section: string; dual: boolean; firstApprovedBy: string | null | undefined; me: string | null | undefined }): ProfileChangeStep {
  const sensitive = o.section === "bank" || o.section === "super";
  if (!sensitive || !o.dual) return "approve";
  if (!o.firstApprovedBy) return "first_approval";
  return o.firstApprovedBy === o.me ? "awaiting_other" : "second_approval";
}

// ── AI & automations register ────────────────────────────────────────────────────────────────
export const AUTO_ACT_MINIMUM_HOURS = 5000;
export const MISTAKE_PENALTY_HOURS = 10000;

export type RegisterRow = {
  key: string; name: string; tier: "train" | "review" | "excluded"; sort: number;
  supervised_hours: number; required_hours: number; mistakes: number; last_mistake_at: string | null;
  samples: number; confidence: number | null; auto_act_eligible: boolean;
};

/** Right-hand text of a register bar: confidence and supervised hours against the requirement. */
export function registerRight(r: Pick<RegisterRow, "confidence" | "supervised_hours" | "required_hours" | "samples">): string {
  const conf = r.confidence == null ? "Confidence not measured yet" : `${r.confidence}% (${r.samples} reviewed)`;
  const hrs = Number(r.supervised_hours).toLocaleString("en-AU");
  const below = Number(r.supervised_hours) < Number(r.required_hours)
    ? ` — below ${Number(r.required_hours).toLocaleString("en-AU")} h minimum`
    : " supervised";
  return `${conf} · ${hrs} h${below}`;
}

/** Why an automation may or may not auto-act, in the design's words. */
export function registerAlert(r: RegisterRow): string | null {
  if (r.tier !== "train") return null;
  if (r.auto_act_eligible) return "Eligible for auto-act at 100% — currently acts with approval.";
  if (Number(r.supervised_hours) < Number(r.required_hours)) {
    return r.mistakes > 0
      ? `Auto-act mistake recorded — ${Number(r.required_hours - r.supervised_hours).toLocaleString("en-AU")} more supervised hours before it may auto-act again.`
      : "Under minimum supervised hours — every action staged for review.";
  }
  return null;
}

/** Required hours after an auto-act mistake: never lower than it was, else supervised + 10,000. */
export function requiredAfterMistake(supervised: number, required: number): number {
  return Math.max(required, supervised + MISTAKE_PENALTY_HOURS);
}

// ── Restricted payments ──────────────────────────────────────────────────────────────────────
export const RESTRICTION_LABEL: Record<string, string> = {
  restricted: "Restricted", release_requested: "Release requested", cleared: "Cleared",
};

/** Format an 11-digit ABN as 12 345 678 901. */
export function formatAbn(abn: string | null | undefined): string {
  const d = (abn ?? "").replace(/\D/g, "");
  return d.length === 11 ? `${d.slice(0, 2)} ${d.slice(2, 5)} ${d.slice(5, 8)} ${d.slice(8)}` : (abn ?? "");
}

// ── Telemetry ────────────────────────────────────────────────────────────────────────────────
export function pct(n: number, d: number): number | null {
  return d > 0 ? Math.round((1000 * n) / d) / 10 : null;
}

/** Plan tier label from the tenants.plan enum (professional = Growth, per the pricing page). */
export function planLabel(plan: string | null | undefined): string {
  switch (plan) {
    case "starter": return "Starter";
    case "professional": return "Growth";
    case "business": return "Business";
    case "enterprise": return "Enterprise";
    case "free": return "Free";
    default: return plan ?? "—";
  }
}

// ── Timesheet approvals ──────────────────────────────────────────────────────────────────────
export type RosterFlag = { shift_id: string; employee_id: string | null; shift_date: string; code: string; severity: string; message: string };

/** Award-rule codes from roster_week_flags that are SCHADS checks (not rostering gaps). */
const SCHADS_CODES = new Set(["rest_break", "broken_breaks", "broken_span", "daily_overtime", "weekly_overtime", "min_engagement"]);

/** The SCHADS column for one worker's week: "Pass", or "Check: <first finding>". */
export function schadsSummary(flags: RosterFlag[], employeeId: string): { pass: boolean; label: string } {
  const mine = flags.filter((f) => f.employee_id === employeeId && SCHADS_CODES.has(f.code));
  if (mine.length === 0) return { pass: true, label: "Pass" };
  const first = mine.find((f) => f.severity === "block") ?? mine[0];
  const more = mine.length > 1 ? ` (+${mine.length - 1})` : "";
  return { pass: false, label: `Check: ${first.message.replace(/\.$/, "")}${more}` };
}

/** 3.0333 → "3 h 02 m". */
export function fmtHours(h: number): string {
  const mins = Math.round((Number(h) || 0) * 60);
  return `${Math.floor(mins / 60)} h ${String(mins % 60).padStart(2, "0")} m`;
}

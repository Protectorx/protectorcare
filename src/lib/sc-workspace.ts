// Support Coordinator workspace — Desktop design → Support Coordinator: RFS inbox, onboarding board,
// goals, report builder, agreements & consents. Pure shaping only; data comes from the
// engagement-scoped RPCs in hooks/use-sc-workspace.
import type { TagTone } from "@/components/workspace/primitives";

export type ScRequestSource = "tenant_referral" | "ndia_rfs" | "mac_referral" | "self_referral";
export type ScRequestStatus = "new" | "accepted" | "declined" | "withdrawn";
export type ScStage = "referral" | "consent" | "agreement" | "booking" | "active";

export interface ScRequest {
  id: string; entity_id: string; entity_name: string | null; participant_id: string | null; participant_name: string;
  source: ScRequestSource; reference: string | null; plan_start: string | null; plan_end: string | null;
  region: string | null; details: string | null; status: ScRequestStatus; stage: ScStage;
  decision_notes: string | null; decided_at: string | null; created_at: string; referred_by: string | null;
  has_consent: boolean; has_agreement: boolean; has_booking: boolean;
}

export const SOURCE_LABEL: Record<ScRequestSource, string> = {
  tenant_referral: "Provider referral",
  ndia_rfs: "NDIA RFS (PACE)",
  mac_referral: "My Aged Care referral",
  self_referral: "Self / family referral",
};

export const STAGES: Array<{ key: ScStage; label: string }> = [
  { key: "referral", label: "Referral" },
  { key: "consent", label: "Consent" },
  { key: "agreement", label: "Agreement" },
  { key: "booking", label: "Service booking" },
  { key: "active", label: "Active" },
];

export function nextStage(stage: ScStage): ScStage | null {
  const i = STAGES.findIndex((s) => s.key === stage);
  return i >= 0 && i < STAGES.length - 1 ? STAGES[i + 1].key : null;
}

export function prevStage(stage: ScStage): ScStage | null {
  const i = STAGES.findIndex((s) => s.key === stage);
  return i > 0 ? STAGES[i - 1].key : null;
}

/** What the record shows is done for this card — the board is the coordinator's claim, the evidence
 *  is what the participant's record holds. Only known participants (provider referrals) have evidence. */
export function stageEvidence(r: Pick<ScRequest, "participant_id" | "has_consent" | "has_agreement" | "has_booking">): string[] {
  if (!r.participant_id) return [];
  return [
    r.has_consent ? "Consent on file" : "No consent yet",
    r.has_agreement ? "Agreement signed" : "No signed agreement",
    r.has_booking ? "Supports booked" : "Nothing booked",
  ];
}

/** Moving past a stage whose evidence is missing is allowed (paper instruments happen) but flagged. */
export function stageWarning(r: Pick<ScRequest, "participant_id" | "has_consent" | "has_agreement" | "has_booking">, to: ScStage): string | null {
  if (!r.participant_id) return null;
  const order = STAGES.map((s) => s.key);
  const past = (s: ScStage) => order.indexOf(to) > order.indexOf(s);
  if (past("consent") && !r.has_consent) return "No consent is recorded for this participant yet.";
  if (past("agreement") && !r.has_agreement) return "No signed service agreement is on file yet.";
  if (past("booking") && !r.has_booking) return "No supports are booked yet.";
  return null;
}

export function boardColumns(rows: ScRequest[]): Array<{ key: ScStage; label: string; items: ScRequest[] }> {
  const accepted = rows.filter((r) => r.status === "accepted");
  return STAGES.map((s) => ({ ...s, items: accepted.filter((r) => r.stage === s.key) }));
}

export function inboxRows(rows: ScRequest[]) {
  return {
    open: rows.filter((r) => r.status === "new"),
    decided: rows.filter((r) => r.status !== "new"),
  };
}

// ── goals ─────────────────────────────────────────────────────────────────────────────────────────
export interface GoalNote { id: string; content: string; note_type: string | null; created_at: string }
export interface ScGoal {
  goal_id: string; goal_text: string; category: string | null; status: string | null; target_date: string | null;
  progress_notes: string | null; plan_start: string | null; plan_end: string | null; notes: GoalNote[];
}

/** Goal status → design tag. Unknown statuses read as in progress rather than being hidden. */
export function goalTag(status: string | null): { label: string; tone: TagTone } {
  switch ((status ?? "").toLowerCase()) {
    case "achieved": case "completed": return { label: "Achieved", tone: "neutral" };
    case "on_track": case "active": return { label: "On track", tone: "neutral" };
    case "at_risk": case "stalled": return { label: "At risk", tone: "accent" };
    case "not_started": return { label: "Not started", tone: "outline" };
    case "discontinued": case "cancelled": return { label: "Discontinued", tone: "outline" };
    default: return { label: "Progressing", tone: "accent" };
  }
}

export function goalsByCategory(goals: ScGoal[]): Array<{ category: string; goals: ScGoal[] }> {
  const m = new Map<string, ScGoal[]>();
  for (const g of goals) {
    const k = g.category ? g.category.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase()) : "Other goals";
    m.set(k, [...(m.get(k) ?? []), g]);
  }
  return [...m.entries()].map(([category, gs]) => ({ category, goals: gs }));
}

/** Timeline across all goals, newest first. */
export function goalTimeline(goals: ScGoal[], limit = 12) {
  return goals
    .flatMap((g) => g.notes.map((n) => ({ ...n, goal: g.goal_text })))
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
    .slice(0, limit);
}

// ── report builder ────────────────────────────────────────────────────────────────────────────────
export type ReportType = "8-week progress" | "Mid-term review" | "Reassessment";
export const REPORT_TYPES: ReportType[] = ["8-week progress", "Mid-term review", "Reassessment"];
export const REPORT_SECTIONS = ["Goals & progress", "Supports delivered", "Budget utilisation", "Recommendations", "Risks & incidents"] as const;
export type ReportSection = typeof REPORT_SECTIONS[number];

/** Period covered: 8 weeks back for a progress report; plan start to today for the others. */
export function reportPeriod(type: ReportType, today: string, planStart: string | null): { from: string; to: string } {
  if (type === "8-week progress" || !planStart) {
    const d = new Date(`${today}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - 56);
    return { from: d.toISOString().slice(0, 10), to: today };
  }
  return { from: planStart, to: today };
}

export interface Delivery { shifts: number; hours: number; cancelled: number; workers: number; incidents: number; first_shift: string | null; last_shift: string | null }
export interface BudgetLine { label: string; used: number; allocated: number; usedPct: number | null; alert: string | null }

/** Compose the draft text for each section from the records. Recommendations are left for the
 *  coordinator to write — the builder never invents clinical or funding advice. */
export function compileReport(
  sections: ReportSection[],
  input: { goals: ScGoal[]; delivery: Delivery | null; budget: BudgetLine[]; elapsedPct: number | null },
): Array<{ h: ReportSection; body: string }> {
  const aud = (n: number) => n.toLocaleString("en-AU", { style: "currency", currency: "AUD", maximumFractionDigits: 0 });
  return sections.map((h) => {
    if (h === "Goals & progress") {
      if (input.goals.length === 0) return { h, body: "No plan goals are recorded for this participant." };
      return {
        h,
        body: input.goals.map((g) => {
          const latest = g.notes[0]?.content;
          return `• ${g.goal_text} — ${goalTag(g.status).label.toLowerCase()}.${latest ? ` Latest: ${latest}` : g.progress_notes ? ` ${g.progress_notes}` : ""}`;
        }).join("\n"),
      };
    }
    if (h === "Supports delivered") {
      const d = input.delivery;
      if (!d || d.shifts === 0) return { h, body: "No completed shifts are recorded in this period." };
      return {
        h,
        body: `${d.shifts} shift${d.shifts === 1 ? "" : "s"} delivered (${d.hours} h) by ${d.workers} worker${d.workers === 1 ? "" : "s"}` +
          `${d.cancelled ? `; ${d.cancelled} cancelled` : ""}.`,
      };
    }
    if (h === "Budget utilisation") {
      if (input.budget.length === 0) return { h, body: "No funding categories are loaded for this plan." };
      const lines = input.budget.map((b) => `• ${b.label}: ${aud(b.used)} of ${aud(b.allocated)}${b.usedPct != null ? ` (${b.usedPct}%)` : ""}${b.alert ? ` — ${b.alert}` : ""}`);
      return { h, body: `${input.elapsedPct != null ? `${input.elapsedPct}% of the plan has elapsed.\n` : ""}${lines.join("\n")}` };
    }
    if (h === "Risks & incidents") {
      const n = input.delivery?.incidents ?? 0;
      return { h, body: n === 0 ? "No incidents recorded in this period." : `${n} incident${n === 1 ? "" : "s"} recorded in this period — see the incident register for detail and outcomes.` };
    }
    return { h, body: "" };
  });
}

// ── agreements & consents ─────────────────────────────────────────────────────────────────────────
export interface Instrument {
  participant_id: string; participant_name: string; kind: "consent" | "agreement"; instrument: string;
  status: string; expires_at: string | null; granted_at: string | null;
}

export function instrumentTone(status: string): TagTone {
  if (status === "Not yet given" || status === "Revoked" || status === "Expired") return "outline";
  if (status === "Expiring" || status === "Signature awaited" || status.toLowerCase().includes("pending")) return "accent";
  return "neutral";
}

/** Rows needing action first (gaps, expiring, awaited), then by participant. */
export function sortInstruments(rows: Instrument[]): Instrument[] {
  const rank = (s: string) => (instrumentTone(s) === "neutral" ? 1 : 0);
  return [...rows].sort((a, b) => rank(a.status) - rank(b.status) || a.participant_name.localeCompare(b.participant_name));
}

// ── errors ────────────────────────────────────────────────────────────────────────────────────────
const ERRORS: Record<string, string> = {
  already_referred: "This participant already has an open referral with that coordinator.",
  already_decided: "Someone in your team has already decided this request.",
  reason_required: "Give a reason for declining — it is sent back with the decline.",
  not_accepted: "Only accepted requests can move on the onboarding board.",
  not_authorised: "You don’t have access to this request.",
  goal_not_found: "That goal isn’t on this participant’s plan.",
  note_too_short: "Write a little more before saving the note.",
  read_only: "Your account is read-only.",
  not_a_support_coordination_firm: "Pick an active support coordination provider.",
  scr_plan_dates: "The plan end date is before its start.",
};

export function scError(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e ?? "");
  const key = Object.keys(ERRORS).find((k) => msg.includes(k));
  return key ? ERRORS[key] : msg || "Something went wrong.";
}

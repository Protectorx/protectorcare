// Support Coordinator workspace — Desktop design → Support Coordinator: RFS inbox, onboarding board,
// goals, report builder, agreements & consents. Pure shaping only; data comes from the
// engagement-scoped RPCs in hooks/use-sc-workspace.
import { format } from "date-fns";
import type { TagTone } from "@/components/workspace/primitives";
import type { ScProfile } from "@/hooks/use-sc-workspace";

export type ScRequestSource = "tenant_referral" | "ndia_rfs" | "mac_referral" | "self_referral" | "direct";
export type ScRequestStatus = "new" | "accepted" | "declined" | "withdrawn";
export type ScStage = "referral" | "consent" | "agreement" | "booking" | "active";

export interface ScRequest {
  id: string; entity_id: string; entity_name: string | null; participant_id: string | null; participant_name: string;
  source: ScRequestSource; reference: string | null; plan_start: string | null; plan_end: string | null;
  region: string | null; details: string | null; status: ScRequestStatus; stage: ScStage;
  decision_notes: string | null; decided_at: string | null; created_at: string; referred_by: string | null;
  has_consent: boolean; has_agreement: boolean; has_booking: boolean;
  participant_number?: string | null; core_budget?: number | null; cb_budget?: number | null;
  funding_type?: FundingRoute | null; consent_to_share?: boolean | null;
}

export const SOURCE_LABEL: Record<ScRequestSource, string> = {
  tenant_referral: "Provider referral",
  ndia_rfs: "NDIA RFS (PACE)",
  mac_referral: "My Aged Care referral",
  self_referral: "Self / family referral",
  direct: "Onboarded by you",
};

// ── RFS inbox cards (design: "PACE RFS · received 09:12 today") ─────────────────────────────────
const SOURCE_SHORT: Record<ScRequestSource, string> = {
  tenant_referral: "Provider referral",
  ndia_rfs: "PACE RFS",
  mac_referral: "My Aged Care referral",
  self_referral: "Self / family referral",
  direct: "Onboarded by you",
};

const pad = (n: number) => String(n).padStart(2, "0");
const localDay = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** "PACE RFS · received 09:12 today" / "My Aged Care referral · yesterday" / "… · 3 Sep". */
export function rfsKicker(r: Pick<ScRequest, "source" | "created_at">, now: Date = new Date()): string {
  const at = new Date(r.created_at);
  const y = new Date(now); y.setDate(y.getDate() - 1);
  const when = localDay(at) === localDay(now) ? `received ${pad(at.getHours())}:${pad(at.getMinutes())} today`
    : localDay(at) === localDay(y) ? "yesterday"
    : format(at, "d MMM");
  return `${SOURCE_SHORT[r.source]} · ${when}`;
}

const aud0 = (n: number) => n.toLocaleString("en-AU", { style: "currency", currency: "AUD", maximumFractionDigits: 0 });
const dmy = (iso: string) => format(new Date(`${iso.slice(0, 10)}T00:00:00`), "d MMM yyyy");

export const FUNDING_LABEL: Record<FundingRoute, string> = {
  plan_managed: "Plan-managed",
  ndia_managed: "NDIA-managed",
  self_managed: "Self-managed",
  aged_care: "Aged care",
  unknown: "Funding type not recorded",
};

/** "Aisha Patel — NDIS 430 887 210" */
export function rfsTitle(r: Pick<ScRequest, "participant_name" | "participant_number" | "reference">): string {
  const id = r.participant_number || r.reference;
  return id ? `${r.participant_name} — ${id}` : r.participant_name;
}

/** "Plan 1 Sep 2026 – 31 Aug 2027 · Core $41,300 · CB $12,400 · Western Sydney" — only what was sent. */
export function rfsMeta(r: Pick<ScRequest, "plan_start" | "plan_end" | "core_budget" | "cb_budget" | "region" | "referred_by" | "funding_type">): string {
  return [
    r.plan_start ? `Plan ${dmy(r.plan_start)}${r.plan_end ? ` – ${dmy(r.plan_end)}` : ""}` : null,
    r.core_budget != null ? `Core ${aud0(Number(r.core_budget))}` : null,
    r.cb_budget != null ? `CB ${aud0(Number(r.cb_budget))}` : null,
    r.region,
    r.funding_type ? FUNDING_LABEL[r.funding_type] : null,
    r.referred_by ? `from ${r.referred_by}` : null,
  ].filter(Boolean).join(" · ");
}

/** Body line: what was requested, plus the consent-to-share answer when the request carried one. */
export function rfsBody(r: Pick<ScRequest, "details" | "consent_to_share" | "reference" | "participant_number">): string | null {
  const parts = [
    r.details,
    r.participant_number && r.reference ? `Reference ${r.reference}.` : null,
    r.consent_to_share == null ? null : `Consent to share: ${r.consent_to_share ? "yes" : "no"}.`,
  ].filter(Boolean);
  return parts.length ? parts.join(" ") : null;
}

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

/** Card tag on the onboarding board, from what the record shows (design: New / Awaiting consent /
 *  Docs complete / Complete). */
export function boardTag(r: Pick<ScRequest, "stage" | "participant_id" | "has_consent" | "has_agreement" | "created_at" | "decided_at">, now: Date = new Date()): { label: string; tone: TagTone } | null {
  if (r.stage === "active") return { label: "Complete", tone: "neutral" };
  if (r.participant_id && r.has_consent && r.has_agreement) return { label: "Docs complete", tone: "neutral" };
  if (r.participant_id && !r.has_consent && r.stage !== "referral") return { label: "Awaiting consent", tone: "outline" };
  const since = new Date(r.decided_at ?? r.created_at).getTime();
  if (r.stage === "referral" && now.getTime() - since < 3 * 86400000) return { label: "New", tone: "accent" };
  return null;
}

export function boardColumns(rows: ScRequest[]): Array<{ key: ScStage; label: string; items: ScRequest[] }> {
  const accepted = rows.filter((r) => r.status === "accepted");
  return STAGES.map((s) => ({ ...s, items: accepted.filter((r) => r.stage === s.key) }));
}

/** Inbox cards: new requests, then ones accepted from the inbox (tagged "Accepted"); declined and
 *  withdrawn go to the decided list. Direct onboardings never passed through the inbox. */
export function inboxRows(rows: ScRequest[]) {
  return {
    open: rows.filter((r) => r.status === "new"),
    accepted: rows.filter((r) => r.status === "accepted" && r.source !== "direct"),
    decided: rows.filter((r) => r.status === "declined" || r.status === "withdrawn"),
  };
}

// ── goals ─────────────────────────────────────────────────────────────────────────────────────────
export interface GoalNote { id: string; content: string; note_type: string | null; created_at: string; from_shift?: boolean }
export interface ScGoal {
  goal_id: string; goal_text: string; category: string | null; status: string | null; target_date: string | null;
  progress_notes: string | null; plan_start: string | null; plan_end: string | null; notes: GoalNote[];
  progress_pct?: number | null;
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

export const GOAL_STATUSES: Array<{ value: string; label: string }> = [
  { value: "not_started", label: "Not started" },
  { value: "in_progress", label: "Progressing" },
  { value: "on_track", label: "On track" },
  { value: "at_risk", label: "At risk" },
  { value: "achieved", label: "Achieved" },
  { value: "discontinued", label: "Discontinued" },
];

export interface GoalRow { key: string; depth: 0 | 1; label: string; tag: { label: string; tone: TagTone } | null; pct: number | null; goal: ScGoal | null }

/** The design's goal hierarchy: each plan area (depth 0) over its goals (depth 1). An area's bar is the
 *  mean of the progress its goals have recorded; its tag says "At risk" if any goal is, "Achieved" when
 *  all are, otherwise "On track". Goals with no recorded progress show no bar. */
export function goalHierarchy(goals: ScGoal[]): GoalRow[] {
  const out: GoalRow[] = [];
  for (const g of goalsByCategory(goals)) {
    const pcts = g.goals.map((x) => x.progress_pct).filter((p): p is number => p != null);
    const tags = g.goals.map((x) => goalTag(x.status).label);
    const tag = tags.includes("At risk") ? { label: "At risk", tone: "accent" as TagTone }
      : tags.every((t) => t === "Achieved") ? { label: "Achieved", tone: "neutral" as TagTone }
      : { label: "On track", tone: "neutral" as TagTone };
    out.push({ key: `c:${g.category}`, depth: 0, label: g.category, tag, pct: pcts.length ? Math.round(pcts.reduce((a, b) => a + b, 0) / pcts.length) : null, goal: null });
    for (const x of g.goals) out.push({ key: x.goal_id, depth: 1, label: x.goal_text, tag: goalTag(x.status), pct: x.progress_pct ?? null, goal: x });
  }
  return out;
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
  status: string; expires_at: string | null; granted_at: string | null; last_requested_at?: string | null;
}

/** Design action per row: View a settled instrument, Chase an awaited signature, Request a missing consent. */
export function instrumentAction(r: Pick<Instrument, "kind" | "status">): "View" | "Chase" | "Request" {
  if (r.kind === "agreement" && r.status !== "Active") return "Chase";
  if (r.kind === "consent" && ["Not yet given", "Expired", "Revoked", "Expiring"].includes(r.status)) return "Request";
  return "View";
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

// ── case notes ────────────────────────────────────────────────────────────────────────────────────
/** 0.3 → "0.3 h"; minutes in, tenths of an hour out. */
export const hoursLabel = (minutes: number | null | undefined) => `${Math.round((Number(minutes) || 0) / 6) / 10} h`;

export function monthSplitLine(billableMinutes: number, nonBillableMinutes: number): string {
  return `This month: ${hoursLabel(billableMinutes)} billable · ${hoursLabel(nonBillableMinutes)} non-billable.`;
}

// ── approvals: where a released shift goes ────────────────────────────────────────────────────────
export type FundingRoute = "plan_managed" | "ndia_managed" | "self_managed" | "aged_care" | "unknown";

/** What happens next once the coordinator is satisfied — the provider's billing run routes it. */
export function routeLine(route: FundingRoute): string {
  switch (route) {
    case "plan_managed": return "Released to the plan manager for payment — the provider bills it in their next plan-managed invoice run.";
    case "ndia_managed": return "Queued for the provider’s NDIA claim batch (bulk claim).";
    case "self_managed": return "Invoice goes to the client / authorised representative to pay.";
    case "aged_care": return "Released to the provider’s package billing (monthly statement).";
    default: return "Released — the provider checks the funding type before billing.";
  }
}

/** Toast after "Mark satisfied — release for payment": says who was actually told, and where it goes. */
export function releaseToast(r: { route: FundingRoute; notified: number; plan_manager_notified?: number }): string {
  const where: Record<FundingRoute, string> = {
    plan_managed: "routed to the plan manager",
    ndia_managed: "routed to the provider’s NDIA claim",
    self_managed: "routed for invoice to the client / family",
    aged_care: "routed to the provider’s package billing",
    unknown: "the provider checks the funding type",
  };
  const told = [r.notified > 0 ? "the provider" : null, (r.plan_manager_notified ?? 0) > 0 ? "the plan manager" : null].filter(Boolean);
  return `Released for payment — ${where[r.route] ?? where.unknown}${told.length ? `; ${told.join(" and ")} notified` : ""}`;
}

// ── caseload export / import ──────────────────────────────────────────────────────────────────────
const csvCell = (v: unknown) => {
  const t = v == null ? "" : String(v);
  return /[",\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
};
export function toCsv(header: string[], rows: unknown[][]): string {
  return [header, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n");
}

/** Minimal RFC 4180 parser (quoted fields, doubled quotes, CRLF). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = []; let cell = ""; let q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ",") { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); cell = "";
      if (row.some((c) => c.trim() !== "")) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim() !== "")) rows.push(row);
  return rows;
}

export interface ImportRow { name: string; source: "ndia_rfs" | "mac_referral" | "self_referral"; number: string | null; planStart: string | null; planEnd: string | null; region: string | null; details: string | null }

/** Rows from another system → inbox requests. Needs a "name" column; the rest is optional.
 *  Bad rows are reported, never guessed at. */
export function importRows(text: string): { rows: ImportRow[]; errors: string[] } {
  const [head, ...body] = parseCsv(text);
  const errors: string[] = [];
  if (!head) return { rows: [], errors: ["The file is empty."] };
  const idx = (...names: string[]) => head.findIndex((h) => names.includes(h.trim().toLowerCase()));
  const c = {
    name: idx("name", "participant", "participant name", "full name"),
    source: idx("source", "type"),
    number: idx("ndis number", "ndis", "aged care id", "number", "id"),
    start: idx("plan start", "plan_start", "start"),
    end: idx("plan end", "plan_end", "end"),
    region: idx("region", "suburb"),
    details: idx("details", "notes", "requested"),
  };
  if (c.name < 0) return { rows: [], errors: ["Add a “Name” column."] };
  const iso = /^\d{4}-\d{2}-\d{2}$/;
  const rows: ImportRow[] = [];
  body.forEach((r, i) => {
    const get = (k: number) => (k >= 0 ? (r[k] ?? "").trim() : "");
    const name = get(c.name);
    if (name.length < 2) { errors.push(`Row ${i + 2}: no name.`); return; }
    const src = get(c.source).toLowerCase();
    const source = /aged|mac/.test(src) ? "mac_referral" : /self|family/.test(src) ? "self_referral" : "ndia_rfs";
    const planStart = get(c.start) || null; const planEnd = get(c.end) || null;
    if ((planStart && !iso.test(planStart)) || (planEnd && !iso.test(planEnd))) { errors.push(`Row ${i + 2}: dates must be YYYY-MM-DD.`); return; }
    if (planStart && planEnd && planEnd < planStart) { errors.push(`Row ${i + 2}: plan end is before its start.`); return; }
    rows.push({ name, source, number: get(c.number) || null, planStart, planEnd, region: get(c.region) || null, details: get(c.details) || null });
  });
  return { rows, errors };
}

// ── participant profile (design field order) ──────────────────────────────────────────────────────
/** Design profile rows — only what the record holds; a missing value reads "Not recorded". */
export function profileRows(p: ScProfile): Array<[string, string]> {
  const nr = "Not recorded";
  const plan = p.segment === "aged_care"
    ? [p.hcp_level ? `HCP Level ${p.hcp_level}` : "Aged care package", p.plan_start ? `${dmy(p.plan_start)}${p.plan_end ? ` – ${dmy(p.plan_end)}` : ""}` : null].filter(Boolean).join(" · ")
    : [p.plan_start ? `${dmy(p.plan_start)}${p.plan_end ? ` – ${dmy(p.plan_end)}` : ""}` : null, p.management ? FUNDING_LABEL[p.management] ?? p.management : null].filter(Boolean).join(" · ");
  const pc = p.primary_contact;
  // Design: "Karen Mitchell (mother) — full access consent". Only what their consent names: a consent
  // with no categories authorises nothing specific, so it is not called "full access".
  const scope = pc?.consent_scope;
  const contactConsent = scope == null ? null
    : scope.length ? `consent: ${scope.map((x) => x.replace(/_/g, " ")).join(", ")}` : "family access consent on record";
  const contact = pc
    ? `${pc.name}${pc.relationship ? ` (${pc.relationship})` : ""}${pc.nominee ? ` — ${pc.nominee.replace(/_/g, " ")}` : ""}${contactConsent ? ` — ${contactConsent}` : ""}`
    : "Self";
  const supports = p.supports.length
    ? p.supports.map((s) => `${s.label}${s.hours != null ? ` ${Number(s.hours)} h` : ""}`).join(" · ")
    : nr;
  const provider = [p.provider, p.regular_worker ? `${p.regular_worker} (regular worker)` : null].filter(Boolean).join(" · ") || nr;
  const consents = p.consents.length ? p.consents.map((c) => `${c.label} ${c.active ? "✓" : "✗"}`).join(" · ") : "None on record";
  const rows: Array<[string, string]> = [
    [p.number_label, p.number || nr],
    [p.segment === "aged_care" ? "Package" : "Plan", plan || nr],
    ["Primary contact", contact],
    ["Supports", supports],
    ["Provider", provider],
    ["Consents", consents],
  ];
  if (p.management === "plan_managed") rows.push(["Plan manager", p.plan_manager || nr]);
  if (p.language) rows.push(["Languages", p.language]);
  return rows;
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
  invalid_duration: "Enter how long it took (up to 10 hours).",
  invalid_progress: "Progress is a percentage from 0 to 100.",
  consent_required: "No consent to share is on record for this participant — request it first.",
  recently_requested: "Already sent in the last 24 hours.",
  recently_referred: "You referred this participant to that provider in the last 24 hours.",
  already_released: "This shift was already released.",
  shift_not_completed: "Only completed shifts can be released.",
  provider_not_found: "That provider is no longer in the directory.",
};

export function scError(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e ?? "");
  const key = Object.keys(ERRORS).find((k) => msg.includes(k));
  return key ? ERRORS[key] : msg || "Something went wrong.";
}

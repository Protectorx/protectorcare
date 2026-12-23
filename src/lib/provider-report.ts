// Provider progress and outcome reports for the NDIA (R02). Pure: no database access here.
//
// The sections are the information the NDIA asks providers for in a progress or plan reassessment
// report (ndis.gov.au, read 2026-12-23: "Guide to report writing", "How to write a plan reassessment
// report" for allied health, and the support coordinator reporting requirements): what was delivered,
// progress towards the participant's goals, functional capacity and how it changed, informal,
// community and mainstream supports, barriers, risks, evidence that the supports are reasonable and
// necessary, and recommendations for the next period, each with its justification.
//
// compileProviderReport writes a FIRST DRAFT of each section from the records (shifts, goals and their
// notes, cancellations, incidents, budgets, contacts). It states facts only: functional capacity and
// the recommendations are left for the provider to write, as the builder must not invent clinical or
// funding advice. finaliseProblems mirrors the checks finalise_provider_report makes on the server.

export type ReportType = "progress" | "plan_reassessment";
export const REPORT_TYPES: Array<{ value: ReportType; label: string }> = [
  { value: "progress", label: "Progress report" },
  { value: "plan_reassessment", label: "Plan reassessment report" },
];

export type SectionKey =
  | "supports_delivered"
  | "goals"
  | "functional_capacity"
  | "informal_supports"
  | "barriers"
  | "risks"
  | "reasonable_necessary";

export interface SectionInfo {
  key: SectionKey;
  title: string;
  /** Shown as the placeholder: what the NDIA wants in this section. */
  prompt: string;
  /** True when the builder drafts it from records; false when only the provider can write it. */
  drafted: boolean;
}

export const REPORT_SECTIONS: SectionInfo[] = [
  { key: "supports_delivered", title: "Supports delivered", drafted: true,
    prompt: "The supports delivered in the period: type, how often, how many hours, and any change from what was planned." },
  { key: "goals", title: "Progress towards goals", drafted: true,
    prompt: "Each goal worked on, the progress made, and how it was measured." },
  { key: "functional_capacity", title: "Functional capacity and change", drafted: false,
    prompt: "The participant's functional capacity at the start of the period and now, with the assessments or measures used." },
  { key: "informal_supports", title: "Informal, community and mainstream supports", drafted: true,
    prompt: "Family, friends, community and mainstream services that help, and any referrals made." },
  { key: "barriers", title: "Barriers and how they were handled", drafted: true,
    prompt: "What got in the way of progress, what was changed in response, and why any goal was not reached." },
  { key: "risks", title: "Risks and how they were managed", drafted: true,
    prompt: "Risks to the participant or others in the period, and how they were managed." },
  { key: "reasonable_necessary", title: "Evidence that the supports are reasonable and necessary", drafted: true,
    prompt: "How the supports relate to the goals, how funds were used against the plan, and what would happen without them." },
];

export interface Recommendation {
  recommendation: string;
  support?: string;
  justification: string;
  expected_outcome: string;
  risk_if_not_funded?: string;
}

export const RECOMMENDATION_FIELDS: Array<{ key: keyof Recommendation; label: string; required: boolean }> = [
  { key: "recommendation", label: "Recommendation", required: true },
  { key: "support", label: "Support item or type (optional)", required: false },
  { key: "justification", label: "Justification", required: true },
  { key: "expected_outcome", label: "Expected outcome", required: true },
  { key: "risk_if_not_funded", label: "Risk if not funded (optional)", required: false },
];

// ─── Evidence (what the loader reads) ────────────────────────────────────────────────────────────

export interface EvidenceShift {
  date: string;              // YYYY-MM-DD
  hours: number;
  supportItem: string | null;
  serviceType: string | null;
  employeeId: string | null;
}

export interface EvidenceGoal {
  id: string;
  text: string;
  status: string | null;
  targetDate: string | null;
  progressNotes: string | null;
  /** Notes linked to the goal in the period, newest first. */
  notes: Array<{ date: string; content: string }>;
}

export interface ReportEvidence {
  clientName: string;
  period: { from: string; to: string };
  plan: { start: string | null; end: string | null } | null;
  delivered: EvidenceShift[];
  cancellations: Array<{ date: string; reason: string | null; byParticipant: boolean | null }>;
  goals: EvidenceGoal[];
  incidents: Array<{ date: string; type: string | null; severity: string | null }>;
  budgets: Array<{ category: string; allocated: number; spent: number; committed: number }>;
  contacts: Array<{ name: string; relationship: string | null }>;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────────────────────────

export const auDate = (ymd: string | null | undefined): string => {
  if (!ymd) return "";
  const [y, m, d] = ymd.slice(0, 10).split("-");
  return y && m && d ? `${d}/${m}/${y}` : "";
};

const hrs = (n: number) => `${Math.round(n * 10) / 10} h`;
const money = (n: number) => `$${Math.round(n).toLocaleString("en-AU")}`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const clip = (s: string, max = 300) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}...` : s);

export function goalStatusLabel(status: string | null): string {
  switch ((status ?? "").toLowerCase()) {
    case "achieved": case "completed": return "achieved";
    case "on_track": case "active": case "in_progress": return "in progress";
    case "at_risk": case "stalled": return "at risk";
    case "not_started": return "not started";
    case "discontinued": case "cancelled": return "discontinued";
    default: return status ? status.replace(/_/g, " ") : "in progress";
  }
}

/** A valid IANA timezone for Intl, or the platform default (Australia/Sydney, as tenant_tz() falls back). */
export function safeTimeZone(tz: string | null | undefined): string {
  try {
    if (tz) { new Intl.DateTimeFormat("en-CA", { timeZone: tz }); return tz; }
  } catch { /* an unknown name */ }
  return "Australia/Sydney";
}

/** Today's date (YYYY-MM-DD) in a timezone: the server checks dates in the organisation's own. */
export function todayIn(tz: string | null | undefined, now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: safeTimeZone(tz), year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/** Default period: the last 8 weeks for a progress report; the plan to date for a reassessment. */
export function defaultPeriod(type: ReportType, today: string, planStart: string | null): { from: string; to: string } {
  if (type === "plan_reassessment" && planStart && planStart <= today) return { from: planStart, to: today };
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 56);
  return { from: d.toISOString().slice(0, 10), to: today };
}

/** Elapsed share of the plan on a date, 0..100, or null without plan dates. */
export function planElapsedPct(plan: ReportEvidence["plan"], on: string): number | null {
  if (!plan?.start || !plan.end) return null;
  const s = Date.parse(`${plan.start}T00:00:00Z`);
  const e = Date.parse(`${plan.end}T00:00:00Z`);
  const t = Date.parse(`${on}T00:00:00Z`);
  if (!(e > s)) return null;
  return Math.max(0, Math.min(100, Math.round(((t - s) / (e - s)) * 100)));
}

// ─── Compile ─────────────────────────────────────────────────────────────────────────────────────

export function compileProviderReport(ev: ReportEvidence): Record<SectionKey, string> {
  const period = `${auDate(ev.period.from)} to ${auDate(ev.period.to)}`;

  // Supports delivered
  let supports: string;
  if (ev.delivered.length === 0) {
    supports = `No completed supports are recorded between ${period}.`;
  } else {
    const total = ev.delivered.reduce((s, x) => s + x.hours, 0);
    const workers = new Set(ev.delivered.map((x) => x.employeeId).filter(Boolean)).size;
    const byItem = new Map<string, { n: number; h: number }>();
    for (const x of ev.delivered) {
      const k = x.supportItem || x.serviceType || "Support item not recorded";
      const cur = byItem.get(k) ?? { n: 0, h: 0 };
      cur.n += 1; cur.h += x.hours;
      byItem.set(k, cur);
    }
    const weeks = Math.max(1, Math.round((Date.parse(`${ev.period.to}T00:00:00Z`) - Date.parse(`${ev.period.from}T00:00:00Z`)) / (7 * 86400000)));
    const lines = [...byItem.entries()].sort((a, b) => b[1].h - a[1].h)
      .map(([k, v]) => `- ${k}: ${plural(v.n, "session")}, ${hrs(v.h)}`);
    supports = `${plural(ev.delivered.length, "support")} delivered between ${period} (${hrs(total)}, about ${hrs(total / weeks)} a week)` +
      `${workers ? ` by ${plural(workers, "worker")}` : ""}.\n${lines.join("\n")}`;
  }

  // Goals
  let goals: string;
  if (!ev.plan) {
    goals = "No plan is selected for this report, so the plan's goals are not listed.";
  } else if (ev.goals.length === 0) {
    goals = "No goals are recorded for this plan.";
  } else {
    goals = ev.goals.map((g) => {
      const head = `- ${g.text} (${goalStatusLabel(g.status)}${g.targetDate ? `, target ${auDate(g.targetDate)}` : ""})`;
      const latest = g.notes[0];
      const note = latest
        ? `\n  ${plural(g.notes.length, "note")} in the period. Latest, ${auDate(latest.date)}: ${clip(latest.content.trim())}`
        : g.progressNotes ? `\n  ${clip(g.progressNotes.trim())}` : "\n  No notes linked to this goal in the period.";
      return head + note;
    }).join("\n");
  }

  // Informal, community and mainstream supports
  const informal = ev.contacts.length
    ? `Recorded contacts:\n${ev.contacts.map((c) => `- ${c.name}${c.relationship ? ` (${c.relationship})` : ""}`).join("\n")}`
    : "";

  // Barriers
  const barrierParts: string[] = [];
  if (ev.cancellations.length) {
    const byP = ev.cancellations.filter((c) => c.byParticipant).length;
    const reasons = [...new Set(ev.cancellations.map((c) => (c.reason ?? "").trim()).filter(Boolean))].slice(0, 5);
    barrierParts.push(`${plural(ev.cancellations.length, "support")} cancelled in the period` +
      `${byP ? ` (${byP} by the participant)` : ""}${reasons.length ? `. Reasons given: ${reasons.join("; ")}` : ""}.`);
  }
  const atRisk = ev.goals.filter((g) => goalStatusLabel(g.status) === "at risk");
  if (atRisk.length) barrierParts.push(`Goals at risk: ${atRisk.map((g) => g.text).join("; ")}.`);
  const barriers = barrierParts.join("\n");

  // Risks
  let risks: string;
  if (ev.incidents.length === 0) {
    risks = `No incidents are recorded between ${period}.`;
  } else {
    const bySev = new Map<string, number>();
    for (const i of ev.incidents) bySev.set(i.severity || "unrated", (bySev.get(i.severity || "unrated") ?? 0) + 1);
    risks = `${plural(ev.incidents.length, "incident")} recorded in the period (` +
      `${[...bySev.entries()].map(([k, n]) => `${n} ${k}`).join(", ")}). See the incident register for what happened and what was done.`;
  }

  // Reasonable and necessary
  const rn: string[] = [];
  const elapsed = planElapsedPct(ev.plan, ev.period.to);
  if (elapsed !== null) rn.push(`${elapsed}% of the plan period has passed (plan ${auDate(ev.plan?.start)} to ${auDate(ev.plan?.end)}).`);
  if (!ev.plan) {
    rn.push("No plan is selected for this report, so funding is not included.");
  } else if (ev.budgets.length) {
    rn.push(...ev.budgets.map((b) => {
      const pct = b.allocated > 0 ? Math.round((b.spent / b.allocated) * 100) : null;
      return `- ${b.category}: ${money(b.spent)} spent of ${money(b.allocated)}${pct !== null ? ` (${pct}%)` : ""}` +
        `${b.committed > 0 ? `, and ${money(b.committed)} committed to booked supports` : ""}`;
    }));
  } else {
    rn.push("No funding categories are recorded for this plan.");
  }
  const active = ev.goals.filter((g) => goalStatusLabel(g.status) !== "achieved").length;
  if (ev.goals.length) rn.push(`The supports delivered work towards ${plural(active, "current goal")}.`);

  return {
    supports_delivered: supports,
    goals,
    functional_capacity: "",
    informal_supports: informal,
    barriers,
    risks,
    reasonable_necessary: rn.join("\n"),
  };
}

// ─── Finalise checks (the server makes the same ones) ────────────────────────────────────────────

export function finaliseProblems(r: {
  sections: Partial<Record<string, string | null>>;
  recommendations: Recommendation[];
  ndiaRequested: boolean;
  ndiaRequestRef: string | null;
}): string[] {
  const out: string[] = [];
  if (!Object.values(r.sections).some((v) => (v ?? "").trim().length > 0)) out.push("The report is empty.");
  r.recommendations.forEach((x, i) => {
    const missing = RECOMMENDATION_FIELDS.filter((f) => f.required && !String(x[f.key] ?? "").trim()).map((f) => f.label.toLowerCase());
    if (missing.length) out.push(`Recommendation ${i + 1} needs: ${missing.join(", ")}.`);
  });
  if (r.ndiaRequested && !(r.ndiaRequestRef ?? "").trim()) out.push("An NDIA-requested report needs the NDIA's request reference.");
  return out;
}

/** A recommendation as saved: only the known fields, trimmed, empty optional fields left out. */
export function cleanRecommendation(x: Partial<Recommendation>): Recommendation {
  const out: Recommendation = {
    recommendation: String(x.recommendation ?? "").trim(),
    justification: String(x.justification ?? "").trim(),
    expected_outcome: String(x.expected_outcome ?? "").trim(),
  };
  const support = String(x.support ?? "").trim();
  const risk = String(x.risk_if_not_funded ?? "").trim();
  if (support) out.support = support;
  if (risk) out.risk_if_not_funded = risk;
  return out;
}

// ─── Billing the writing time ────────────────────────────────────────────────────────────────────

export type BillKind = "non_face_to_face" | "ndia_requested";

/** What bill_provider_report will claim: hours to 2 decimals, and the total at a unit price. */
export function writingClaimPreview(minutes: number, unitPrice: number | null): { quantity: number; total: number | null } {
  const quantity = Math.round((minutes / 60) * 100) / 100;
  return { quantity, total: unitPrice != null && unitPrice > 0 ? Math.round(quantity * unitPrice * 100) / 100 : null };
}

/** Plain words for the server's refusals. */
export const SERVER_ERRORS: Record<string, string> = {
  not_authorised: "Only managers and administrators of this organisation can do that.",
  client_not_found: "That participant isn't in this organisation.",
  care_plan_not_found: "That plan isn't one of this participant's plans.",
  report_not_found: "That report isn't in this organisation.",
  report_final: "The report is final and can't be changed.",
  report_client_fixed: "A report's participant can't be changed.",
  report_type_invalid: "Choose a report type.",
  title_invalid: "Give the report a title.",
  period_invalid: "The period must end on or after it starts, and not in the future.",
  sections_invalid: "The report text is too long or not in the expected form.",
  recommendations_invalid: "A recommendation is too long or not in the expected form.",
  report_empty: "Write at least one section before finalising.",
  recommendation_needs_justification: "Every recommendation needs its justification and expected outcome.",
  ndia_request_ref_required: "Add the NDIA's request reference.",
  report_not_final: "Finalise the report before billing the time spent writing it.",
  report_already_billed: "The writing time for this report has already been claimed.",
  client_not_ndis: "Only NDIS participants' reports can be claimed from the NDIS.",
  minutes_invalid: "Enter the minutes spent writing, from 1 to 1,440.",
  claim_date_invalid: "The date written must be between the day the report was first saved and the day it was finalised.",
  unit_price_above_limit: "That price is above the NDIS price limit for the item where your organisation is.",
  unit_price_invalid: "Enter a unit price of at least one cent, or leave it blank to use the price limit.",
  item_not_in_catalogue: "That support item isn't in the NDIS support catalogue for that date.",
  item_not_hourly: "Report writing is claimed by the hour: choose an hourly support item.",
  item_not_non_face_to_face: "That support item can't be claimed as non-face-to-face. Use an item the catalogue allows, or the discipline's Non-Face-to-Face line.",
  report_not_ndia_requested: "Only a report the NDIA requested can be claimed as an NDIA requested report.",
  item_not_ndia_requested_report: "Use the discipline's NDIA Requested Reports line for an NDIA requested report.",
  kind_invalid: "Choose how the writing time is claimed.",
  unit_price_required: "No price limit was found for that item: enter the unit price.",
};

export function serverErrorText(message: string | null | undefined): string {
  const m = (message ?? "").trim();
  return SERVER_ERRORS[m] ?? (m || "Something went wrong.");
}

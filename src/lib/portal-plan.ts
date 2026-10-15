// Participant / family portal — the plan & goals view, change requests and the notifications inbox.
// Wording and rules only (pure, tested); data comes from mportal_plan / mportal_change_requests and
// the viewer's own notifications rows.
import { shortDate, longDay } from "@/lib/mobile-portal";

export interface PlanGoal { id: string; goal: string; category: string | null; status: string | null; target_date: string | null; progress_pct: number | null }
export interface PlanAgreement {
  status: "sent" | "signed"; version: number; start: string | null; end: string | null;
  sent_at: string | null; signed_at: string | null; value?: number | null; services: string[];
}
export interface PortalPlan {
  shared: boolean;
  funding?: string;
  plan?: { type: string | null; segment: string | null; start: string | null; end: string | null; level: number | null } | null;
  goals?: PlanGoal[];
  agreement?: PlanAgreement | null;
}

export interface ChangeRequest {
  id: string; kind: "update_details" | "additional_hours"; status: "pending" | "approved" | "rejected" | "actioned";
  message: string | null; hours: string | null; decision_note: string | null; created_at: string; reviewed_at: string | null; mine: boolean;
}

export interface PortalNotification { id: string; title: string; message: string | null; type: string | null; is_read: boolean; created_at: string }

/** Goal status as the participant reads it. */
export function goalTag(status: string | null | undefined): { tag: string; cls: string } {
  switch (status) {
    case "achieved": return { tag: "Achieved", cls: "tag-accent" };
    case "at_risk": return { tag: "Needs attention", cls: "tag-outline" };
    case "not_started": return { tag: "Not started", cls: "tag-neutral" };
    case "in_progress": return { tag: "In progress", cls: "tag-neutral" };
    default: return { tag: "Working on it", cls: "tag-neutral" };
  }
}

/** "Target 14 Mar 2027" / "Target passed 2 Jan" style note for a goal. */
export function goalTarget(g: Pick<PlanGoal, "target_date" | "status">, today: string): string | null {
  if (!g.target_date) return null;
  if (g.status === "achieved") return `Target ${longDay(g.target_date)}`;
  return g.target_date < today ? `Target date ${longDay(g.target_date)} has passed — your coordinator will review it` : `Target ${longDay(g.target_date)}`;
}

/** The service agreement line: signed, or sent and waiting for a signature. */
export function agreementCopy(a: PlanAgreement | null | undefined, provider: string): { head: string; body: string } | null {
  if (!a) return null;
  const period = a.start || a.end ? ` · ${[a.start, a.end].filter(Boolean).map((d) => shortDate(d)).join(" – ")}` : "";
  if (a.status === "signed") {
    return { head: `Service agreement · version ${a.version}${period}`, body: `${a.signed_at ? `Signed ${shortDate(a.signed_at.slice(0, 10))}` : "Signed"}. This is what ${provider} has agreed to deliver.` };
  }
  return { head: `Service agreement · version ${a.version}${period}`, body: `${a.sent_at ? `Sent ${shortDate(a.sent_at.slice(0, 10))}` : "Sent"} and waiting for a signature. Read it in the app before signing, and ask ${provider} about anything that looks wrong.` };
}

export function changeRequestTag(r: Pick<ChangeRequest, "status">): { tag: string; cls: string } {
  switch (r.status) {
    case "approved": return { tag: "Approved", cls: "tag-accent" };
    case "actioned": return { tag: "Done", cls: "tag-accent" };
    case "rejected": return { tag: "Not approved", cls: "tag-outline" };
    default: return { tag: "With the team", cls: "tag-neutral" };
  }
}

export function changeRequestTitle(r: Pick<ChangeRequest, "kind" | "hours">): string {
  return r.kind === "additional_hours" ? `${r.hours ?? "Extra"} more hours a week` : "Update my details";
}

/** Client-side check before the RPC (the RPC enforces the same rules). */
export function validateChange(kind: ChangeRequest["kind"], details: string, hours: string): string | null {
  if (kind === "update_details" && !details.trim()) return "Tell us what should change.";
  if (kind === "additional_hours") {
    const h = Number(hours);
    if (!hours.trim() || !Number.isFinite(h) || h <= 0 || h > 80) return "Enter the extra hours per week (1–80).";
  }
  if (details.length > 1000) return "Keep it under 1,000 characters.";
  return null;
}

export const unreadCount = (rows: Array<Pick<PortalNotification, "is_read">> | undefined) => (rows ?? []).filter((n) => !n.is_read).length;

export interface StatementRow { date: string; service: string; worker: string | null; hours: number; amount: number | null }

const escHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/**
 * The monthly statement as a printable page — the design's "statement · PDF": the phone's or
 * browser's print sheet saves it as a PDF. Built only from the mportal_statement rows; plan-managed
 * statements carry no dollar figures, exactly like the CSV.
 */
export function statementHtml(opts: { rows: StatementRow[]; withAmounts: boolean; monthLabel: string; provider: string; person: string; kindLabel: string; agedCare?: boolean }): string {
  const { rows, withAmounts, monthLabel, provider, person, kindLabel, agedCare = false } = opts;
  // Aged care sees itemised charges, never invoices (README), so the wording follows.
  const pending = agedCare ? "not yet charged" : "not yet invoiced";
  const totalLabel = agedCare ? "Total charged" : "Total invoiced";
  const money2 = (n: number) => "$" + n.toLocaleString("en-AU", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const total = rows.reduce((a, r) => a + Number(r.amount ?? 0), 0);
  const body = rows.length === 0
    ? `<tr><td colspan="${withAmounts ? 5 : 4}">No completed services this month.</td></tr>`
    : rows.map((r) => `<tr><td>${escHtml(r.date)}</td><td>${escHtml(r.service)}</td><td>${escHtml(r.worker ?? "")}</td><td class="n">${Number(r.hours).toFixed(2)}</td>${withAmounts ? `<td class="n">${r.amount == null ? pending : money2(Number(r.amount))}</td>` : ""}</tr>`).join("");
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escHtml(monthLabel)} statement</title>
<style>body{font-family:Archivo,Arial,sans-serif;color:#201e1d;margin:32px}h1{font-size:22px;margin:0 0 4px}p{margin:0 0 16px;color:#555;font-size:13px}
table{width:100%;border-collapse:collapse;font-size:12px}th,td{text-align:left;padding:6px 8px;border-bottom:1px solid #ccc}th{border-bottom:2px solid #201e1d}
.n{text-align:right;font-variant-numeric:tabular-nums}tfoot td{font-weight:700;border-top:2px solid #201e1d}</style></head><body>
<h1>${escHtml(monthLabel)} statement</h1><p>${escHtml(person)} · ${escHtml(provider)} · ${escHtml(kindLabel)}</p>
<table><thead><tr><th>Date</th><th>Service</th><th>Worker</th><th class="n">Hours</th>${withAmounts ? '<th class="n">Amount</th>' : ""}</tr></thead>
<tbody>${body}</tbody>${withAmounts && rows.length > 0 ? `<tfoot><tr><td colspan="4">${totalLabel}</td><td class="n">${money2(total)}</td></tr></tfoot>` : ""}</table>
${withAmounts ? "" : "<p style=\"margin-top:16px\">Invoices for these services go to your plan manager.</p>"}
</body></html>`;
}

/** What a month's statement is called, by funding route (aged care: charges, never invoices). */
export function statementKindLabel(funding: string): string {
  return funding === "aged_care" ? "Itemised services" : funding === "plan_managed" ? "Services by date" : "Services and charges by date";
}

/** A statement month from a route parameter ("2026-08" or "2026-08-01") → "2026-08-01", or null. */
export function statementMonthParam(raw: string | undefined): string | null {
  const m = /^(\d{4})-(\d{2})(?:-\d{2})?$/.exec(raw ?? "");
  if (!m) return null;
  const mm = Number(m[2]);
  return mm >= 1 && mm <= 12 ? `${m[1]}-${m[2]}-01` : null;
}

/** Feedback, complaints and incident reports from the care app (mportal_speak_up). */
export type SpeakUpKind = "compliment" | "feedback" | "complaint" | "incident";
export const SPEAK_UP_KINDS: Array<{ kind: SpeakUpKind; label: string; lead: string }> = [
  { kind: "compliment", label: "Compliment", lead: "What went well, and who should hear about it?" },
  { kind: "feedback", label: "Feedback", lead: "What could work better?" },
  { kind: "complaint", label: "Complaint", lead: "What happened, when, and what would you like done about it?" },
  { kind: "incident", label: "Report an incident", lead: "What happened, where, and is anyone still at risk?" },
];

/** Client-side check before mportal_speak_up (the RPC enforces the same rules). */
export function validateSpeakUp(kind: SpeakUpKind, body: string, incidentDate: string, today: string): string | null {
  if (!body.trim()) return "Tell us what happened.";
  if (body.length > 4000) return "Keep it under 4,000 characters.";
  if (kind === "incident" && incidentDate && incidentDate > today) return "The day it happened can’t be in the future.";
  return null;
}

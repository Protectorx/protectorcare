// Support at Home monthly statements and contribution invoices (pure helpers for SahStatementsTab and the portal).
// The figures, the HTML and the invoice are made on the server (sah_statement_preview / sah_issue_monthly_statement,
// migration 20261223203300); nothing here computes money. Program manual v4.4 ch. 17: a month's statement is due by
// the last day of the following month.

export interface StatementOverviewRow {
  client_id: string;
  client_name: string;
  services: number;
  care_lines?: number;
  subsidy: number | string | null;
  contribution: number | string | null;
  to_invoice: number | string | null;
  unclaimed_services: number;
  unpriced_lines: number;
  lines_need_reprice?: number;
  statement_id: string | null;
  issued_at: string | null;
  invoice_number: string | null;
  invoice_total?: number | string | null;
  final_statement_id?: string | null;
  emailed_to: string | null;
  email_skipped_reason: string | null;
  issue_by: string | null;
}

export type StatementState = "issued" | "blocked" | "ready" | "nothing";

const pad = (n: number) => String(n).padStart(2, "0");
const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** The current month as YYYY-MM-01: only a final statement (services have stopped) can be issued for it. */
export function currentMonth(today: Date): string {
  return ymd(new Date(today.getFullYear(), today.getMonth(), 1));
}

/** Today in Australia/Sydney (the server decides "the month has ended" on that clock), as a local-calendar Date. */
export function sydneyToday(now: Date = new Date()): Date {
  const parts = new Intl.DateTimeFormat("en-AU", { timeZone: "Australia/Sydney", year: "numeric", month: "2-digit", day: "2-digit" })
    .formatToParts(now);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  return new Date(get("year"), get("month") - 1, get("day"));
}

/** The months a statement can be issued for (they have ended), newest first, as YYYY-MM-01. */
export function endedMonths(today: Date, count = 12): string[] {
  const out: string[] = [];
  for (let i = 1; i <= count; i++) out.push(ymd(new Date(today.getFullYear(), today.getMonth() - i, 1)));
  return out;
}

/** Last day of the month after `month` (YYYY-MM-DD): when the statement must be issued by. */
export function issueBy(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return ymd(new Date(y, m + 1, 0));
}

export function statementState(r: StatementOverviewRow): StatementState {
  if (r.statement_id || r.final_statement_id) return "issued";
  if ((r.unclaimed_services ?? 0) > 0 || (r.unpriced_lines ?? 0) > 0 || (r.lines_need_reprice ?? 0) > 0) return "blocked";
  if ((r.services ?? 0) === 0 && (r.care_lines ?? 0) === 0 && Number(r.to_invoice ?? 0) === 0) return "nothing";
  return "ready";
}

/** Not issued and past its due date (the last day of the following month). */
export function isOverdue(r: StatementOverviewRow, today: string): boolean {
  return statementState(r) === "ready" && !!r.issue_by && today > r.issue_by;
}

export function blockerText(r: StatementOverviewRow): string | null {
  const bits: string[] = [];
  if (r.unclaimed_services > 0) bits.push(`${r.unclaimed_services} delivered service(s) not yet built into claims`);
  if (r.unpriced_lines > 0) bits.push(`${r.unpriced_lines} claim line(s) with no contribution worked out`);
  if ((r.lines_need_reprice ?? 0) > 0) bits.push(`${r.lines_need_reprice} draft claim line(s) to update to the rules on their service date`);
  return bits.length ? bits.join("; ") : null;
}

/** After a statement was issued: what has changed since (late lines, repricing, cancellations) and will be charged
 *  or refunded on the next statement. Null when nothing is waiting. */
export function carriedToNext(r: StatementOverviewRow): number | null {
  if (!r.statement_id && !r.final_statement_id) return null;
  const n = Math.round(Number(r.to_invoice ?? 0) * 100) / 100;
  return n === 0 ? null : n;
}

/** A dollar amount as typed: positive, at most two decimals. */
export function validAmount(s: string): boolean {
  return /^\d+(\.\d{1,2})?$/.test(s.trim()) && Number(s) > 0;
}

export function overviewSummary(rows: StatementOverviewRow[]): { ready: number; blocked: number; issued: number; toInvoice: number } {
  let ready = 0, blocked = 0, issued = 0, toInvoice = 0;
  for (const r of rows) {
    const s = statementState(r);
    if (s === "ready") { ready++; toInvoice += Number(r.to_invoice ?? 0); }
    else if (s === "blocked") blocked++;
    else if (s === "issued") issued++;
  }
  return { ready, blocked, issued, toInvoice: Math.round(toInvoice * 100) / 100 };
}

export function emailOutcome(r: Pick<StatementOverviewRow, "emailed_to" | "email_skipped_reason">): string {
  if (r.emailed_to) return `Emailed to ${r.emailed_to}`;
  switch (r.email_skipped_reason) {
    case "no_email_on_file": return "Not emailed: no email on file (portal and print only)";
    case "email_suppressed": return "Not emailed: the address is suppressed (bounced or unsubscribed)";
    case "not_requested": return "Not emailed (not requested)";
    default: return r.email_skipped_reason ? `Not emailed (${r.email_skipped_reason})` : "";
  }
}

export const RATE_BASIS: { value: string; label: string }[] = [
  { value: "notice", label: "Services Australia notice" },
  { value: "interim", label: "Interim (awaiting assessment)" },
  { value: "hardship", label: "Hardship reduction" },
  { value: "grandfathered", label: "Grandfathered (HCP no worse off)" },
  { value: "lifetime_cap_reached", label: "Lifetime cap reached (no contribution)" },
];
export const basisLabel = (v: string) => RATE_BASIS.find((b) => b.value === v)?.label ?? v;

/** Plain-language text for the server's refusals. */
export function sahStatementError(message: string | undefined | null): string {
  const m = String(message ?? "");
  if (m.startsWith("services_not_claimed")) return "Some delivered services in this month have no claim line yet: build them in SaH Claims first.";
  if (m.startsWith("contributions_not_worked_out")) return "Some claim lines have no contribution worked out: fix them in SaH Claims (Validate drafts) first.";
  if (m.startsWith("lines_need_reprice")) return "Some draft claim lines no longer match the rules on their service date (for example a new contribution rate): use \u201cUpdate drafts\u201d in SaH Claims first.";
  if (m.includes("already_issued")) return "A statement for this month has already been issued.";
  if (m.startsWith("final_issued")) return "A final statement was issued for this month: no regular statement can follow it.";
  if (m.startsWith("charging_start_not_set")) return "Choose the month statements start charging contributions from (at the top of this page) first.";
  if (m.startsWith("charging_start_locked")) return "The charging start cannot change once statements have been issued.";
  if (m.startsWith("before_charging_start")) return "This month is before the month statements start charging contributions from.";
  if (m.startsWith("figures_changed")) return "The statement's figures changed since the preview (a late line or an adjustment): check the preview again.";
  if (m.includes("month_not_ended")) return "A monthly statement can only be issued once the month has ended.";
  if (m.includes("a rate already starts on that date")) return "A rate already starts on that date.";
  if (m.includes("grandfathered_above_25")) return "A grandfathered HCP care recipient pays at most 25% for independence and everyday living.";
  if (m.includes("grandfathered_nil")) return "This grandfathered HCP care recipient paid no income-tested care fee under their package, so pays no contribution.";
  if (m.includes("grandfathered_basis_needs_transition")) return "Record the client's Home Care Package transition, first approved on or before 12 September 2024, before using the grandfathered basis.";
  if (m.includes("read_only")) return "Your access is read-only.";
  if (m.includes("not authorised") || m.includes("not in your organisation")) return "Only managers and administrators of this organisation can do this.";
  if (m.includes("a reason is required")) return "Give a reason of at least 5 characters.";
  if (m.includes("non-zero amount")) return "Enter a non-zero amount in dollars and cents.";
  return m || "Something went wrong";
}

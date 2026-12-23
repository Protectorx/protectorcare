// NDIS claim deadlines: how long is left to make the payment request for a delivered support.
//
// The rule (ndis.gov.au, "New 90-day claiming timeframe starts 1 December 2026", updated 11 Dec 2026, and
// "Guide to getting paid", updated 9 Dec 2026, both read 23 Dec 2026): from 1 Dec 2026 a payment request must
// be made within 90 days of the day the support was delivered, and a later request is not paid unless
// exceptional circumstances apply. The claim gate (tg_enforce_claim_gates) refuses a new claim once the support
// is older than its window; this module tells people before that happens.
//
// Mirrors public.ndis_claim_deadline() in supabase/migrations/20261223140300_ndis_claim_deadline_ageing.sql.
// The two must agree: src/test/claim-deadline.test.ts and supabase/tests/ndis_claim_deadline_regression.sql pin
// the same cases.
import { claimWindowDaysFor } from "@/lib/rates-engine";

/** How close a support is to its claim deadline, from least to most urgent. */
export type ClaimDeadlineLevel =
  | "ok"
  | "due_soon"
  | "urgent"
  | "final"
  | "past_90_days"
  | "expired";

export const CLAIM_DEADLINE_LEVELS: readonly ClaimDeadlineLevel[] = [
  "ok", "due_soon", "urgent", "final", "past_90_days", "expired",
];

/** Days left (against the 90-day mark) at which each warning starts: 60, 75 and 85 days after delivery. */
export const WARN_DAYS_LEFT = { due_soon: 30, urgent: 15, final: 5 } as const;

/** The NDIA's claiming timeframe. Warnings always count against it, whatever the delivery date. */
export const NDIA_CLAIM_DAYS = 90;

export interface ClaimDeadline {
  /** The statutory window for the delivery date: 90 days from 1 Dec 2026, 730 before. */
  statutoryWindowDays: number;
  /** Days the claim gate allows: the statutory window, narrowed by the organisation's own setting. */
  windowDays: number;
  /** Days the warnings count against: the window, but never more than 90. */
  warnWindowDays: number;
  /** The date to claim by: delivery plus warnWindowDays (yyyy-mm-dd). */
  warnDeadline: string;
  /** Last day the claim gate accepts a new claim for this support (yyyy-mm-dd). Later than warnDeadline only
   *  for supports delivered before 1 Dec 2026. */
  deadline: string;
  /** Days from `on` to the 90-day mark (or to the narrower window). Negative once it has passed. */
  daysLeft: number;
  /** Days since delivery. */
  ageDays: number;
  level: ClaimDeadlineLevel;
}

const ISO = /^(\d{4})-(\d{2})-(\d{2})/;

function dayNumber(iso: string): number {
  const m = ISO.exec(iso);
  if (!m) throw new Error(`not a date: ${iso}`);
  return Math.round(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 86_400_000);
}

function isoFromDayNumber(n: number): string {
  return new Date(n * 86_400_000).toISOString().slice(0, 10);
}

/**
 * Where a support delivered on `delivered` stands on `on` (both yyyy-mm-dd, the organisation's local dates).
 * `orgWindowDays` is claim_gate_config.claim_window_days: 0 means the statutory window only; a positive value
 * narrows it and never widens it, as in the claim gate.
 *
 * Supports delivered before 1 Dec 2026 keep the claim gate's 730-day window, but whether the old window still
 * applies to them is not settled, so their warnings still count against 90 days and they show as past_90_days,
 * not expired, once that mark has gone.
 */
export function claimDeadline(delivered: string, on: string, orgWindowDays = 0): ClaimDeadline {
  const statutory = claimWindowDaysFor(delivered.slice(0, 10));
  const windowDays = orgWindowDays > 0 ? Math.min(orgWindowDays, statutory) : statutory;
  const warnWindowDays = Math.min(windowDays, NDIA_CLAIM_DAYS);
  const start = dayNumber(delivered);
  const ageDays = dayNumber(on) - start;
  const daysLeft = warnWindowDays - ageDays;
  let level: ClaimDeadlineLevel;
  if (ageDays > windowDays) level = "expired";
  else if (ageDays > warnWindowDays) level = "past_90_days";
  else if (daysLeft <= WARN_DAYS_LEFT.final) level = "final";
  else if (daysLeft <= WARN_DAYS_LEFT.urgent) level = "urgent";
  else if (daysLeft <= WARN_DAYS_LEFT.due_soon) level = "due_soon";
  else level = "ok";
  return {
    statutoryWindowDays: statutory, windowDays, warnWindowDays,
    warnDeadline: isoFromDayNumber(start + warnWindowDays), deadline: isoFromDayNumber(start + windowDays),
    daysLeft, ageDays, level,
  };
}

/** Higher is more urgent. */
export function levelRank(level: ClaimDeadlineLevel): number {
  return CLAIM_DEADLINE_LEVELS.indexOf(level);
}

export const LEVEL_LABEL: Record<ClaimDeadlineLevel, string> = {
  ok: "On track",
  due_soon: "Due soon",
  urgent: "Urgent",
  final: "Final days",
  past_90_days: "Over 90 days",
  expired: "Deadline passed",
};

/** Badge variant for each level, using the app's Badge variants. */
export const LEVEL_BADGE: Record<ClaimDeadlineLevel, "secondary" | "outline" | "default" | "destructive"> = {
  ok: "secondary",
  due_soon: "outline",
  urgent: "default",
  final: "destructive",
  past_90_days: "destructive",
  expired: "destructive",
};

/** When to claim by, and (for supports delivered before 1 Dec 2026) how long the claim gate still accepts it. */
export function deadlineTitle(d: Pick<ClaimDeadline, "warnDeadline" | "deadline">): string {
  return d.deadline === d.warnDeadline
    ? `Claim by ${d.warnDeadline}`
    : `Claim by ${d.warnDeadline}, 90 days after delivery (the claim gate still accepts it until ${d.deadline})`;
}

/** One line saying how long is left, for a table cell or a tooltip. */
export function daysLeftText(d: Pick<ClaimDeadline, "daysLeft" | "level" | "deadline">): string {
  if (d.level === "expired") return `Deadline passed (${d.deadline})`;
  if (d.level === "past_90_days") return `${-d.daysLeft} day${d.daysLeft === -1 ? "" : "s"} past the 90-day mark`;
  if (d.daysLeft === 0) return "Last day";
  return `${d.daysLeft} day${d.daysLeft === 1 ? "" : "s"} left`;
}

/** What each stage of an unclaimed support means, and what to do next. */
export type AgeingStage =
  | "not_invoiced"
  | "invoice_draft"
  | "invoice_returned"
  | "claim_missing"
  | "claim_draft"
  | "awaiting_outcome"
  | "claim_rejected";

export const STAGE_LABEL: Record<AgeingStage, string> = {
  not_invoiced: "Not billed yet",
  invoice_draft: "Invoice not issued",
  invoice_returned: "Invoice returned",
  claim_missing: "No claim made",
  claim_draft: "Claim not lodged",
  awaiting_outcome: "Exported, no outcome",
  claim_rejected: "Claim rejected",
};

export const STAGE_NEXT_STEP: Record<AgeingStage, string> = {
  not_invoiced: "Billing has not picked this shift up. Check the shift's alerts (price, plan or authorisation), fix the cause, then bill it from Finance, From Shifts.",
  invoice_draft: "The shift is on an invoice that has not been issued. Issue it so the claim (or the plan manager's claim) can be made.",
  invoice_returned: "The payer or plan manager sent the invoice back. Correct it and send it again so they can claim in time.",
  claim_missing: "The invoice was issued but no NDIS claim was created. Create the claim from NDIS Claims.",
  claim_draft: "The claim is saved but has not been lodged with the NDIA. Lodge it (bulk claim file or myplace).",
  awaiting_outcome: "The claim went into a bulk claim file a week or more ago and no payment outcome has been imported. Check the file was uploaded to myplace; if it was not, lodge it now.",
  claim_rejected: "The NDIA rejected the claim. Fix the cause and lodge it again before the deadline.",
};

export interface AgeingRow {
  source_kind: "claim" | "shift";
  source_id: string;
  tenant_id: string;
  client_id: string;
  /** The shift this support is (a claim's own shift, or the shift itself), if any. */
  shift_id: string | null;
  client_name: string | null;
  stage: AgeingStage;
  delivered_on: string;
  support_item_number: string | null;
  amount: number | null;
  claim_route: string | null;
  claim_reference: string | null;
  note: string | null;
  today: string;
  age_days: number;
  statutory_window_days: number;
  window_days: number;
  warn_window_days: number;
  warn_deadline: string;
  deadline: string;
  days_left: number;
  level: ClaimDeadlineLevel;
  /** The order to work through rows: final 0, past_90_days 1, urgent 2, due_soon 3, ok 4, expired 5. */
  work_order: number;
}

/** Where to act on a row: the claims list for a claim, the shift itself for a shift. */
export function ageingRowLink(r: Pick<AgeingRow, "source_kind" | "source_id" | "delivered_on">): string {
  return r.source_kind === "claim"
    ? "/client-management?tab=ndis_claims"
    : `/client-management?tab=shifts&shift=${encodeURIComponent(r.source_id)}&date=${encodeURIComponent(r.delivered_on)}`;
}

export interface AgeingSummary {
  /** Rows at each level. */
  counts: Record<ClaimDeadlineLevel, number>;
  /** Known dollar value at each level (rows without an amount count as zero; see `unpriced`). */
  amounts: Record<ClaimDeadlineLevel, number>;
  /** Rows with no amount yet (not billed, or an old invoice that has no line for the shift), at any level. */
  unpriced: number;
  /** Rows that need attention now: due_soon or worse. */
  needsAction: number;
  /** The row with the fewest days left that is not yet expired, if any. */
  nextDeadline: AgeingRow | null;
}

export function summariseAgeing(rows: readonly AgeingRow[]): AgeingSummary {
  const counts = Object.fromEntries(CLAIM_DEADLINE_LEVELS.map((l) => [l, 0])) as Record<ClaimDeadlineLevel, number>;
  const amounts = Object.fromEntries(CLAIM_DEADLINE_LEVELS.map((l) => [l, 0])) as Record<ClaimDeadlineLevel, number>;
  let unpriced = 0;
  let nextDeadline: AgeingRow | null = null;
  for (const r of rows) {
    counts[r.level] += 1;
    if (r.amount == null) unpriced += 1;
    else amounts[r.level] = Math.round((amounts[r.level] + Number(r.amount)) * 100) / 100;
    if (r.level !== "expired" && r.level !== "past_90_days"
        && (nextDeadline === null || r.days_left < nextDeadline.days_left)) nextDeadline = r;
  }
  const needsAction = rows.filter((r) => levelRank(r.level) >= levelRank("due_soon")).length;
  return { counts, amounts, unpriced, needsAction, nextDeadline };
}

/** Order to work through: the last few days first, then what is already past 90 days but can still be claimed,
 *  then the rest by time left. Expired rows go last. The same order as the view's work_order column. */
export const WORK_ORDER: Record<ClaimDeadlineLevel, number> = {
  final: 0, past_90_days: 1, urgent: 2, due_soon: 3, ok: 4, expired: 5,
};

/** Rows in the order to work through them; within a level, fewest days left first, then oldest delivery. */
export function sortByUrgency<T extends Pick<AgeingRow, "level" | "days_left" | "delivered_on">>(rows: readonly T[]): T[] {
  return [...rows].sort((a, b) =>
    WORK_ORDER[a.level] - WORK_ORDER[b.level]
    || a.days_left - b.days_left
    || a.delivered_on.localeCompare(b.delivered_on));
}

/** Today's date where the browser is (yyyy-mm-dd), not UTC: in Australia the UTC date is still yesterday until
 *  10 or 11 in the morning, which would understate how old a support is. */
export function localIsoDate(now: Date = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** A claim still to be lodged with the NDIA: a draft never exported to the bulk claim file, or a rejected
 *  claim. The same test as the claim rows of public.ndis_claim_ageing. */
export function claimNeedsLodging(c: { status?: string | null; payment_status?: string | null }): boolean {
  return (c.status === "draft" && c.payment_status == null) || c.status === "rejected";
}

/** The delivery date the claim window counts from, as the claim gate takes it. */
export function claimDeliveredOn(c: { supports_delivered_from?: string | null; claim_date?: string | null }): string | null {
  return c.supports_delivered_from || c.claim_date || null;
}

// Weekly participant invoices (migration 20260929040000_weekly_participant_invoices).
//
// Each participant gets ONE invoice per billing week (Monday–Sunday of the service date) per payer.
// Completed shifts accumulate as lines on that week's DRAFT invoice; after the week closes (Monday
// 00:00 in the tenant's timezone) the finalisation job issues it with a real number, or staff can
// "Issue now". A shift is on at most one live invoice (public.invoice_shift_links).
import { dbUntyped } from "@/integrations/supabase/db";

export const WEEKLY_SOURCE = "participant_week";

/** Monday of the billing week holding an ISO date (yyyy-mm-dd). Pure date arithmetic, no timezone. */
export function billingWeekStart(isoDate: string): string {
  const [y, m, d] = isoDate.slice(0, 10).split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const dow = dt.getUTCDay(); // 0 = Sunday
  dt.setUTCDate(dt.getUTCDate() - ((dow + 6) % 7));
  return dt.toISOString().slice(0, 10);
}

/** Sunday that ends the billing week starting on `weekStart`. */
export function billingWeekEnd(weekStart: string): string {
  const [y, m, d] = weekStart.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + 6)).toISOString().slice(0, 10);
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** 2026-10-16 → 16 Oct 2026 (any other text is returned as it is). */
export function visitDateText(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
  const month = m ? Number(m[2]) : 0;
  return m && month >= 1 && month <= 12 ? `${Number(m[3])} ${MONTHS[month - 1]} ${m[1]}` : iso;
}

/** "Sam on 16 Oct 2026": a visit named by its participant and date. */
export function visitLabel(participant: string | null | undefined, date: string | null | undefined): string {
  const who = participant?.trim() || "Participant";
  return date?.trim() ? `${who} on ${visitDateText(date)}` : who;
}

/** "15–21 Sep" or "29 Sep – 5 Oct". */
export function billingWeekLabel(weekStart: string): string {
  const end = billingWeekEnd(weekStart);
  const [, sm, sd] = weekStart.split("-").map(Number);
  const [, em, ed] = end.split("-").map(Number);
  return sm === em ? `${sd}–${ed} ${MONTHS[em - 1]}` : `${sd} ${MONTHS[sm - 1]} – ${ed} ${MONTHS[em - 1]}`;
}

export type InvoiceLike = {
  invoice_number: string | null;
  status: string;
  source_type?: string | null;
  billing_week_start?: string | null;
  /** Set while a disputed weekly invoice is back in draft for correction (migration 20260929090100). */
  reopened_at?: string | null;
};

/** A weekly draft that is still collecting the week's shifts (not a disputed invoice under correction). */
export function isOpenWeeklyDraft(inv: InvoiceLike): boolean {
  return inv.source_type === WEEKLY_SOURCE && inv.status === "draft" && !inv.reopened_at;
}

/** A disputed weekly invoice reverted to draft: it keeps its number and shifts and is re-issued as <base>-NN. */
export function isReopenedWeeklyDraft(inv: InvoiceLike): boolean {
  return inv.source_type === WEEKLY_SOURCE && inv.status === "draft" && !!inv.reopened_at;
}

/** The number a re-issue gets: the original number plus a two-digit revision (INV-0101 -> INV-0101-01). */
export function revisionNumber(base: string, revision: number): string {
  return `${base}-${String(revision).padStart(2, "0")}`;
}

/** An open weekly draft carries a placeholder number until it is issued; never show the placeholder. */
export function invoiceDisplayNumber(inv: InvoiceLike): string {
  if (isReopenedWeeklyDraft(inv)) return `${inv.invoice_number ?? "—"} (in correction)`;
  if (isOpenWeeklyDraft(inv)) {
    return inv.billing_week_start ? `Draft · week of ${billingWeekLabel(inv.billing_week_start)}` : "Draft (weekly)";
  }
  return inv.invoice_number ?? "—";
}

/** Payer bucket label from the server's billing_payer_key ("<config_key>:<care_plan>:<partner>"). */
export function payerLabel(payerKey: string | null | undefined): string {
  const config = (payerKey ?? "").split(":")[0];
  switch (config) {
    case "ndis.ndia_managed": return "NDIA-managed";
    case "ndis.plan_managed": return "Plan-managed";
    case "ndis.self_managed": return "Self-managed";
    case "aged_care.sah": return "Support at Home";
    default: return config ? config : "Payer";
  }
}

export type ShiftInvoiceRef = {
  invoice_id: string;
  invoice_number: string;
  status: string;
  total: number | null;
  source_type: string;
  billing_week_start: string | null;
};

type LinkRow = {
  shift_id: string;
  invoice_id: string;
  invoices: { id: string; invoice_number: string; status: string; total: number | null; source_type: string; billing_week_start: string | null; deleted_at: string | null } | null;
};
type LegacyRow = { id: string; invoice_number: string; status: string; total: number | null; source_id: string; source_type: string };

/**
 * The live invoice for each shift: a weekly invoice line link, or a legacy per-shift invoice
 * (source_type client_shift). Throws on any query error — callers must show it, never an empty state.
 */
export async function fetchShiftInvoiceMap(tenantId: string, shiftIds: string[]): Promise<Map<string, ShiftInvoiceRef>> {
  const out = new Map<string, ShiftInvoiceRef>();
  if (shiftIds.length === 0) return out;
  const chunks: string[][] = [];
  for (let i = 0; i < shiftIds.length; i += 200) chunks.push(shiftIds.slice(i, i + 200));
  for (const ids of chunks) {
    const [links, legacy] = await Promise.all([
      dbUntyped.from("invoice_shift_links")
        .select("shift_id, invoice_id, invoices(id, invoice_number, status, total, source_type, billing_week_start, deleted_at)")
        .eq("tenant_id", tenantId).is("released_at", null).in("shift_id", ids),
      dbUntyped.from("invoices")
        .select("id, invoice_number, status, total, source_id, source_type")
        .eq("tenant_id", tenantId).in("source_type", ["client_shift", "shift"]).is("deleted_at", null).in("source_id", ids),
    ]);
    if (links.error) throw new Error(links.error.message);
    if (legacy.error) throw new Error(legacy.error.message);
    for (const r of (legacy.data ?? []) as LegacyRow[]) {
      out.set(r.source_id, { invoice_id: r.id, invoice_number: r.invoice_number, status: r.status, total: r.total, source_type: r.source_type, billing_week_start: null });
    }
    for (const r of (links.data ?? []) as LinkRow[]) {
      const inv = r.invoices;
      if (!inv || inv.deleted_at) continue;
      out.set(r.shift_id, {
        invoice_id: inv.id, invoice_number: inv.invoice_number, status: inv.status, total: inv.total,
        source_type: inv.source_type, billing_week_start: inv.billing_week_start,
      });
    }
  }
  return out;
}

export type BillResult = {
  shift_id: string;
  billed: boolean;
  existing?: boolean;
  invoice_id?: string;
  invoice_number?: string;
  new_invoice?: boolean;
  week_start?: string;
  week_closed?: boolean;
  total?: number;
  /** Why it wasn't billed, e.g. billing_failed, awaiting_claim_review, awaiting_reauthorisation (BILL_REFUSAL_REASONS). */
  reason?: string;
  /** Plain-language "what to fix", set by bill_selected_shifts for engagement / classification refusals. */
  blocker?: string;
  /** The care plan the blocker is about (open it to fix the blocker). */
  care_plan_id?: string;
  /** Set with reason billing_failed: the database error that stopped this visit's billing. */
  error?: string | null;
};

/**
 * bill_selected_shifts' reason for a visit whose billing raised an error: only that visit's billing was rolled back
 * (nothing was charged for it), a billing_failed shift alert was raised, and the other selected visits still billed.
 */
export const BILLING_FAILED = "billing_failed";

export function isBillingFailure(r: Pick<BillResult, "reason">): boolean {
  return r.reason === BILLING_FAILED;
}

/** A visit that was really billed: billed true, and not a billing failure (whatever else the body says). */
function isBilled(r: Pick<BillResult, "billed" | "reason">): boolean {
  return r.billed === true && !isBillingFailure(r);
}

/** What a billing failure says for one visit ("Sam on 16 Oct 2026"). */
export function billingFailedText(label: string): string {
  return `Couldn't invoice ${label} — billing failed; nothing was charged for this visit. The team has been alerted.`;
}

/** Where a subcontractor shift's two sign-offs are given (FIXES5 D16): the same words wherever the app points there. */
export const SHIFT_AUTH_POINTER = "(Subcontractor Claims → Shift authorisations)";

/** Short wording for a refusal reason when the server sent no blocker sentence. */
export const BILL_REFUSAL_REASONS: Record<string, string> = {
  no_unit_price: "no price",
  no_hours: "no hours",
  zero_total: "zero total",
  not_completed: "not completed",
  unauthorized_subcontractor: "subcontractor delivery not authorised",
  segment_not_billable: "segment not billable",
  shift_not_found: "not found",
  no_classification: "the care plan has no billing classification",
  classification_pending: "the care plan's NDIS plan management type isn't set",
  classification_superseded: "the plan classification for that date was replaced",
  awaiting_claim_review: "its subcontractor claim still needs both sign-offs (Subcontractor claims)",
  // A subcontractor's visit whose two sign-offs were cleared after both were given, because what it bills changed
  // (more hours, an approved overrun, another price-guide unit, an edit of its price, times or support item, or a
  // raise or another item found at billing or when it left its invoice — FIXES6 D17): nothing was billed and no
  // liability was recorded. It waits for two fresh sign-offs on the Shift authorisations card, which bill it. A
  // refusal waiting on people, not a billing failure.
  awaiting_reauthorisation: `the sign-offs were cleared because the hours, price or support item changed — both people need to sign again ${SHIFT_AUTH_POINTER}`,
  claim_not_submitted: "the subcontractor hasn't submitted this visit on an invoice yet",
  claim_rejected: "its subcontractor claim was rejected",
  billed_through_prtcas_claim: "it is billed through its subcontractor claim (Subcontractor claims)",
  classification_not_claimable: "the care plan's classification isn't claimable",
  config_missing: "the plan's billing route is not configured",
  no_engagement_for_service_date: "no care plan covers the shift date",
  ambiguous_engagement: "more than one care plan covers the shift date",
  care_plan_not_for_client: "the shift is linked to another participant's care plan",
  care_plan_not_covering_date: "the care plan chosen for the shift no longer covers its date (choose another on the shift)",
  care_plan_wrong_programme: "the care plan chosen for the shift is of another kind (choose another on the shift)",
  // SEC7A2: an attendance record held because its clock times differ from the device's; deciding them bills the shift.
  clock_times_undecided: "a check-in or check-out reached the server more than 10 minutes from the device's time: decide the times on the shift's \"Clock time differs\" alert",
  // Q40 (20261225110200): only a plan that is live on the shift's date bills it.
  no_live_engagement_for_service_date: "the care plan covering the shift date isn't active: it is cancelled, expired, under review or not yet approved (make the right plan active, or add the plan that replaces it)",
  care_plan_cancelled: "the care plan chosen for the shift was cancelled (choose the plan that replaces it on the shift)",
  care_plan_not_live: "the care plan chosen for the shift wasn't active on the shift's date: it had stopped, or is not yet approved (choose another on the shift)",
};

/** Why a shift was not invoiced: the server's blocker sentence when there is one, else a short reason. */
export function refusalText(r: Pick<BillResult, "reason" | "blocker">): string {
  const blocker = r.blocker?.trim();
  if (blocker) return blocker;
  return BILL_REFUSAL_REASONS[r.reason ?? ""] ?? (r.reason ? r.reason.replace(/_/g, " ") : "refused");
}

/** What bill_my_completed_shift (bill_completed_shift for the caller's own visit) returns, as the completion wizard reads it. */
export type CompletionBill = Pick<BillResult, "billed" | "existing" | "reason" | "blocker" | "week_start">;

export type CompletionToast = { tone: "success" | "warning"; message: string; description?: string };

/**
 * The completion wizard's toast for its billing call (FIXES5 D15). A visit that wasn't billed is explained in the same
 * words as From Shifts' "Not invoiced" panel (refusalText); a visit newly added to its week's invoice says so; one that
 * was already on an invoice says nothing (null).
 */
export function completionBillingToast(bill: CompletionBill | null | undefined, participant: string | null | undefined): CompletionToast | null {
  if (!bill || !isBilled(bill)) {
    const why = bill && (bill.blocker?.trim() || bill.reason) ? refusalText(bill) : "the server didn't say why";
    return {
      tone: "warning",
      message: "Shift completed, but it wasn't billed automatically.",
      description: `${why.charAt(0).toUpperCase()}${why.slice(1)}${/[.!?]$/.test(why) ? "" : "."} Your office will need to review it before it can be invoiced.`,
    };
  }
  if (!bill.existing && bill.week_start) {
    return { tone: "success", message: `Added to ${participant || "the participant"}'s invoice for the week of ${billingWeekLabel(bill.week_start)}.` };
  }
  return null;
}

export type RefusalGroup = {
  text: string;
  /** true when `text` is the server's blocker sentence (list the shifts it covers under it). */
  blocker: boolean;
  shifts: Array<{ shift_id: string; label: string }>;
  care_plan_id?: string;
  /** true for a billing failure (one visit per group): its billing raised an error and was rolled back. */
  failed?: boolean;
  /** A billing failure's database error, as the alert records it. */
  detail?: string;
};

/**
 * Refused shifts grouped by what blocks them. A blocker sentence already names the participant and the
 * plan, so shifts sharing one are listed once with their dates; a bare reason is listed per shift, and so is
 * a billing failure (in its own words). `labelOf` names a visit: "Sam on 16 Oct 2026".
 */
export function groupRefusals(refused: BillResult[], labelOf: (shiftId: string) => string): RefusalGroup[] {
  const groups = new Map<string, RefusalGroup>();
  for (const r of refused) {
    const label = labelOf(r.shift_id);
    if (isBillingFailure(r)) {
      const detail = r.error?.trim();
      groups.set(`f:${r.shift_id}`, {
        text: billingFailedText(label), blocker: false, failed: true, shifts: [{ shift_id: r.shift_id, label }],
        ...(detail ? { detail } : {}),
      });
      continue;
    }
    const blocker = r.blocker?.trim();
    const key = blocker ? `b:${blocker}` : `s:${r.shift_id}`;
    const text = blocker ? blocker : `${label}: ${refusalText(r)}`;
    const g = groups.get(key) ?? { text, blocker: !!blocker, shifts: [], care_plan_id: r.care_plan_id };
    g.shifts.push({ shift_id: r.shift_id, label });
    groups.set(key, g);
  }
  return [...groups.values()];
}

export type IssueResult = {
  issued: boolean;
  invoice_id: string;
  invoice_number?: string;
  total?: number;
  reason?: string;
  week_start?: string;
  ndis_claims_created?: number;
  ndis_claim_errors?: number;
  pm_review_error?: string | null;
  /** Set when reason = "error": the database error that stopped this invoice being issued. */
  error?: string | null;
};

const ISSUE_REASONS: Record<string, string> = {
  week_open: "the week hasn't closed yet",
  already_issued: "already issued",
  empty: "no billable lines left — the empty draft was withdrawn",
  deleted: "the invoice was deleted",
  not_a_weekly_invoice: "not a weekly invoice",
  reopened_use_reissue: "it is a disputed invoice under correction — use Re-issue in the invoice list",
  // Q40: a week's draft for a cancelled plan is held: move its lines to the plan that replaces it, or cancel it.
  care_plan_cancelled: "its care plan was cancelled — move its shifts to the plan that replaces it, or cancel the draft",
};
export function issueReasonText(reason: string | undefined, error?: string | null): string {
  if (reason === "error") return error ? `failed: ${error}` : "failed";
  return ISSUE_REASONS[reason ?? ""] ?? (reason ? reason.replace(/_/g, " ") : "refused");
}

/**
 * Group bill results by the weekly invoice they landed on (one entry per invoice). Only a visit that was really
 * billed counts as added; a billing failure is refused (and also listed in `failed`), never added.
 */
export function summariseBillResults(results: BillResult[]) {
  const byInvoice = new Map<string, { invoiceId: string; weekStart: string | null; weekClosed: boolean; shifts: number; isNew: boolean }>();
  for (const r of results) {
    if (!isBilled(r) || r.existing || !r.invoice_id) continue;
    const cur = byInvoice.get(r.invoice_id) ?? { invoiceId: r.invoice_id, weekStart: r.week_start ?? null, weekClosed: !!r.week_closed, shifts: 0, isNew: false };
    cur.shifts += 1;
    cur.isNew = cur.isNew || !!r.new_invoice;
    byInvoice.set(r.invoice_id, cur);
  }
  return {
    added: results.filter((r) => isBilled(r) && !r.existing),
    already: results.filter((r) => isBilled(r) && !!r.existing),
    refused: results.filter((r) => !isBilled(r)),
    failed: results.filter(isBillingFailure),
    invoices: [...byInvoice.values()],
  };
}

const BILL_BATCH_ERRORS: Record<string, string> = {
  unauthenticated: "Your session has ended — sign in again. Nothing was invoiced.",
  "Only managers and admins can invoice shifts": "Only managers and admins can invoice shifts. Nothing was invoiced.",
  "Select at least one shift": "Select at least one shift.",
  "Some selected shifts were not found in your organisation":
    "Some selected shifts no longer exist in your organisation, so nothing was invoiced. Reload the list and try again.",
};

/** bill_selected_shifts' batch-level refusals (the whole batch, nothing invoiced) in plain words; anything else as sent. */
export function billBatchErrorText(msg: string | null | undefined): string {
  const m = (msg ?? "").trim();
  const unpriced = /^UNPRICED_SHIFTS:\s*(.+)$/s.exec(m);
  if (unpriced) {
    const t = unpriced[1].trim();
    return `${t.charAt(0).toUpperCase()}${t.slice(1)}${/[.!?]$/.test(t) ? "" : "."} Set the support item / price on each shift, then invoice again.`;
  }
  return BILL_BATCH_ERRORS[m] ?? (m || "Invoicing failed.");
}

// ── Restoring a deleted invoice (Data Recycle; FIXES7 D22) ───────────────────────────────────────────────────────────
//
// Soft-deleting an invoice frees its visits for billing again; restoring it links them back. The server refuses the
// restore, and changes nothing, when a visit on it wouldn't be billed right now at that line's amount and support item
// (its two sign-offs were cleared, or don't cover the line), when a visit has been billed on another invoice since, and
// when the participant's week already has an open draft. Data Recycle shows these as errors in the words below — never
// as "restored".

/** A refused restore, in words: what happened (message) and why, and what to do (description). */
export type RestoreRefusal = { message: string; description: string };

/** The server's 23514 "Re-sign these visits first, then bill them again: <visit>; <visit>." (the visits it names). */
const RESIGN_FIRST = /^Re-sign these visits first, then bill them again: ([\s\S]+?)\.?$/;
/** The server's 23505 when a visit on the invoice is live on another invoice. */
const BILLED_ELSEWHERE = "This invoice can't be restored: one of its shifts has been billed on another invoice since it was deleted";
/** The unique index that allows one open weekly draft per participant, week and payer (its 23505 names it). */
const OPEN_WEEK_DRAFT_INDEX = "invoices_open_week_draft_uq";

/** A refused restore of a deleted invoice in plain words; null when the error is not one of these refusals. */
export function invoiceRestoreRefusal(err: { message?: string | null } | null | undefined): RestoreRefusal | null {
  const m = (err?.message ?? "").trim();
  const resign = RESIGN_FIRST.exec(m);
  if (resign) {
    return {
      message: "Invoice not restored: these visits must be signed again first.",
      description: `${resign[1]}. Their sign-offs were cleared, or don't cover the amount and support item on this invoice, so restoring it would bill them without both sign-offs. Nothing was changed. Once two people sign each visit again (Subcontractor Claims), it is billed on a new invoice line.`,
    };
  }
  if (m.startsWith(BILLED_ELSEWHERE)) {
    return {
      message: "Invoice not restored: one of its visits has been billed since.",
      description: "A visit on this invoice was billed on another invoice after this one was deleted, so restoring it would bill that visit twice. Nothing was changed.",
    };
  }
  if (m.includes(OPEN_WEEK_DRAFT_INDEX)) {
    return {
      message: "Invoice not restored: the participant already has a draft invoice for that week.",
      description: "A participant has one draft invoice per week, and a new one was started for that week after this one was deleted. Nothing was changed.",
    };
  }
  return null;
}

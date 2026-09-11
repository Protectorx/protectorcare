// Cancellation two-rule-set engine (addendum §5, hard rule 4) — PURE.
//
// Two INDEPENDENT rule sets, evaluated per cancellation, both shown at the
// moment of cancellation:
//
//   Worker-pay policy    what the provider pays the worker. Tenant policy
//                        (rule CANC-01, default 48h notice window) — the §7
//                        48h-vs-7-day product decision stays OPEN; both rule
//                        sets are modelled regardless, this is just the dial.
//   NDIS claimability    what the provider can claim from the plan. Fixed by
//                        the PAPL: short notice = fewer than 7 CLEAR days for
//                        DSW-delivered supports, 2 clear business days
//                        otherwise; claimable up to 100% only when ALL THREE
//                        conditions hold (couldn't refill, worker had to be
//                        paid, term in the service agreement) — attestable
//                        fields, not vibes.
//
// THE GAP: a cancellation between the worker-pay window and the claiming
// window (say 3 days' notice under a 48h policy). Policy says don't pay the
// worker — but "the worker had to be paid" is a claiming CONDITION, so the
// claim fails too and the provider absorbs a claimable slot as pure loss.
// Paying the worker would have made the claim stand. The engine surfaces this
// as `gap` with the forgone revenue, so the decision is made with open eyes.
import { RATES } from "@/lib/rates-engine";

export interface CancellationConditions {
  couldNotRefill: boolean;
  workerHadToBePaid: boolean;
  termInServiceAgreement: boolean;
}

export interface CancellationInput {
  cancelledAt: string;      // ISO timestamp of the cancellation moment
  shiftDate: string;        // YYYY-MM-DD
  startTime: string;        // HH:MM
  deliveredByDsw: boolean;  // DSW supports → 7-clear-day rule; else 2 clear business days
  workerPayWindowHours: number; // tenant policy (CANC-01), default 48
  conditions: CancellationConditions;
  rosteredHours: number;
  unitPrice: number;        // shift's snapshotted NDIS price (revenue basis)
}

export interface CancellationEvaluation {
  noticeHours: number;
  clearDays: number;
  clearBusinessDays: number;
  workerPay: {
    payable: boolean;
    windowHours: number;
  };
  claim: {
    rule: "7_clear_days" | "2_clear_business_days";
    shortNotice: boolean;       // inside the claiming window at all
    claimable: boolean;         // short notice AND all three conditions
    missingConditions: Array<keyof CancellationConditions>;
  };
  /** Short-notice claimable-but-for-worker-pay: the provider absorbs a
   *  claimable slot as pure loss. Paying the worker would make the claim stand. */
  gap: boolean;
  outcome: "payable_and_claimable" | "payable_not_claimable" | "gap_absorbed"
    | "claimable_not_payable" | "not_claimable";
  revenueBasis: number;        // hours × price — what a 100% CANC claim is worth
  /** SCHADS min-engagement floor applied to what the worker would be paid. */
  payItemHours: number;
}

// start_time arrives as HH:MM from form inputs but HH:MM:SS from the database
// (postgres `time` columns). Appending ":00" to the latter built an invalid
// "T09:00:00:00" timestamp — Date.parse returned NaN, exactNoticeHours became
// NaN, and NaN < windowHours is false, so EVERY cancellation evaluated "not
// payable" regardless of notice. Normalise to HH:MM before building the ISO.
const shiftStartMs = (shiftDate: string, startTime: string): number =>
  Date.parse(`${shiftDate}T${(startTime || "00:00").padStart(5, "0").slice(0, 5)}:00`);

/** CLEAR days: complete calendar days strictly between the cancellation moment
 *  and the shift's date. Cancelling Mon 15:00 for a shift Thu (any time) leaves
 *  Tue + Wed = 2 clear days. */
export function clearDaysBetween(cancelledAt: string, shiftDate: string): number {
  const cancelDay = new Date(cancelledAt);
  const cd = Date.UTC(cancelDay.getFullYear(), cancelDay.getMonth(), cancelDay.getDate());
  const [y, m, d] = shiftDate.split("-").map(Number);
  const sd = Date.UTC(y, m - 1, d);
  return Math.max(0, Math.round((sd - cd) / 86_400_000) - 1);
}

/** Clear BUSINESS days (Mon–Fri) strictly between cancellation day and shift day. */
export function clearBusinessDaysBetween(cancelledAt: string, shiftDate: string): number {
  const cancelDay = new Date(cancelledAt);
  let cursor = Date.UTC(cancelDay.getFullYear(), cancelDay.getMonth(), cancelDay.getDate());
  const [y, m, d] = shiftDate.split("-").map(Number);
  const end = Date.UTC(y, m - 1, d);
  let n = 0;
  for (cursor += 86_400_000; cursor < end; cursor += 86_400_000) {
    const dow = new Date(cursor).getUTCDay();
    if (dow !== 0 && dow !== 6) n++;
  }
  return n;
}

export function evaluateCancellation(input: CancellationInput): CancellationEvaluation {
  const startMs = shiftStartMs(input.shiftDate, input.startTime);
  // Compare UNROUNDED notice against the policy window — 47.97h of notice must
  // not become "48.0h, not payable" through display rounding.
  const exactNoticeHours = Math.max(0, (startMs - Date.parse(input.cancelledAt)) / 3_600_000);
  const noticeHours = Math.round(exactNoticeHours * 10) / 10;
  const clearDays = clearDaysBetween(input.cancelledAt, input.shiftDate);
  const clearBusinessDays = clearBusinessDaysBetween(input.cancelledAt, input.shiftDate);

  const payable = exactNoticeHours < input.workerPayWindowHours;

  const rule = input.deliveredByDsw ? "7_clear_days" as const : "2_clear_business_days" as const;
  const shortNotice = input.deliveredByDsw
    ? clearDays < RATES.ndis.cancellation.dswClearDays
    : clearBusinessDays < RATES.ndis.cancellation.otherClearBusinessDays;

  const missing: Array<keyof CancellationConditions> = [];
  if (!input.conditions.couldNotRefill) missing.push("couldNotRefill");
  if (!input.conditions.workerHadToBePaid) missing.push("workerHadToBePaid");
  if (!input.conditions.termInServiceAgreement) missing.push("termInServiceAgreement");
  const claimable = shortNotice && missing.length === 0;

  // The gap: inside the claiming window, but the claim dies ONLY because the
  // worker wasn't paid (policy said not payable → workerHadToBePaid false).
  const gap = shortNotice && !payable && !claimable
    && missing.includes("workerHadToBePaid")
    && missing.filter((c) => c !== "workerHadToBePaid").length === 0;

  const revenueBasis = Math.round(input.rosteredHours * input.unitPrice * 100) / 100;
  // The min-engagement floor lifts a REAL short engagement to 2h — it must
  // never conjure pay out of a zero-length (data-error) shift the dialog's
  // own zero-length guard already refused to value.
  const payItemHours = input.rosteredHours > 0
    ? Math.max(input.rosteredHours, RATES.schads.minEngagementHoursDisability)
    : 0;

  const outcome: CancellationEvaluation["outcome"] =
    claimable && payable ? "payable_and_claimable"
    : payable && !claimable ? "payable_not_claimable"
    : gap ? "gap_absorbed"
    // Claimable but not payable under policy (the operator attested the worker
    // was paid anyway, outside the window): the claim stands — never label it
    // "not claimable" when a CANC claim is being drafted.
    : claimable ? "claimable_not_payable"
    : "not_claimable";

  return {
    noticeHours, clearDays, clearBusinessDays,
    workerPay: { payable, windowHours: input.workerPayWindowHours },
    claim: { rule, shortNotice, claimable, missingConditions: missing },
    gap, outcome, revenueBasis, payItemHours,
  };
}

import { orgToday } from "@/lib/org-date";
import { supabase } from "@/integrations/supabase/client";
import { dbUntyped } from "@/integrations/supabase/db";
import { orThrow } from "@/lib/db-result";
import { RATES } from "@/lib/rates-engine";

/**
 * SCHADS Award Pay Calculation Engine
 * Social, Community, Home Care and Disability Services Industry Award
 * 
 * Calculates pay based on:
 * - Classification level (1-8) with pay points
 * - Day type (weekday, saturday, sunday, public_holiday)
 * - Time-of-day loadings (evening 6pm-midnight, night midnight-6am)
 * - Overtime (first 2h at 150%, then 200%)
 * - Allowances (sleepover, broken shift)
 */

export type DayType = "weekday" | "saturday" | "sunday" | "public_holiday";
export type ShiftTimeband = "normal" | "evening" | "night";

export interface SchadsRate {
  id: string;
  classification_level: number;
  pay_point: number;
  description: string;
  // Award dimensions (Part B). Optional so legacy/pre-migration rows still type-check.
  stream?: string | null;
  employment_type?: string | null;
  base_hourly_rate: number;
  saturday_multiplier: number;
  sunday_multiplier: number;
  public_holiday_multiplier: number;
  evening_loading: number;
  night_loading: number;
  overtime_first_2h_multiplier: number;
  overtime_after_2h_multiplier: number;
  sleepover_allowance: number;
  broken_shift_allowance: number;
  /** Two-break tier (three engagements in a day). Null → rates-engine fallback. */
  broken_shift_allowance_2br?: number | null;
}

export interface SchadsPayResult {
  baseRate: number;
  effectiveRate: number;
  penaltyMultiplier: number;
  penaltyType: DayType;
  normalHours: number;
  overtimeHours: number;
  loadingAmount: number;
  overtimeAmount: number;
  allowanceAmount: number;
  basePay: number;
  totalPay: number;
  schadsLevel: number;
  breakdown: string;
  /** Hours actually PAID — max(workedHours, minimum engagement) for a qualifying shift. */
  paidHours: number;
  /** SCHADS minimum-engagement top-up: unworked hours paid to reach the floor. */
  minEngagementTopUpHours: number;
  minEngagementTopUpAmount: number;
}

/**
 * Determine day type from a date string.
 *
 * Accepts either "YYYY-MM-DD" or a full ISO timestamp. Parses the calendar
 * portion as a *local* date so getDay() returns the correct day-of-week
 * regardless of the server's timezone.
 *
 * Previously this used `new Date(dateStr).getDay()`, which parses bare
 * "YYYY-MM-DD" as UTC midnight. On a server running in any timezone west
 * of UTC, an AEST Sunday read back as Saturday, applying the 1.5×
 * Saturday penalty instead of the 2.0× Sunday penalty on every
 * Saturday→Sunday boundary shift.
 */
export function getDayType(dateStr: string, publicHolidays: string[] = []): DayType {
  if (publicHolidays.includes(dateStr)) return "public_holiday";
  const datePart = dateStr.includes("T") ? dateStr.split("T")[0] : dateStr;
  const [y, m, d] = datePart.split("-").map(Number);
  if (!y || !m || !d) {
    // Defensive: malformed input falls back to native parsing so we don't
    // silently mislabel — better to error visibly in the breakdown.
    const fallback = new Date(dateStr).getDay();
    if (fallback === 6) return "saturday";
    if (fallback === 0) return "sunday";
    return "weekday";
  }
  const day = new Date(y, m - 1, d).getDay();
  if (day === 6) return "saturday";
  if (day === 0) return "sunday";
  return "weekday";
}

/**
 * Determine the *primary* time-of-day loading band — used only for the
 * breakdown text. For the actual pay calculation use computeLoadingMinutes
 * below, which apportions each loading band by its overlap with the shift.
 */
export function getTimeband(startTime: string, endTime: string): ShiftTimeband {
  const startHour = parseInt(startTime.split(":")[0], 10);
  const endHour = parseInt(endTime.split(":")[0], 10);

  // Night: any hours between 00:00 and 06:00
  if (startHour < 6 || endHour <= 6) return "night";
  // Evening: any hours between 18:00 and 00:00
  if (startHour >= 18 || endHour > 20) return "evening";
  return "normal";
}

/**
 * SCHADS loading windows (minutes from midnight, end-exclusive):
 *   night    [00:00, 06:00)
 *   day      [06:00, 18:00)  — no loading
 *   evening  [18:00, 24:00)
 *
 * Returns the minute count of the worked period that falls inside each
 * window. The shift's *clock* span is split; if workedHours is less than
 * the span (unpaid breaks), the caller should scale the result back
 * proportionally — see computeWindowedLoading().
 *
 * Handles shifts crossing midnight (end < start) by splitting into two
 * intervals: [start, 24:00) and [00:00, end).
 */
function clockSpanMinutesInBand(
  startMin: number,
  endMin: number,
  bandStart: number,
  bandEnd: number,
): number {
  const a = Math.max(startMin, bandStart);
  const b = Math.min(endMin, bandEnd);
  return Math.max(0, b - a);
}

export interface LoadingBreakdown {
  nightMinutes: number;
  eveningMinutes: number;
  normalMinutes: number;
}

export function computeLoadingMinutes(
  startTime: string,
  endTime: string,
): LoadingBreakdown {
  const toMin = (t: string): number => {
    const [h, m] = t.split(":").map(Number);
    return (h ?? 0) * 60 + (m ?? 0);
  };
  const sM = toMin(startTime);
  const eM = toMin(endTime);

  // Build the worked clock-spans. If end <= start treat as overnight.
  const spans: Array<[number, number]> =
    eM > sM ? [[sM, eM]] : [[sM, 24 * 60], [0, eM]];

  let night = 0;
  let evening = 0;
  let normal = 0;
  for (const [a, b] of spans) {
    night   += clockSpanMinutesInBand(a, b, 0,        6 * 60);
    normal  += clockSpanMinutesInBand(a, b, 6 * 60,  18 * 60);
    evening += clockSpanMinutesInBand(a, b, 18 * 60, 24 * 60);
  }
  return { nightMinutes: night, eveningMinutes: evening, normalMinutes: normal };
}

/**
 * Fetch the SCHADS rate for a given classification level
 */
export async function getSchadsRate(
  tenantId: string,
  level: number,
  payPoint: number = 1,
  opts?: { stream?: string | null; employmentType?: string | null }
): Promise<SchadsRate | null> {
  const lookup = async (stream: string | null): Promise<SchadsRate | null> => {
    let q = dbUntyped.from("schads_pay_rates")
      .select("*")
      .eq("tenant_id", tenantId)
      .eq("classification_level", level)
      .eq("pay_point", payPoint)
      .eq("is_active", true)
      .lte("effective_from", orgToday());
    if (stream) q = q.eq("stream", stream);
    if (opts?.employmentType) q = q.eq("employment_type", opts.employmentType);
    // A failed read is not "no rate": callers route a missing rate to review, which would hide an outage.
    return orThrow(await q.order("effective_from", { ascending: false }).limit(1).maybeSingle(), "the SCHADS pay rate");
  };

  // A caller with a confirmed mapping passes the stream and resolves exactly
  // that award row (a miss returns null so payroll falls through loudly, never
  // to a different stream's cell).
  if (opts?.stream) return lookup(opts.stream);

  // No stream (worker unmapped). Post-cutover a fully unqualified lookup is
  // AMBIGUOUS — several streams share a level/pay-point at the same effective
  // date and limit(1) would pick arbitrarily. Prefer the SACS disability
  // stream (the platform's primary segment and the engine's declared award
  // source), then fall back unqualified — which is how a not-yet-cut-over
  // tenant resolves its single active legacy row exactly as before.
  return (await lookup("sacs")) ?? lookup(null);
}

// ─── Award cutover readiness (payroll guard) ──────────────────────────────────
// A tenant is "cut over" only when its *active* SCHADS rates are the real award set. Until then it is
// still resolving the invented `legacy_placeholder` rows and must NOT run real payroll.
export interface RateReadiness {
  cutOver: boolean;              // safe to run award-priced payroll
  awardActive: number;          // active source='award_default' rows
  legacyActive: number;         // active source='legacy' rows (invented placeholder)
  /** Every source='award_default' row, active or dormant. 0 = no award schedule loaded at all. */
  awardLoaded: number;
  reason: string;
}

/** Pure classifier — decide cutover state from the tenant's active-rate source counts. */
export function computeRateReadiness(rows: { source: string | null; is_active: boolean }[]): RateReadiness {
  const active = rows.filter((r) => r.is_active);
  const awardActive = active.filter((r) => r.source === "award_default").length;
  const legacyActive = active.filter((r) => r.source === "legacy").length;
  const awardLoaded = rows.filter((r) => r.source === "award_default").length;
  if (legacyActive > 0) {
    return { cutOver: false, awardActive, legacyActive, awardLoaded,
      reason: "still resolving provisional (non-award) legacy rates — complete the award cutover before running pay" };
  }
  if (awardActive === 0) {
    return { cutOver: false, awardActive, legacyActive, awardLoaded,
      reason: awardLoaded > 0
        ? "SCHADS award rates are loaded but not switched on for this tenant"
        : "no SCHADS award rates are loaded for this tenant" };
  }
  return { cutOver: true, awardActive, legacyActive, awardLoaded, reason: "on award rates" };
}

/** The step a person can take in the app to get onto award rates. Only meaningful when `r.cutOver` is false. */
export function rateReadinessNextStep(r: RateReadiness): string {
  if (r.legacyActive > 0 || r.awardLoaded > 0) {
    return "Open Payroll → Award Cutover, confirm each active worker's classification, then choose \"Cut over to award rates\".";
  }
  return "A manager or admin can load them in Payroll → Award Cutover (\"Load award rates\").";
}

/**
 * What a person sees when the payroll guard refuses a run: what is wrong and what THEY can do about it
 * in the app (never an internal option name). Only meaningful when `r.cutOver` is false.
 */
export function payrollBlockedMessage(r: RateReadiness): string {
  const problem = r.legacyActive > 0
    ? "this organisation still prices pay on provisional (non-award) rates"
    : r.awardLoaded > 0
      ? "this organisation's SCHADS award rates are loaded but not switched on"
      : "no SCHADS award rates are loaded for this organisation";
  const after = r.legacyActive > 0 || r.awardLoaded > 0 ? "" : " Then preview the run again.";
  return `Payroll can't run yet: ${problem}. ${rateReadinessNextStep(r)}${after}`;
}

/** Fetch + classify a tenant's SCHADS rate cutover readiness. A failed read throws — it is never
 *  reported as "no award rates". */
export async function getTenantRateReadiness(tenantId: string): Promise<RateReadiness> {
  const { data, error } = await dbUntyped.from("schads_pay_rates")
    .select("source, is_active").eq("tenant_id", tenantId);
  if (error) throw new Error(`Couldn't check this organisation's award rates: ${error.message}`);
  return computeRateReadiness((data ?? []) as { source: string | null; is_active: boolean }[]);
}

/**
 * Calculate SCHADS pay for a shift
 */
export function calculateSchadsPay(
  rate: SchadsRate,
  workedHours: number,
  dayType: DayType,
  startTime: string = "09:00",
  endTime: string = "17:00",
  standardDayHours: number = 7.6,
  isSleepover: boolean = false,
  isBrokenShift: boolean = false,
  isCasual: boolean = false,
  casualLoading: number = 0.25,
  // SCHADS disability minimum engagement: a shorter attendance still PAYS this
  // many hours (handoff hard rule — "a 1:45 escort shift still pays 2:00; the
  // margin preview must price the paid hours, not the rostered hours").
  // Sourced from the canonical rates engine; pass 0 to disable.
  minEngagementHours: number = RATES.schads.minEngagementHoursDisability
): SchadsPayResult {
  const baseRate = rate.base_hourly_rate;

  // Penalty multiplier based on day type
  let penaltyMultiplier = 1.0;
  switch (dayType) {
    case "saturday": penaltyMultiplier = rate.saturday_multiplier; break;
    case "sunday": penaltyMultiplier = rate.sunday_multiplier; break;
    case "public_holiday": penaltyMultiplier = rate.public_holiday_multiplier; break;
  }

  // Casual loading (SCHADS): casual employees receive a 25% loading. SCHADS
  // applies it ADDITIVELY to the day penalty on ordinary hours
  // (casual weekday = base +25% = 125%; casual Saturday = base +50% +25% =
  // 175%), NOT multiplicatively. Previously absent entirely, so every casual
  // was underpaid 25% on ordinary hours.
  // NOTE: the exact casual OT treatment and per-day casual schedule must be
  // validated against the current Fair Work SCHADS determination before relying
  // on this for pay runs. OT below is left on the base rate (not compounded).
  // CRITICAL: casual-stream award rates already embed the 25% loading (base = FT × 1.25, with
  // de-rated penalty multipliers), so the 25% must NEVER be re-applied on those rows. For FT-PT /
  // legacy rows the additive 25% still applies (preserves pre-cutover behaviour).
  const casualEmbedded = rate.employment_type === "casual";
  const casualComponent = (isCasual && !casualEmbedded) ? casualLoading : 0;

  // Time-of-day loading — windowed.
  //
  // SCHADS loadings apply only to the portion of the shift that falls
  // INSIDE the loading window (00:00-06:00 night, 18:00-24:00 evening).
  // Previously the code took whichever band the shift "starts in" and
  // multiplied it across every normal hour. A 09:00-22:00 shift was
  // billed at full evening loading for the 09:00-18:00 day portion as
  // well, over-paying. A 22:00-06:00 night shift was paying night
  // loading on the 22:00-24:00 evening segment, which is the wrong
  // band.
  //
  // The fix: compute clock-time minutes in each band, scale by the
  // worked-hour ratio (handles unpaid breaks), and load each portion
  // at its own percentage.
  const timeband = getTimeband(startTime, endTime); // for breakdown text only
  const bands = computeLoadingMinutes(startTime, endTime);
  const totalSpanMinutes = bands.nightMinutes + bands.eveningMinutes + bands.normalMinutes;
  const workedRatio =
    totalSpanMinutes > 0 ? (workedHours * 60) / totalSpanMinutes : 0;
  const nightHours   = (bands.nightMinutes   * workedRatio) / 60;
  const eveningHours = (bands.eveningMinutes * workedRatio) / 60;

  // Calculate normal vs overtime hours
  const normalHours = Math.min(workedHours, standardDayHours);
  const overtimeHours = Math.max(0, workedHours - standardDayHours);

  // Base pay with penalty (+ casual loading, additive)
  const effectiveRate = baseRate * (penaltyMultiplier + casualComponent);
  const basePay = normalHours * effectiveRate;

  // Loading: apportion to normal hours only (OT has its own rate ladder).
  // If overtime spans into a loading window, that's currently absorbed
  // by the OT multiplier — SCHADS does not stack loadings on OT.
  // Saturday, Sunday and public holiday rates REPLACE the shift loadings: SCHADS cl. 26.2 (weekend rates are
  // "in substitution for and not cumulative upon" the cl. 29 shift premiums) and cl. 34.2 (public holiday
  // rates instead of any shift or weekend rate). Award text consolidated to 1 Dec 2026 (PR814259).
  // Except a Saturday or Sunday shift that crosses midnight. The engine prices a shift at its START day's rate,
  // so a Saturday-night shift's Sunday hours (or a Sunday-night shift's hours on a public holiday) are already
  // below that day's rate (cl. 26.1); taking its loadings away as well would pay it even less. Such a shift
  // keeps them until the engine prices each day's hours at that day's rate (an owner follow-up). A public
  // holiday shift never needs them: 250% is the highest rate. Crossing = it has time after midnight: the end
  // clock time is not after the start (as computeLoadingMinutes reads an overnight shift) and is not 00:00 (a
  // shift ending at midnight has no hours on the next day).
  const clockMin = (t: string) => { const [h, m] = t.split(":").map(Number); return (h ?? 0) * 60 + (m ?? 0); };
  const crossesMidnight = clockMin(endTime) > 0 && clockMin(endTime) <= clockMin(startTime);
  const loadingsApply = dayType === "weekday" || (crossesMidnight && (dayType === "saturday" || dayType === "sunday"));
  const normalRatio = normalHours > 0 ? normalHours / workedHours : 0;
  const normalNightHours   = loadingsApply ? nightHours   * normalRatio : 0;
  const normalEveningHours = loadingsApply ? eveningHours * normalRatio : 0;
  const loadingAmount =
    normalNightHours * baseRate * rate.night_loading +
    normalEveningHours * baseRate * rate.evening_loading;

  // Overtime calculation
  let overtimeAmount = 0;
  if (overtimeHours > 0) {
    const ot1 = Math.min(overtimeHours, 2);
    const ot2 = Math.max(0, overtimeHours - 2);
    overtimeAmount = (ot1 * baseRate * rate.overtime_first_2h_multiplier) +
                     (ot2 * baseRate * rate.overtime_after_2h_multiplier);
  }

  // Allowances
  let allowanceAmount = 0;
  if (isSleepover) allowanceAmount += rate.sleepover_allowance;
  if (isBrokenShift) allowanceAmount += rate.broken_shift_allowance;

  // Minimum engagement (SCHADS): a worked period shorter than the floor still
  // pays the floor. The top-up hours are unworked, so they price at the
  // engagement's ORDINARY effective rate for the day type (penalty + casual
  // loading) with no time-of-day loading — a documented simplification, like
  // the OT note above ("verify clause detail"). Not applied to sleepovers
  // (allowance-based engagement) or to zero-hour records (nothing was worked).
  let minEngagementTopUpHours = 0;
  let minEngagementTopUpAmount = 0;
  if (!isSleepover && minEngagementHours > 0 && workedHours > 0 && workedHours < minEngagementHours) {
    minEngagementTopUpHours = minEngagementHours - workedHours;
    minEngagementTopUpAmount = minEngagementTopUpHours * effectiveRate;
  }
  const paidHours = workedHours + minEngagementTopUpHours;

  const totalPay = basePay + loadingAmount + overtimeAmount + allowanceAmount + minEngagementTopUpAmount;

  // Build breakdown string
  const parts: string[] = [];
  parts.push(`L${rate.classification_level}.${rate.pay_point}: ${normalHours.toFixed(1)}h × $${effectiveRate.toFixed(2)}`);
  if (dayType !== "weekday") parts.push(`${dayType} penalty ×${penaltyMultiplier}`);
  if (isCasual && !casualEmbedded) parts.push(`casual +${(casualLoading * 100).toFixed(0)}%`);
  else if (casualEmbedded) parts.push(`casual (award rate)`);
  if (loadingAmount > 0) parts.push(`${timeband} loading +$${loadingAmount.toFixed(2)}`);
  if (overtimeHours > 0) parts.push(`OT ${overtimeHours.toFixed(1)}h +$${overtimeAmount.toFixed(2)}`);
  if (allowanceAmount > 0) parts.push(`Allowances +$${allowanceAmount.toFixed(2)}`);
  if (minEngagementTopUpHours > 0) {
    parts.push(`min engagement ${minEngagementHours}h (+${minEngagementTopUpHours.toFixed(2)}h $${minEngagementTopUpAmount.toFixed(2)})`);
  }

  return {
    baseRate,
    effectiveRate,
    penaltyMultiplier,
    penaltyType: dayType,
    normalHours,
    overtimeHours,
    loadingAmount,
    overtimeAmount,
    allowanceAmount,
    basePay,
    totalPay: Math.round(totalPay * 100) / 100,
    schadsLevel: rate.classification_level,
    breakdown: parts.join(" · "),
    paidHours: Math.round(paidHours * 100) / 100,
    minEngagementTopUpHours: Math.round(minEngagementTopUpHours * 100) / 100,
    minEngagementTopUpAmount: Math.round(minEngagementTopUpAmount * 100) / 100,
  };
}

// ─── Broken shifts (day-level, SCHADS) ───────────────────────────────────────
// A broken shift is a DAY property, not a shift-row property: one allowance
// per worker-day, tiered by unpaid breaks between engagements ($21.81 for one
// break, $28.87 for two — FWO pay guide 1 Sep 2026). A gap of up to 60
// minutes is a meal break, not a broken shift.

export function computeBrokenShiftTier(
  engagements: Array<{ startMs: number; endMs: number }>,
  mealBreakMaxMinutes: number = 60,
): 0 | 1 | 2 {
  if (engagements.length < 2) return 0;
  const sorted = [...engagements].sort((a, b) => a.startMs - b.startMs);
  let breaks = 0;
  let curEnd = sorted[0].endMs;
  for (let i = 1; i < sorted.length; i++) {
    const gapMin = (sorted[i].startMs - curEnd) / 60000;
    if (gapMin > mealBreakMaxMinutes) breaks++;
    curEnd = Math.max(curEnd, sorted[i].endMs);
  }
  return breaks >= 2 ? 2 : breaks === 1 ? 1 : 0;
}

/** Allowance for a day's tier — rate-row cells first, canonical constants as fallback. */
export function brokenShiftAllowanceFor(rate: SchadsRate, tier: 0 | 1 | 2): number {
  if (tier === 0) return 0;
  if (tier === 1) return rate.broken_shift_allowance ?? RATES.schads.brokenShift.one;
  return rate.broken_shift_allowance_2br ?? RATES.schads.brokenShift.two;
}

// ─── Sleepover active periods (device-logged, never reconstructed) ───────────
// Handoff hard rule 8: sleepover pay = the allowance + the ACTIVE time the
// worker logged live (start/stop), priced per loading band. An undisturbed
// night pays the allowance alone — never roster-span hours at night rates.

export interface SleepoverActiveBands {
  nightHours: number;
  eveningHours: number;
  normalHours: number;
  totalHours: number;
}

export const EMPTY_SLEEPOVER_BANDS: SleepoverActiveBands = Object.freeze({
  nightHours: 0, eveningHours: 0, normalHours: 0, totalHours: 0,
});

/**
 * Split closed active periods into SCHADS loading bands using their real
 * timestamps. Local clock time is used for band boundaries (the logging
 * device and the tenant share a timezone in practice — revisit if a tenant
 * ever spans zones). Open periods are excluded — only a closed start/stop
 * pair is payable evidence.
 */
export function computeSleepoverActiveBands(
  periods: Array<{ start_ts: string; end_ts: string | null }>,
): SleepoverActiveBands {
  let night = 0, evening = 0, normal = 0;
  const hhmm = (d: Date) => `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  for (const p of periods) {
    if (!p.end_ts) continue;
    const s = new Date(p.start_ts);
    const e = new Date(p.end_ts);
    if (!(e.getTime() > s.getTime())) continue;
    const sT = hhmm(s), eT = hhmm(e);
    // Same clock minute = a sub-minute blip; computeLoadingMinutes would read
    // it as a 24h overnight span, so skip it instead.
    if (sT === eT) continue;
    const b = computeLoadingMinutes(sT, eT);
    night += b.nightMinutes; evening += b.eveningMinutes; normal += b.normalMinutes;
  }
  const r = (m: number) => Math.round((m / 60) * 100) / 100;
  return {
    nightHours: r(night), eveningHours: r(evening), normalHours: r(normal),
    totalHours: r(night + evening + normal),
  };
}

/**
 * Active bands per calendar DATE. A sleepover spans midnight, and the piece
 * after midnight belongs to the NEXT day's rate type (a Sunday-anchored
 * sleepover's 02:00 Monday activity is weekday-night, not Sunday) — so each
 * logged period is split at local midnight and banded per date. Callers apply
 * each date's OWN day type. Open periods are excluded, same as the aggregate.
 */
export function computeSleepoverActiveBandsByDate(
  periods: Array<{ start_ts: string; end_ts: string | null }>,
): Map<string, SleepoverActiveBands> {
  const acc = new Map<string, { night: number; evening: number; normal: number }>();
  const hhmm = (d: Date) => `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  const dateOf = (d: Date) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  for (const p of periods) {
    if (!p.end_ts) continue;
    let s = new Date(p.start_ts);
    const e = new Date(p.end_ts);
    if (!(e.getTime() > s.getTime())) continue;
    while (s.getTime() < e.getTime()) {
      const midnight = new Date(s.getFullYear(), s.getMonth(), s.getDate() + 1);
      const pieceEnd = midnight.getTime() < e.getTime() ? midnight : e;
      const sT = hhmm(s);
      const eT = pieceEnd.getTime() === midnight.getTime() ? "24:00" : hhmm(pieceEnd);
      if (sT !== eT) {
        const b = computeLoadingMinutes(sT, eT === "24:00" ? "00:00" : eT);
        const cur = acc.get(dateOf(s)) ?? { night: 0, evening: 0, normal: 0 };
        cur.night += b.nightMinutes; cur.evening += b.eveningMinutes; cur.normal += b.normalMinutes;
        acc.set(dateOf(s), cur);
      }
      s = new Date(pieceEnd.getTime());
    }
  }
  const r = (m: number) => Math.round((m / 60) * 100) / 100;
  const out = new Map<string, SleepoverActiveBands>();
  for (const [date, b] of acc) {
    out.set(date, {
      nightHours: r(b.night), eveningHours: r(b.evening), normalHours: r(b.normal),
      totalHours: r(b.night + b.evening + b.normal),
    });
  }
  return out;
}

/**
 * Sleepover shift pay: allowance + logged active hours at the day-type
 * ordinary rate, plus night/evening loadings on the bands the activity
 * actually fell in. No overtime ladder and no minimum-engagement floor —
 * the allowance is the engagement.
 */
export function calculateSleepoverPay(
  rate: SchadsRate,
  bands: SleepoverActiveBands,
  dayType: DayType,
  isCasual: boolean = false,
  casualLoading: number = 0.25,
): SchadsPayResult {
  const baseRate = rate.base_hourly_rate;
  let penaltyMultiplier = 1.0;
  switch (dayType) {
    case "saturday": penaltyMultiplier = rate.saturday_multiplier; break;
    case "sunday": penaltyMultiplier = rate.sunday_multiplier; break;
    case "public_holiday": penaltyMultiplier = rate.public_holiday_multiplier; break;
  }
  const casualEmbedded = rate.employment_type === "casual";
  const casualComponent = (isCasual && !casualEmbedded) ? casualLoading : 0;
  const effectiveRate = baseRate * (penaltyMultiplier + casualComponent);

  const basePay = bands.totalHours * effectiveRate;
  // Weekend and public holiday rates replace the shift loadings (cl. 26.2, cl. 34.2).
  const loadingAmount = dayType !== "weekday" ? 0 :
    bands.nightHours * baseRate * rate.night_loading +
    bands.eveningHours * baseRate * rate.evening_loading;
  const allowanceAmount = rate.sleepover_allowance;
  const totalPay = basePay + loadingAmount + allowanceAmount;

  const parts: string[] = [`sleepover allowance $${allowanceAmount.toFixed(2)}`];
  if (bands.totalHours > 0) {
    parts.push(`active ${bands.totalHours.toFixed(2)}h × $${effectiveRate.toFixed(2)}`);
    if (loadingAmount > 0) parts.push(`band loading +$${loadingAmount.toFixed(2)}`);
  } else {
    parts.push("no active periods logged");
  }

  return {
    baseRate,
    effectiveRate,
    penaltyMultiplier,
    penaltyType: dayType,
    normalHours: bands.totalHours,
    overtimeHours: 0,
    loadingAmount: Math.round(loadingAmount * 100) / 100,
    overtimeAmount: 0,
    allowanceAmount,
    basePay: Math.round(basePay * 100) / 100,
    totalPay: Math.round(totalPay * 100) / 100,
    schadsLevel: rate.classification_level,
    breakdown: parts.join(" · "),
    paidHours: bands.totalHours,
    minEngagementTopUpHours: 0,
    minEngagementTopUpAmount: 0,
  };
}

/**
 * Sleepover pay with each calendar date's OWN day type — the pay-side twin of
 * the claims fix. A Sunday-anchored sleepover's 02:00 Monday activity pays
 * weekday rates, and the night into a public holiday pays the PH penalty from
 * midnight. One allowance per sleepover regardless of how many dates the
 * activity touches (the allowance is the engagement, not the calendar).
 */
export function calculateSleepoverPayByDate(
  rate: SchadsRate,
  bandsByDate: Map<string, SleepoverActiveBands>,
  dayTypeFor: (date: string) => DayType,
  isCasual: boolean = false,
  casualLoading: number = 0.25,
): SchadsPayResult {
  const baseRate = rate.base_hourly_rate;
  const casualEmbedded = rate.employment_type === "casual";
  const casualComponent = (isCasual && !casualEmbedded) ? casualLoading : 0;

  let basePay = 0;
  let loadingAmount = 0;
  let totalHours = 0;
  let anchorType: DayType = "weekday";
  let anchorMultiplier = 1.0;
  let first = true;
  const parts: string[] = [`sleepover allowance $${rate.sleepover_allowance.toFixed(2)}`];

  for (const [date, bands] of [...bandsByDate.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (bands.totalHours <= 0) continue;
    const dayType = dayTypeFor(date);
    let multiplier = 1.0;
    switch (dayType) {
      case "saturday": multiplier = rate.saturday_multiplier; break;
      case "sunday": multiplier = rate.sunday_multiplier; break;
      case "public_holiday": multiplier = rate.public_holiday_multiplier; break;
    }
    if (first) { anchorType = dayType; anchorMultiplier = multiplier; first = false; }
    const effective = baseRate * (multiplier + casualComponent);
    basePay += bands.totalHours * effective;
    // Weekend and public holiday dates take their own rate instead of the shift loadings (cl. 26.2, 34.2).
    if (dayType === "weekday") {
      loadingAmount +=
        bands.nightHours * baseRate * rate.night_loading +
        bands.eveningHours * baseRate * rate.evening_loading;
    }
    totalHours += bands.totalHours;
    parts.push(`${date} (${dayType}): ${bands.totalHours.toFixed(2)}h × $${effective.toFixed(2)}`);
  }
  if (totalHours === 0) parts.push("no active periods logged");

  totalHours = Math.round(totalHours * 100) / 100;
  const allowanceAmount = rate.sleepover_allowance;
  const totalPay = basePay + loadingAmount + allowanceAmount;
  const blendedRate = totalHours > 0
    ? Math.round((basePay / totalHours) * 100) / 100
    : baseRate * (anchorMultiplier + casualComponent);

  return {
    baseRate,
    effectiveRate: blendedRate,
    penaltyMultiplier: anchorMultiplier,
    penaltyType: anchorType,
    normalHours: totalHours,
    overtimeHours: 0,
    loadingAmount: Math.round(loadingAmount * 100) / 100,
    overtimeAmount: 0,
    allowanceAmount,
    basePay: Math.round(basePay * 100) / 100,
    totalPay: Math.round(totalPay * 100) / 100,
    schadsLevel: rate.classification_level,
    breakdown: parts.join(" · "),
    paidHours: totalHours,
    minEngagementTopUpHours: 0,
    minEngagementTopUpAmount: 0,
  };
}

/** Closed active periods for a shift, as loading bands. */
export async function fetchSleepoverBands(shiftId: string): Promise<SleepoverActiveBands> {
  const data = orThrow(await dbUntyped
    .from("sleepover_periods")
    .select("start_ts, end_ts")
    .eq("shift_id", shiftId)
    .not("end_ts", "is", null), "the sleepover active periods");
  return computeSleepoverActiveBands((data ?? []) as Array<{ start_ts: string; end_ts: string | null }>);
}

// ─── Employee award resolution (shared with payroll) ─────────────────────────
// The payroll run resolves a worker's award coordinates from their CONFIRMED
// schads_worker_mapping, falling back to the employee record. Any other surface
// that prices a shift (completion costing, profitability) must resolve the SAME
// way, or the numbers diverge — which is exactly how shift_pay ended up costing
// every shift at a hardcoded Level 2 while payroll priced the real level, and
// verify_payroll_schads then compared the two as if they were comparable.

export interface EmployeeAwardProfile {
  schadsLevel: number;
  payPoint: number;
  stream: string | null;
  employmentType: string;
  isCasual: boolean;
  /** Where the coordinates came from. "none" means both lookups came up empty. */
  source: "mapping" | "employee_record" | "none";
}

export async function resolveEmployeeAwardProfile(
  tenantId: string,
  employeeId: string,
): Promise<EmployeeAwardProfile> {
  // Each read throws on failure: falling through to the employee record (or to "none" → Level 2) on an
  // outage would price the worker at the wrong classification without anyone seeing why.
  const map = orThrow(await dbUntyped
    .from("schads_worker_mapping")
    .select("stream, classification_level, pay_point, employment_type")
    .eq("tenant_id", tenantId)
    .eq("employee_id", employeeId)
    .eq("status", "confirmed")
    .maybeSingle(), "the worker's confirmed award classification");
  if (map) {
    const m = map as { stream: string | null; classification_level: number | null; pay_point: number | null; employment_type: string | null };
    const employmentType = m.employment_type ?? "full_time_part_time";
    return {
      schadsLevel: m.classification_level ?? 0,
      payPoint: m.pay_point ?? 1,
      stream: m.stream ?? null,
      employmentType,
      isCasual: employmentType === "casual",
      source: "mapping",
    };
  }

  const emp = orThrow(await dbUntyped
    .from("employees")
    .select("schads_level, schads_pay_point, schads_employment_type")
    .eq("tenant_id", tenantId)
    .eq("id", employeeId)
    .maybeSingle(), "the worker's award details");
  if (emp) {
    const e = emp as { schads_level: number | null; schads_pay_point: number | null; schads_employment_type: string | null };
    const employmentType =
      String(e.schads_employment_type || "").toLowerCase() === "casual" ? "casual" : "full_time_part_time";
    return {
      schadsLevel: e.schads_level ?? 0,
      payPoint: e.schads_pay_point ?? 1,
      stream: null,
      employmentType,
      isCasual: employmentType === "casual",
      source: "employee_record",
    };
  }
  return { schadsLevel: 0, payPoint: 1, stream: null, employmentType: "full_time_part_time", isCasual: false, source: "none" };
}

/**
 * Full SCHADS pay calculation for a shift, resolving the worker's award
 * coordinates and the tenant's public holidays the same way the payroll run
 * does. This is the ONLY correct entry point for pricing a single shift's
 * labour cost outside a pay run.
 */
export async function calculateShiftSchadsPayForEmployee(args: {
  tenantId: string;
  employeeId: string | null;
  workedHours: number;
  shiftDate: string;
  startTime: string;
  endTime: string;
  isSleepover?: boolean;
  isBrokenShift?: boolean;
  /** Used only when the worker resolves to no level anywhere (legacy assumption: L2/pp1). */
  fallbackLevel?: number | null;
  /** When set for a sleepover shift, pay prices the DEVICE-LOGGED active
   *  periods (fetched from sleepover_periods) instead of roster-span hours. */
  shiftId?: string | null;
}): Promise<(SchadsPayResult & { dayType: DayType; profile: EmployeeAwardProfile }) | null> {
  const { tenantId, employeeId, workedHours, shiftDate, startTime, endTime } = args;

  const profile = employeeId
    ? await resolveEmployeeAwardProfile(tenantId, employeeId)
    : ({ schadsLevel: 0, payPoint: 1, stream: null, employmentType: "full_time_part_time", isCasual: false, source: "none" } as EmployeeAwardProfile);
  const level = profile.schadsLevel > 0 ? profile.schadsLevel : (args.fallbackLevel || 2);
  const payPoint = profile.schadsLevel > 0 ? profile.payPoint : 1;

  // Public holidays via the tenant's jurisdiction — same derivation as payroll.
  // Imported lazily to keep this module load-order safe for tests.
  const { fetchHolidayDates, jurisdictionFromTimezone } = await import("@/lib/holidays");
  const tenantRow = orThrow(await dbUntyped.from("tenants").select("timezone").eq("id", tenantId).maybeSingle(),
    "the organisation's timezone");
  // One day past the shift date: a sleepover's post-midnight activity is
  // priced on the NEXT date's day type, so its holiday status matters here.
  const dayAfter = (() => { const d = new Date(shiftDate + "T00:00:00"); d.setDate(d.getDate() + 1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; })();
  const holidays = await fetchHolidayDates(
    jurisdictionFromTimezone((tenantRow as { timezone?: string } | null)?.timezone),
    shiftDate,
    dayAfter,
  );

  // Qualified lookup first (stream + employment_type). If it misses — e.g. a
  // pre-cutover tenant whose legacy rows are all full_time_part_time and the
  // worker is casual — retry unqualified, which resolves the single active
  // legacy row exactly as before. calculateSchadsPay then applies the casual
  // loading additively, and suppresses it when the row itself is a casual cell.
  let rate = await getSchadsRate(tenantId, level, payPoint, {
    stream: profile.stream,
    employmentType: profile.source === "none" ? null : profile.employmentType,
  });
  if (!rate) rate = await getSchadsRate(tenantId, level, payPoint);
  if (!rate) return null;

  const dayType = getDayType(shiftDate, holidays);

  // A sleepover pays the allowance + the LOGGED active periods, never the
  // roster span at night rates (handoff hard rule 8). An undisturbed night
  // is the allowance alone. PER-DATE banding, identical to the payroll run —
  // this entry point's contract is "resolve like payroll or the numbers
  // diverge", and payroll prices each date's piece at that date's day type.
  if (args.isSleepover && args.shiftId) {
    const periods = orThrow(await dbUntyped
      .from("sleepover_periods")
      .select("start_ts, end_ts")
      .eq("shift_id", args.shiftId)
      .not("end_ts", "is", null), "the sleepover active periods");
    const bandsByDate = computeSleepoverActiveBandsByDate(
      (periods ?? []) as Array<{ start_ts: string; end_ts: string | null }>,
    );
    const result = calculateSleepoverPayByDate(rate, bandsByDate, (d) => getDayType(d, holidays), profile.isCasual);
    return { ...result, dayType, profile };
  }

  const result = calculateSchadsPay(
    rate, workedHours, dayType, startTime, endTime, 7.6,
    !!args.isSleepover, !!args.isBrokenShift, profile.isCasual,
  );
  return { ...result, dayType, profile };
}

/**
 * Default SCHADS rates (FY2025-26) for seeding
 */
export const DEFAULT_SCHADS_RATES = [
  { level: 1, point: 1, desc: "Level 1 - Entry Level (Home Care Employee)", rate: 29.28 },
  { level: 2, point: 1, desc: "Level 2.1 - Home Care Worker", rate: 30.58 },
  { level: 2, point: 2, desc: "Level 2.2 - Home Care Worker", rate: 31.08 },
  { level: 2, point: 3, desc: "Level 2.3 - Home Care Worker", rate: 31.37 },
  { level: 3, point: 1, desc: "Level 3.1 - Senior Home Care Worker / Community Services", rate: 32.41 },
  { level: 3, point: 2, desc: "Level 3.2 - Senior Home Care Worker / Community Services", rate: 32.90 },
  { level: 4, point: 1, desc: "Level 4.1 - Coordinator / Team Leader", rate: 34.63 },
  { level: 4, point: 2, desc: "Level 4.2 - Coordinator / Team Leader", rate: 35.48 },
  { level: 5, point: 1, desc: "Level 5.1 - Specialist / Senior Coordinator", rate: 37.58 },
  { level: 5, point: 2, desc: "Level 5.2 - Specialist / Senior Coordinator", rate: 38.21 },
  { level: 6, point: 1, desc: "Level 6.1 - Manager / Program Lead", rate: 41.31 },
  { level: 7, point: 1, desc: "Level 7.1 - Senior Manager / Director", rate: 43.50 },
  { level: 8, point: 1, desc: "Level 8.1 - Executive / Organisational Lead", rate: 47.23 },
];

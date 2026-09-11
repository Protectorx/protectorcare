// Funding-period awareness for claim writers.
//
// The DB gate (tg_enforce_claim_gates v3) REFUSES a claim whose delivery range
// spans a funding-period boundary — money must land in the tranche that
// released it. This module is the writer's side of that contract: split a
// delivery range at the boundaries first, apportioning quantity/hours/total by
// days with a largest-remainder distribution so the parts reassemble the
// original to the cent.
import { dbUntyped } from "@/integrations/supabase/db";

export interface PeriodLike {
  id: string;
  period_start: string; // YYYY-MM-DD
  period_end: string;
  /** Owning plan's start date — used to prefer the CURRENT plan's tranche
   *  when an outgoing and incoming plan overlap on the same day. */
  plan_start_date?: string | null;
}

export interface RangeSegment {
  from: string;
  to: string;
  periodId: string | null; // null = no period covers these days
  days: number;
}

const dayCount = (from: string, to: string): number =>
  Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;

const plusDays = (date: string, n: number): string => {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
};

/** Cut [from, to] at every period boundary. Days outside all periods form
 *  their own segments (periodId null) — the gate warns on those, it doesn't
 *  refuse, so they still claim as their own row. */
export function splitRangeByPeriods(
  from: string,
  to: string,
  periods: PeriodLike[],
): RangeSegment[] {
  if (to < from) [from, to] = [to, from];
  const sorted = [...periods].sort((a, b) => a.period_start.localeCompare(b.period_start));
  const segments: RangeSegment[] = [];
  let cursor = from;
  while (cursor <= to) {
    // During a plan transition, tranches of the OLD and NEW plan can both
    // cover the same day — the claim must land in the CURRENT plan's tranche,
    // so among covering periods prefer the one whose plan started latest.
    const candidates = sorted.filter((p) => p.period_start <= cursor && p.period_end >= cursor);
    const covering = candidates.length <= 1 ? candidates[0] :
      [...candidates].sort((a, b) =>
        (b.plan_start_date ?? "").localeCompare(a.plan_start_date ?? "")
        || a.period_start.localeCompare(b.period_start))[0];
    if (covering) {
      const end = covering.period_end < to ? covering.period_end : to;
      segments.push({ from: cursor, to: end, periodId: covering.id, days: dayCount(cursor, end) });
      cursor = plusDays(end, 1);
    } else {
      const next = sorted.find((p) => p.period_start > cursor);
      const end = next && next.period_start <= to ? plusDays(next.period_start, -1) : to;
      segments.push({ from: cursor, to: end, periodId: null, days: dayCount(cursor, end) });
      cursor = plusDays(end, 1);
    }
  }
  return segments;
}

export interface ClaimPart {
  from: string;
  to: string;
  periodId: string | null;
  quantity: number;
  hours: number | null;
  total: number;
}

/** Apportion a claim's quantity/hours/total across segments by days covered.
 *  Totals use largest-remainder on cents; quantity/hours largest-remainder on
 *  2dp — every column reassembles the original exactly. */
export function apportionClaim(
  segments: RangeSegment[],
  amounts: { quantity: number; hours: number | null; total: number },
): ClaimPart[] {
  const totalDays = segments.reduce((a, s) => a + s.days, 0);
  if (totalDays === 0 || segments.length === 0) return [];
  const split = (value: number, dp: number): number[] => {
    const scale = 10 ** dp;
    const units = Math.round(value * scale);
    const parts = segments.map((s) => Math.floor((units * s.days) / totalDays));
    let left = units - parts.reduce((a, b) => a + b, 0);
    const rema = segments.map((s, i) => ({ i, rem: (units * s.days) % totalDays }));
    rema.sort((a, b) => b.rem - a.rem);
    for (const r of rema) { if (left <= 0) break; parts[r.i] += 1; left -= 1; }
    return parts.map((p) => p / scale);
  };
  const q = split(amounts.quantity, 2);
  const h = amounts.hours == null ? null : split(amounts.hours, 2);
  const t = split(amounts.total, 2);
  return segments.map((s, i) => ({
    from: s.from, to: s.to, periodId: s.periodId,
    quantity: q[i], hours: h ? h[i] : null, total: t[i],
  }));
}

/** The client's funding periods, scoped to plans whose window intersects the
 *  claim range — an OLD plan's overlapping tranches must not choose the split
 *  boundaries for the current plan (the DB overlap exclusion is per-plan). */
export async function fetchClientFundingPeriods(
  clientId: string,
  from?: string,
  to?: string,
): Promise<PeriodLike[]> {
  let q = dbUntyped
    .from("funding_periods")
    .select("id, period_start, period_end, care_plans!inner(client_id, plan_start_date, plan_end_date)")
    .eq("care_plans.client_id", clientId);
  if (from) q = q.or(`plan_end_date.gte.${from},plan_end_date.is.null`, { foreignTable: "care_plans" });
  if (to) q = q.or(`plan_start_date.lte.${to},plan_start_date.is.null`, { foreignTable: "care_plans" });
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (data ?? []).map((p: any) => ({
    id: p.id, period_start: p.period_start, period_end: p.period_end,
    plan_start_date: p.care_plans?.plan_start_date ?? null,
  }));
}

/** One call for claim writers: fetch periods, split, apportion. A single-
 *  period (or no-period) range comes back as one part unchanged. */
export async function autoSplitClaimRange(
  clientId: string,
  from: string,
  to: string,
  amounts: { quantity: number; hours: number | null; total: number },
): Promise<ClaimPart[]> {
  const periods = await fetchClientFundingPeriods(clientId, from, to);
  const segments = splitRangeByPeriods(from, to, periods);
  if (segments.length <= 1) {
    return [{ from, to, periodId: segments[0]?.periodId ?? null, ...amounts }];
  }
  return apportionClaim(segments, amounts);
}

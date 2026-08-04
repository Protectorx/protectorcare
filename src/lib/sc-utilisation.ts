/**
 * Support-coordination budget utilisation engine.
 *
 * A support coordinator's core ongoing job is watching plan money: a participant whose funding is
 * burning too fast will run out of supports before their plan ends, and one whose funding is barely
 * touched risks having the plan CUT at review — both are failures the SC is accountable for, and
 * both are invisible without a utilisation view.
 *
 * Modelled on the RAG banding used by aged-care coordination portals (under-planned / needs
 * attention / on track / over-planned), adapted for NDIS plans:
 *   - Aged care buckets are QUARTERLY, so a raw "% of budget used" is directly meaningful.
 *   - NDIS plans run 12+ months, so a raw percentage is meaningless in isolation — 40% used is
 *     healthy at month 5 and alarming at month 11. So we report BOTH: the raw utilisation band
 *     (comparable to the aged-care view) and a PACE reading that compares spend against how much
 *     of the plan has actually elapsed. Pace is what an SC should act on.
 *
 * Everything here is pure. No dates are invented: `asOf` is always supplied by the caller, and
 * anything that cannot be computed honestly returns `null` / band "unknown" rather than a guess.
 */

/** A funding bucket as stored in public.funding_buckets (only the fields this engine needs). */
export interface FundingBucketInput {
  id?: string;
  category_name: string | null;
  category_code?: string | null;
  support_category?: string | null;
  allocated_amount: number | string | null;
  spent_amount: number | string | null;
  committed_amount: number | string | null;
}

export type UtilisationBand = "under" | "attention" | "on_track" | "over" | "unknown";

/** Pace verdict: is the burn rate sustainable to the plan end date? */
export type PaceVerdict = "underspending" | "on_pace" | "overspending" | "exhausted" | "unknown";

export interface BandThresholds {
  /** below this ratio → "under" (default 0.50) */
  under: number;
  /** below this ratio → "attention" (default 0.70) */
  attention: number;
  /** at or below this ratio → "on_track"; above → "over" (default 0.95) */
  onTrack: number;
}

/** Matches the aged-care coordination bands: <50% / 50-70% / 70-95% / >95%. */
export const DEFAULT_BANDS: BandThresholds = { under: 0.5, attention: 0.7, onTrack: 0.95 };

export const BAND_LABELS: Record<UtilisationBand, string> = {
  under: "Under-utilised",
  attention: "Needs attention",
  on_track: "On track",
  over: "Over-utilised",
  unknown: "Not assessable",
};

/** How far off-pace before we call it, as a fraction of the plan (±10 percentage points). */
export const PACE_TOLERANCE = 0.1;

/**
 * How many days BEFORE plan end a projected exhaustion has to land before we call it early.
 *
 * Without this, a participant spending exactly on pace projects to exhaust on (or a day either side
 * of) their plan end date, and a naive `projected < planEnd` comparison raises "projected to run
 * out" on almost every healthy plan. That is alarm fatigue, and it would train coordinators to
 * ignore the one flag that matters. Landing within a fortnight of plan end IS on pace.
 */
export const EXHAUST_TOLERANCE_DAYS = 14;

const num = (v: number | string | null | undefined): number => {
  if (v === null || v === undefined) return 0;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : 0;
};

const round2 = (n: number): number => Math.round(n * 100) / 100;

/** Whole days between two ISO dates (b - a). Negative when b precedes a. */
export function daysBetween(a: string, b: string): number | null {
  const t1 = Date.parse(a);
  const t2 = Date.parse(b);
  if (!Number.isFinite(t1) || !Number.isFinite(t2)) return null;
  return Math.round((t2 - t1) / 86_400_000);
}

/** Add whole days to an ISO date, returning YYYY-MM-DD. */
export function addDays(iso: string, days: number): string | null {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return null;
  return new Date(t + days * 86_400_000).toISOString().slice(0, 10);
}

/**
 * Band a utilisation ratio. Fail-closed: a null ratio (nothing allocated, so nothing to be
 * under or over) is "unknown" — never silently 0%, which would read as a red under-spend.
 */
export function bandFor(ratio: number | null, bands: BandThresholds = DEFAULT_BANDS): UtilisationBand {
  if (ratio === null || !Number.isFinite(ratio)) return "unknown";
  if (ratio > bands.onTrack) return "over";
  if (ratio >= bands.attention) return "on_track";
  if (ratio >= bands.under) return "attention";
  return "under";
}

export interface BucketUtilisation {
  id?: string;
  category: string;
  supportCategory: string | null;
  allocated: number;
  spent: number;
  committed: number;
  /** spent + committed — money that is gone or promised. */
  used: number;
  remaining: number;
  /** used / allocated, or null when nothing is allocated. */
  ratio: number | null;
  band: UtilisationBand;
}

/** Per-bucket utilisation. Committed counts as used — an SC cannot re-spend money already booked. */
export function summariseBucket(
  b: FundingBucketInput,
  bands: BandThresholds = DEFAULT_BANDS,
): BucketUtilisation {
  const allocated = num(b.allocated_amount);
  const spent = num(b.spent_amount);
  const committed = num(b.committed_amount);
  const used = round2(spent + committed);
  const ratio = allocated > 0 ? used / allocated : null;
  return {
    id: b.id,
    category: b.category_name || b.category_code || "Uncategorised",
    supportCategory: b.support_category ?? null,
    allocated: round2(allocated),
    spent: round2(spent),
    committed: round2(committed),
    used,
    remaining: round2(allocated - used),
    ratio,
    band: bandFor(ratio, bands),
  };
}

export interface ParticipantUtilisationOptions {
  planStartDate?: string | null;
  planEndDate?: string | null;
  /** Required for any pace/projection maths — callers pass today; nothing is inferred. */
  asOf: string;
  bands?: BandThresholds;
  paceTolerance?: number;
}

export interface ParticipantUtilisation {
  allocated: number;
  spent: number;
  committed: number;
  used: number;
  remaining: number;
  /** Overall used/allocated across all buckets, or null when nothing is allocated. */
  ratio: number | null;
  band: UtilisationBand;
  /** Fraction of the plan window elapsed at `asOf` (0..1), or null without both plan dates. */
  elapsedRatio: number | null;
  daysRemaining: number | null;
  /** ratio - elapsedRatio: positive = spending faster than the plan is elapsing. */
  paceDelta: number | null;
  pace: PaceVerdict;
  /** Date the funding is projected to run out at the current burn rate, or null. */
  projectedExhaustDate: string | null;
  /** True when funding is projected to run out before the plan ends. */
  exhaustsBeforePlanEnd: boolean;
  /** Money projected to be left unspent at plan end at the current burn rate, or null. */
  projectedUnderspend: number | null;
  buckets: BucketUtilisation[];
  /** Human-readable, ordered most urgent first. Empty when nothing needs attention. */
  flags: string[];
}

/**
 * Roll buckets up to a participant-level view with pace and projection.
 *
 * Deliberate choices:
 *   - `used` includes committed. Money booked against a plan is not available to spend again.
 *   - Pace needs BOTH plan dates and a positive elapsed window; otherwise pace is "unknown" and no
 *     projection is produced. We never extrapolate from a zero-length window.
 *   - Projection uses the average burn rate to date, which is the honest reading of observed data.
 *     It is a straight-line estimate, not a forecast, and the UI must say so.
 */
export function summariseParticipantUtilisation(
  buckets: FundingBucketInput[],
  opts: ParticipantUtilisationOptions,
): ParticipantUtilisation {
  const bands = opts.bands ?? DEFAULT_BANDS;
  const tolerance = opts.paceTolerance ?? PACE_TOLERANCE;
  const summarised = buckets.map((b) => summariseBucket(b, bands));

  const allocated = round2(summarised.reduce((s, b) => s + b.allocated, 0));
  const spent = round2(summarised.reduce((s, b) => s + b.spent, 0));
  const committed = round2(summarised.reduce((s, b) => s + b.committed, 0));
  const used = round2(spent + committed);
  const ratio = allocated > 0 ? used / allocated : null;

  // Plan window.
  let elapsedRatio: number | null = null;
  let daysRemaining: number | null = null;
  const { planStartDate, planEndDate, asOf } = opts;
  if (planStartDate && planEndDate) {
    const total = daysBetween(planStartDate, planEndDate);
    const elapsed = daysBetween(planStartDate, asOf);
    const left = daysBetween(asOf, planEndDate);
    if (total !== null && elapsed !== null && total > 0) {
      elapsedRatio = Math.min(1, Math.max(0, elapsed / total));
    }
    if (left !== null) daysRemaining = left;
  }

  // Pace + projection.
  let pace: PaceVerdict = "unknown";
  let paceDelta: number | null = null;
  let projectedExhaustDate: string | null = null;
  let projectedUnderspend: number | null = null;

  if (ratio !== null && used >= allocated && allocated > 0) {
    pace = "exhausted";
  } else if (ratio !== null && elapsedRatio !== null) {
    paceDelta = ratio - elapsedRatio;
    if (paceDelta > tolerance) pace = "overspending";
    else if (paceDelta < -tolerance) pace = "underspending";
    else pace = "on_pace";

    const elapsedDays = planStartDate ? daysBetween(planStartDate, asOf) : null;
    if (elapsedDays !== null && elapsedDays > 0 && used > 0) {
      const perDay = used / elapsedDays;
      if (perDay > 0) {
        const daysToExhaust = Math.ceil((allocated - used) / perDay);
        projectedExhaustDate = addDays(asOf, Math.max(0, daysToExhaust));
        if (daysRemaining !== null) {
          const projectedTotal = used + perDay * Math.max(0, daysRemaining);
          projectedUnderspend = round2(Math.max(0, allocated - projectedTotal));
        }
      }
    }
  }

  // "Materially" before plan end — see EXHAUST_TOLERANCE_DAYS.
  let exhaustsBeforePlanEnd = false;
  if (projectedExhaustDate && planEndDate) {
    const lead = daysBetween(projectedExhaustDate, planEndDate);
    exhaustsBeforePlanEnd = lead !== null && lead > EXHAUST_TOLERANCE_DAYS;
  }

  // Keep the two readings consistent. The pace tolerance is a fraction of the plan (±10%) while the
  // exhaust tolerance is in days, so on a long plan the projection can flag "runs out early" while
  // the ratio still looks on-pace — which rendered as the contradiction "On pace / runs out 29 Dec".
  // If the money is projected to run out materially early then the burn rate IS too high, so let the
  // projection win. One threshold (EXHAUST_TOLERANCE_DAYS) now governs the whole "spending too fast"
  // story, and pace can never disagree with the flag beside it.
  if (exhaustsBeforePlanEnd && pace === "on_pace") pace = "overspending";

  // Flags, most urgent first.
  const flags: string[] = [];
  if (pace === "exhausted") flags.push("Funding fully committed — no budget left to allocate");
  if (exhaustsBeforePlanEnd && planEndDate) {
    flags.push(`Projected to run out around ${projectedExhaustDate} — before the plan ends ${planEndDate}`);
  }
  if (pace === "overspending" && !exhaustsBeforePlanEnd) flags.push("Spending faster than the plan is elapsing");
  if (pace === "underspending") {
    flags.push("Underspending — unused funding can reduce the next plan; review supports");
  }
  if (daysRemaining !== null && daysRemaining <= 60 && daysRemaining >= 0) {
    flags.push(`Plan ends in ${daysRemaining} day${daysRemaining === 1 ? "" : "s"} — start the reassessment`);
  }
  if (daysRemaining !== null && daysRemaining < 0) flags.push("Plan end date has passed");
  if (allocated <= 0) flags.push("No funding buckets loaded — utilisation cannot be assessed");

  return {
    allocated,
    spent,
    committed,
    used,
    remaining: round2(allocated - used),
    ratio,
    band: bandFor(ratio, bands),
    elapsedRatio,
    daysRemaining,
    paceDelta,
    pace,
    projectedExhaustDate,
    exhaustsBeforePlanEnd,
    projectedUnderspend,
    buckets: summarised,
    flags,
  };
}

export interface CohortRow {
  participantId: string;
  participantName: string;
  utilisation: ParticipantUtilisation;
}

export interface CohortSummary {
  total: number;
  /** Count per band — drives the RAG tiles. */
  byBand: Record<UtilisationBand, number>;
  /** Participants with at least one flag, most urgent first (over/exhausted before under). */
  needsAttention: CohortRow[];
  allocated: number;
  used: number;
  /** Cohort-wide used/allocated, or null when nothing is allocated anywhere. */
  ratio: number | null;
}

const BAND_URGENCY: Record<UtilisationBand, number> = {
  over: 0,
  attention: 1,
  under: 2,
  on_track: 3,
  unknown: 4,
};

/** Roll a coordinator's whole caseload into the tile counts + a triaged work list. */
export function summariseCohort(rows: CohortRow[]): CohortSummary {
  const byBand: Record<UtilisationBand, number> = {
    under: 0,
    attention: 0,
    on_track: 0,
    over: 0,
    unknown: 0,
  };
  let allocated = 0;
  let used = 0;
  for (const r of rows) {
    byBand[r.utilisation.band] += 1;
    allocated += r.utilisation.allocated;
    used += r.utilisation.used;
  }
  const needsAttention = rows
    .filter((r) => r.utilisation.flags.length > 0)
    .sort((a, b) => {
      const u = BAND_URGENCY[a.utilisation.band] - BAND_URGENCY[b.utilisation.band];
      if (u !== 0) return u;
      const ad = a.utilisation.daysRemaining ?? Number.MAX_SAFE_INTEGER;
      const bd = b.utilisation.daysRemaining ?? Number.MAX_SAFE_INTEGER;
      return ad - bd;
    });
  return {
    total: rows.length,
    byBand,
    needsAttention,
    allocated: round2(allocated),
    used: round2(used),
    ratio: allocated > 0 ? used / allocated : null,
  };
}

/** Format a ratio as a whole percentage, or an em dash when not assessable. */
export function formatRatio(ratio: number | null): string {
  if (ratio === null || !Number.isFinite(ratio)) return "—";
  return `${Math.round(ratio * 100)}%`;
}

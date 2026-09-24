// Budget Reports — pure data shaping. No I/O, no React.
//
// Money rule (see budget-ledger-is-source-of-truth): funding_buckets.spent_amount /
// committed_amount are recomputed by a trigger from budget_ledger and are the figures the
// tiles and the per-category chart READ. Nothing here rewrites them. The burn-down is the one
// series derived from ledger rows directly, and it uses the trigger's own formula
// (spent = Σ debit; committed = max(0, Σ commit − Σ debit)) so a fully-loaded ledger lands on
// the same end-point as the bucket columns.

export interface BucketRow {
  id: string;
  client_id: string;
  care_plan_id: string | null;
  category_name: string;
  category_code: string | null;
  allocated_amount: number | string | null;
  spent_amount: number | string | null; // trigger-computed from budget_ledger
  committed_amount: number | string | null; // trigger-computed from budget_ledger
  effective_from?: string | null;
  effective_until?: string | null;
  clients?: { name: string | null } | null;
}

export interface LedgerRow {
  funding_bucket_id: string | null;
  entry_type: string; // 'allocation' | 'commit' | 'debit'
  amount: number | string | null;
  created_at: string; // ISO timestamp
}

export interface PlanRow {
  id: string;
  plan_start_date: string | null;
  plan_end_date: string | null;
}

/** Inclusive date window, ISO YYYY-MM-DD. */
export interface Period {
  start: string;
  end: string;
}

export type PeriodSource = "plan" | "bucket" | "fallback";

export interface ResolvedPeriod extends Period {
  source: PeriodSource;
}

export interface BudgetSummary {
  bucketCount: number;
  allocated: number;
  spent: number;
  committed: number;
  /** allocated − spent − committed (the funding-engine "remaining"). Can be negative. */
  available: number;
  /** spent / allocated as a whole percentage; null (never a fake 0%) when nothing is allocated. */
  utilisationPct: number | null;
  /** (spent + committed) / allocated; null when nothing is allocated. */
  commitmentPct: number | null;
}

export interface CategoryTotals {
  key: string;
  name: string;
  allocated: number;
  spent: number;
  committed: number;
  available: number;
  bucketCount: number;
  /** spent + committed exceeds the allocation — the one thing the accent colour is for. */
  overCommitted: boolean;
}

export interface BurnDownPoint {
  date: string; // YYYY-MM-DD
  /** Linear glide-path from the full allocation at period start to 0 at period end. */
  ideal: number;
  /** allocated − Σ debit to date. null for dates after `today` (the future is not drawn). */
  remaining: number | null;
  /** allocated − Σ debit − net commitments to date (trigger formula). null in the future. */
  afterCommitments: number | null;
}

export interface BurnDown {
  points: BurnDownPoint[];
  granularity: "day" | "week";
  allocated: number;
  /** true when at least one commit/debit row exists for these buckets. */
  hasMovement: boolean;
  /** Σ debit inside the period (what the last drawn point subtracts). */
  spentInPeriod: number;
}

export type PaceStatus = "on_pace" | "over_pace" | "under_pace" | "no_period" | "not_started" | "no_budget";

export interface Pace {
  status: PaceStatus;
  /** 0..1 share of the period elapsed as of today. */
  elapsedFraction: number | null;
  /** allocated × elapsedFraction. */
  expectedSpent: number | null;
  /** spent − expectedSpent. Positive = spending faster than the plan. */
  variance: number | null;
  /** variance / allocated × 100. */
  variancePct: number | null;
}

export interface Runway {
  /** Spend per elapsed day of the period. null when nothing has been spent yet. */
  dailyBurn: number | null;
  /** Days until `available` is exhausted at the current burn. null when no burn. */
  daysOfRunway: number | null;
  /** YYYY-MM-DD when the available balance hits zero at the current burn. null when no burn. */
  exhaustionDate: string | null;
  /** The balance runs out before the period ends. */
  exhaustsBeforePeriodEnd: boolean;
}

export type VarianceFlag = "overspent" | "over_pace" | "under_pace" | "on_pace" | "no_period";

export interface VarianceRow {
  bucketId: string;
  clientName: string | null;
  category: string;
  allocated: number;
  spent: number;
  committed: number;
  available: number;
  expectedToDate: number | null;
  paceVariance: number | null;
  paceVariancePct: number | null;
  flag: VarianceFlag;
}

// ---------- primitives ----------

export function toNumber(v: number | string | null | undefined): number {
  if (v == null) return 0;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : 0;
}

/** Round to cents, half away from zero, avoiding the classic 1.005 → 1 float trap. */
export function round2(n: number): number {
  const sign = n < 0 ? -1 : 1;
  return (sign * Math.round((Math.abs(n) + Number.EPSILON) * 100)) / 100;
}

const DAY_MS = 86_400_000;

function parseIsoDate(d: string): number {
  // YYYY-MM-DD (or a full timestamp — only the date part is used) → UTC midnight.
  const [y, m, day] = d.slice(0, 10).split("-").map(Number);
  return Date.UTC(y, m - 1, day);
}

function isoFromUtc(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** Whole days from `a` to `b` (b − a); negative when b is earlier. */
export function daysBetween(a: string, b: string): number {
  return Math.round((parseIsoDate(b) - parseIsoDate(a)) / DAY_MS);
}

export function addDays(d: string, n: number): string {
  return isoFromUtc(parseIsoDate(d) + n * DAY_MS);
}

/**
 * Calendar date of an ISO timestamp in a given IANA time zone (default: the runtime's zone —
 * for a tenant's browser that is their local day). Ledger rows are UTC timestamps; a roster
 * commit at 09:00 AEST is the previous UTC day, so bucketing by the raw UTC date would shift it.
 */
export function localDate(iso: string, timeZone?: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  try {
    // en-CA formats as YYYY-MM-DD.
    return new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(d);
  } catch {
    return d.toISOString().slice(0, 10);
  }
}

// ---------- formatting ----------

const audWhole = new Intl.NumberFormat("en-AU", {
  style: "currency",
  currency: "AUD",
  maximumFractionDigits: 0,
});
const audCents = new Intl.NumberFormat("en-AU", {
  style: "currency",
  currency: "AUD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/** "$12,346" (tiles/axes) or "$12,345.68" (tooltips/tables) with `cents`. */
export function formatAud(n: number | null | undefined, opts: { cents?: boolean } = {}): string {
  if (n == null || !Number.isFinite(n)) return "—";
  return (opts.cents ? audCents : audWhole).format(n);
}

/** Axis ticks: "$0", "$850", "$1.2k", "$12k", "$1.5M". */
export function formatAudCompact(n: number): string {
  const abs = Math.abs(n);
  const sign = n < 0 ? "-" : "";
  if (abs >= 1_000_000) return `${sign}$${trimZeros((abs / 1_000_000).toFixed(1))}M`;
  if (abs >= 10_000) return `${sign}$${Math.round(abs / 1000)}k`;
  if (abs >= 1_000) return `${sign}$${trimZeros((abs / 1000).toFixed(1))}k`;
  return `${sign}$${Math.round(abs)}`;
}

function trimZeros(s: string): string {
  return s.replace(/\.0$/, "");
}

/** "+$1,200" / "−$300" for variances. */
export function formatSignedAud(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  const body = formatAud(Math.abs(n));
  if (n > 0) return `+${body}`;
  if (n < 0) return `−${body}`;
  return body;
}

const MONTH_ABBR = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * "1 Jul" (axis ticks) or "1 Jul 2026" with `withYear` (captions). Date-only, so no TZ drift.
 * Composed by hand: ICU's en-AU "short" month varies by build ("Jul" / "July" / "Sept").
 */
export function formatPeriodLabel(d: string, withYear = false): string {
  const dt = new Date(parseIsoDate(d));
  if (Number.isNaN(dt.getTime())) return d;
  const s = `${dt.getUTCDate()} ${MONTH_ABBR[dt.getUTCMonth()]}`;
  return withYear ? `${s} ${dt.getUTCFullYear()}` : s;
}

// ---------- summaries ----------

export function summarizeBuckets(buckets: BucketRow[]): BudgetSummary {
  let allocated = 0;
  let spent = 0;
  let committed = 0;
  for (const b of buckets) {
    allocated += toNumber(b.allocated_amount);
    spent += toNumber(b.spent_amount);
    committed += toNumber(b.committed_amount);
  }
  allocated = round2(allocated);
  spent = round2(spent);
  committed = round2(committed);
  const available = round2(allocated - spent - committed);
  return {
    bucketCount: buckets.length,
    allocated,
    spent,
    committed,
    available,
    utilisationPct: allocated > 0 ? Math.round((spent / allocated) * 100) : null,
    commitmentPct: allocated > 0 ? Math.round(((spent + committed) / allocated) * 100) : null,
  };
}

/** True when the report has something real to draw (at least one bucket with an allocation). */
export function hasBudget(buckets: BucketRow[]): boolean {
  return buckets.some((b) => toNumber(b.allocated_amount) > 0);
}

/**
 * Allocated / committed / spent per support category, summed across buckets (so "all clients"
 * rolls every client's Core Supports into one bar). Sorted by allocation, largest first.
 */
export function groupByCategory(buckets: BucketRow[]): CategoryTotals[] {
  const map = new Map<string, CategoryTotals>();
  for (const b of buckets) {
    const key = (b.category_code || b.category_name || "uncategorised").toLowerCase();
    const cur = map.get(key) ?? {
      key,
      name: b.category_name || "Uncategorised",
      allocated: 0,
      spent: 0,
      committed: 0,
      available: 0,
      bucketCount: 0,
      overCommitted: false,
    };
    cur.allocated += toNumber(b.allocated_amount);
    cur.spent += toNumber(b.spent_amount);
    cur.committed += toNumber(b.committed_amount);
    cur.bucketCount += 1;
    map.set(key, cur);
  }
  return [...map.values()]
    .map((c) => {
      const allocated = round2(c.allocated);
      const spent = round2(c.spent);
      const committed = round2(c.committed);
      const available = round2(allocated - spent - committed);
      return { ...c, allocated, spent, committed, available, overCommitted: available < 0 };
    })
    .sort((a, b) => b.allocated - a.allocated || a.name.localeCompare(b.name));
}

// ---------- period ----------

/**
 * The window the burn-down is drawn over: the union of the care-plan periods behind these
 * buckets; else the buckets' own effective dates; else the caller's fallback (e.g. last 90 days).
 * Returns null only when the fallback itself is missing/invalid.
 */
export function resolvePeriod(
  buckets: BucketRow[],
  plans: PlanRow[],
  fallback: Period | null,
): ResolvedPeriod | null {
  const planIds = new Set(buckets.map((b) => b.care_plan_id).filter(Boolean) as string[]);
  const fromPlans = plans
    .filter((p) => planIds.has(p.id) && p.plan_start_date && p.plan_end_date)
    .map((p) => ({ start: p.plan_start_date!.slice(0, 10), end: p.plan_end_date!.slice(0, 10) }));
  const union = (ws: Period[]): Period | null => {
    const valid = ws.filter((w) => daysBetween(w.start, w.end) >= 0);
    if (!valid.length) return null;
    return {
      start: valid.map((w) => w.start).sort()[0],
      end: valid.map((w) => w.end).sort().slice(-1)[0],
    };
  };
  const p = union(fromPlans);
  if (p) return { ...p, source: "plan" };

  const fromBuckets = buckets
    .filter((b) => b.effective_from && b.effective_until)
    .map((b) => ({ start: b.effective_from!.slice(0, 10), end: b.effective_until!.slice(0, 10) }));
  const q = union(fromBuckets);
  if (q) return { ...q, source: "bucket" };

  if (fallback && daysBetween(fallback.start, fallback.end) >= 0) return { ...fallback, source: "fallback" };
  return null;
}

// ---------- burn-down ----------

const MOVEMENT_TYPES = new Set(["commit", "debit"]);

/**
 * Remaining budget over the period. Daily points for windows up to ~3 months, weekly beyond
 * (the final period end is always a point). Ledger rows dated before the period count from the
 * first point; rows after it are out of scope for this window. Points after `today` carry null
 * actuals so the line stops at today rather than inventing the future.
 */
export function buildBurnDown(
  buckets: BucketRow[],
  ledger: LedgerRow[],
  period: Period,
  today: string,
  opts: { timeZone?: string } = {},
): BurnDown {
  const ids = new Set(buckets.map((b) => b.id));
  const allocated = round2(buckets.reduce((s, b) => s + toNumber(b.allocated_amount), 0));

  const rows = ledger
    .filter((r) => r.funding_bucket_id && ids.has(r.funding_bucket_id) && MOVEMENT_TYPES.has(r.entry_type))
    .map((r) => ({ date: localDate(r.created_at, opts.timeZone), type: r.entry_type, amount: toNumber(r.amount) }))
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));

  // span may be 0 (a one-day period): the single point is both start and end, so its ideal is 0.
  const span = Math.max(0, daysBetween(period.start, period.end));
  const granularity: BurnDown["granularity"] = span > 92 ? "week" : "day";
  const step = granularity === "week" ? 7 : 1;

  const dates: string[] = [];
  for (let d = 0; d <= span; d += step) dates.push(addDays(period.start, d));
  if (dates[dates.length - 1] !== period.end) dates.push(period.end);

  const points: BurnDownPoint[] = [];
  let cursor = 0;
  let cumDebit = 0;
  // Outstanding commitments, folded chronologically: a commit reserves; a later debit (the shift
  // being billed) releases what was reserved, up to its amount. A debit that precedes any commit
  // has nothing to release, so it never drives this below zero.
  let outstanding = 0;
  for (const date of dates) {
    while (cursor < rows.length && rows[cursor].date <= date) {
      if (rows[cursor].type === "debit") {
        cumDebit += rows[cursor].amount;
        outstanding = Math.max(0, outstanding - rows[cursor].amount);
      } else {
        outstanding += rows[cursor].amount;
      }
      cursor += 1;
    }
    const elapsed = Math.min(span, Math.max(0, daysBetween(period.start, date)));
    const ideal = span <= 0 ? 0 : round2(allocated * (1 - elapsed / span));
    const inPast = date <= today;
    points.push({
      date,
      ideal,
      remaining: inPast ? round2(allocated - cumDebit) : null,
      afterCommitments: inPast ? round2(allocated - cumDebit - outstanding) : null,
    });
  }

  const spentInPeriod = round2(
    rows.filter((r) => r.type === "debit" && r.date <= period.end).reduce((s, r) => s + r.amount, 0),
  );

  return { points, granularity, allocated, hasMovement: rows.length > 0, spentInPeriod };
}

// ---------- pace, runway, variances ----------

/** Share of the period elapsed at `today`, clamped to 0..1. null when the period is degenerate. */
export function elapsedFraction(period: Period, today: string): number | null {
  const total = daysBetween(period.start, period.end);
  if (total <= 0) return null;
  const elapsed = daysBetween(period.start, today);
  return Math.min(1, Math.max(0, elapsed / total));
}

/** Within ±5% of the allocation counts as on pace. */
export const PACE_TOLERANCE = 0.05;

export function computePace(summary: BudgetSummary, period: Period | null, today: string): Pace {
  const none: Pace = { status: "no_period", elapsedFraction: null, expectedSpent: null, variance: null, variancePct: null };
  if (summary.allocated <= 0) return { ...none, status: "no_budget" };
  if (!period) return none;
  const frac = elapsedFraction(period, today);
  if (frac == null) return none;
  if (frac === 0 && daysBetween(today, period.start) > 0) {
    return { status: "not_started", elapsedFraction: 0, expectedSpent: 0, variance: null, variancePct: null };
  }
  const expectedSpent = round2(summary.allocated * frac);
  const variance = round2(summary.spent - expectedSpent);
  const variancePct = Math.round((variance / summary.allocated) * 1000) / 10;
  const tolerance = summary.allocated * PACE_TOLERANCE;
  const status: PaceStatus = variance > tolerance ? "over_pace" : variance < -tolerance ? "under_pace" : "on_pace";
  return { status, elapsedFraction: frac, expectedSpent, variance, variancePct };
}

export function computeRunway(summary: BudgetSummary, period: Period | null, today: string): Runway {
  const none: Runway = { dailyBurn: null, daysOfRunway: null, exhaustionDate: null, exhaustsBeforePeriodEnd: false };
  if (!period || summary.spent <= 0) return none;
  const elapsedDays = Math.max(1, Math.min(daysBetween(period.start, today), daysBetween(period.start, period.end)));
  const dailyBurn = round2(summary.spent / elapsedDays);
  if (dailyBurn <= 0) return none;
  if (summary.available <= 0) {
    return { dailyBurn, daysOfRunway: 0, exhaustionDate: today, exhaustsBeforePeriodEnd: today <= period.end };
  }
  const daysOfRunway = Math.floor(summary.available / dailyBurn);
  const exhaustionDate = addDays(today, daysOfRunway);
  return { dailyBurn, daysOfRunway, exhaustionDate, exhaustsBeforePeriodEnd: exhaustionDate < period.end };
}

/**
 * Per-bucket variance rows, worst first: overspent buckets (available < 0), then the largest
 * deviation from the pro-rata glide path, then the largest allocation. Expected-to-date uses
 * the bucket's own plan period when it has one, else its effective dates, else null (no pace).
 */
export function topVariances(
  buckets: BucketRow[],
  plans: PlanRow[],
  today: string,
  limit = 8,
): VarianceRow[] {
  const planById = new Map(plans.map((p) => [p.id, p]));
  const rows: VarianceRow[] = buckets.map((b) => {
    const allocated = round2(toNumber(b.allocated_amount));
    const spent = round2(toNumber(b.spent_amount));
    const committed = round2(toNumber(b.committed_amount));
    const available = round2(allocated - spent - committed);

    const plan = b.care_plan_id ? planById.get(b.care_plan_id) : undefined;
    const period: Period | null =
      plan?.plan_start_date && plan?.plan_end_date
        ? { start: plan.plan_start_date.slice(0, 10), end: plan.plan_end_date.slice(0, 10) }
        : b.effective_from && b.effective_until
          ? { start: b.effective_from.slice(0, 10), end: b.effective_until.slice(0, 10) }
          : null;
    const frac = period ? elapsedFraction(period, today) : null;

    let expectedToDate: number | null = null;
    let paceVariance: number | null = null;
    let paceVariancePct: number | null = null;
    let flag: VarianceFlag = "no_period";
    if (available < 0) flag = "overspent";
    if (frac != null && allocated > 0) {
      expectedToDate = round2(allocated * frac);
      paceVariance = round2(spent - expectedToDate);
      paceVariancePct = Math.round((paceVariance / allocated) * 1000) / 10;
      if (flag !== "overspent") {
        const tol = allocated * PACE_TOLERANCE;
        flag = paceVariance > tol ? "over_pace" : paceVariance < -tol ? "under_pace" : "on_pace";
      }
    }
    return {
      bucketId: b.id,
      clientName: b.clients?.name ?? null,
      category: b.category_name,
      allocated,
      spent,
      committed,
      available,
      expectedToDate,
      paceVariance,
      paceVariancePct,
      flag,
    };
  });

  const rank = (r: VarianceRow) => (r.flag === "overspent" ? 0 : 1);
  rows.sort(
    (a, b) =>
      rank(a) - rank(b) ||
      (rank(a) === 0 ? a.available - b.available : 0) ||
      Math.abs(b.paceVariance ?? 0) - Math.abs(a.paceVariance ?? 0) ||
      b.allocated - a.allocated,
  );
  return rows.slice(0, limit);
}

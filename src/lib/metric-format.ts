/**
 * Zero-data-safe metric formatting.
 *
 * A KPI that renders "100%", "0.00", "∞", "NaN" or five stars when the underlying data is 0/0,
 * an empty array or a null rate is a lie with a confident face. Every helper here returns `null`
 * (compute side) or "—" (format side) for anything that is not a finite number, so a
 * not-computable metric can never be mistaken for a real one.
 *
 * Zero IS a real value: `formatPercent(0)` → "0%". Pass `null` — via safeRate / safeAverage /
 * safeSum / an explicit empty-set check — when the data is ABSENT, never 0.
 */

export const NOT_COMPUTABLE = "—";
export const NOT_COMPUTABLE_TITLE = "Not computable — no data yet";
/** Muted styling for a not-computable value. Never a severity colour — the absence of data is
 *  not a red or green state. Semantic tokens only (Modernist). */
export const NOT_COMPUTABLE_CLASS = "text-muted-foreground font-normal";

/** Raw metric input: numbers, Postgres numerics (arrive as strings), or nothing. */
export type MetricInput = number | string | null | undefined;

/** Coerce a raw DB/API value to a finite number, or null. Numeric strings ("12.5") are accepted
 *  because Postgres numeric columns arrive as strings; ""/whitespace/non-numeric → null. */
export function toFiniteNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string") {
    const t = value.trim();
    if (t === "") return null;
    const n = Number(t);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/** True only for a finite number (not NaN, not ±Infinity, not a string). */
export function isComputable(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** numerator ÷ denominator, or null when the ratio has no meaning (denominator 0 / missing /
 *  non-finite, numerator missing / non-finite). Never returns Infinity or NaN. */
export function safeRate(numerator: MetricInput, denominator: MetricInput): number | null {
  const n = toFiniteNumber(numerator);
  const d = toFiniteNumber(denominator);
  if (n === null || d === null || d === 0) return null;
  const r = n / d;
  return Number.isFinite(r) ? r : null;
}

/** numerator ÷ denominator × 100 (a 0–100 percentage), or null. */
export function safePercent(numerator: MetricInput, denominator: MetricInput): number | null {
  const r = safeRate(numerator, denominator);
  return r === null ? null : r * 100;
}

/** Arithmetic mean of the finite values, or null when there are none. Non-finite entries are
 *  skipped (not counted as 0), so an array of nulls averages to null, not 0. */
export function safeAverage(values: readonly MetricInput[] | null | undefined): number | null {
  if (!values || values.length === 0) return null;
  let sum = 0;
  let count = 0;
  for (const v of values) {
    const n = toFiniteNumber(v);
    if (n !== null) { sum += n; count += 1; }
  }
  return count === 0 ? null : sum / count;
}

/** Sum of the finite values, or null when there are none. An empty set has no total — a "$0"
 *  tile over zero invoices is a fake number, not a real zero. */
export function safeSum(values: readonly MetricInput[] | null | undefined): number | null {
  if (!values || values.length === 0) return null;
  let sum = 0;
  let count = 0;
  for (const v of values) {
    const n = toFiniteNumber(v);
    if (n !== null) { sum += n; count += 1; }
  }
  return count === 0 ? null : sum;
}

// Shift the decimal point via the shortest round-trip string so rounding happens on the decimal
// the human sees (1.005 → "1.005e2" → 100.5), not on the binary approximation toFixed rounds.
function shiftDecimal(value: number, exp: number): number {
  const s = String(value);
  if (s.includes("e")) return value * 10 ** exp;
  return Number(`${s}e${exp}`);
}

/** Decimal-correct half-up rounding: roundTo(1.005, 2) → 1.01 (toFixed gives "1.00"),
 *  roundTo(2.5) → 3. Never returns -0. Non-finite input is returned unchanged. */
export function roundTo(value: number, decimals = 0): number {
  if (!Number.isFinite(value)) return value;
  const d = Math.max(0, Math.trunc(decimals));
  const r = Math.round(shiftDecimal(value, d));
  const back = shiftDecimal(r, -d);
  if (!Number.isFinite(back)) return value;
  return back === 0 ? 0 : back;
}

export interface FormatMetricOptions {
  /** Fixed fraction digits. Omit to allow up to 2 without forcing trailing zeros. */
  decimals?: number;
  /** Suffix, e.g. "h", " days", "%". */
  unit?: string;
  /** Prefix, e.g. "$". Placed after the minus sign: "-$12.00". */
  prefix?: string;
  /** Show "+" on positive values (deltas / trends). Zero gets no sign. */
  sign?: boolean;
  /** Override the "—" placeholder. */
  placeholder?: string;
}

/** Format a number for a tile. null / undefined / NaN / ±Infinity / non-numeric → "—". */
export function formatMetric(value: MetricInput, opts: FormatMetricOptions = {}): string {
  const n = toFiniteNumber(value);
  if (n === null) return opts.placeholder ?? NOT_COMPUTABLE;
  const { decimals, unit = "", prefix = "", sign = false } = opts;
  const fixed = decimals === undefined ? undefined : Math.max(0, Math.trunc(decimals));
  const rounded = roundTo(n, fixed ?? 2);
  const fmt = new Intl.NumberFormat(
    "en-AU",
    fixed === undefined
      ? { maximumFractionDigits: 2 }
      : { minimumFractionDigits: fixed, maximumFractionDigits: fixed },
  );
  const body = fmt.format(Math.abs(rounded));
  const lead = rounded < 0 ? "-" : sign && rounded > 0 ? "+" : "";
  return `${lead}${prefix}${body}${unit}`;
}

export interface FormatPercentOptions {
  /** Fraction digits (default 0). */
  decimals?: number;
  /** The input is a 0–1 ratio (e.g. from safeRate or a recharts `percent`) rather than 0–100. */
  ratio?: boolean;
  /** Show "+" on positive values. */
  sign?: boolean;
  placeholder?: string;
}

/** "42%" — or "—" for anything not computable. */
export function formatPercent(value: MetricInput, opts: FormatPercentOptions = {}): string {
  const n = toFiniteNumber(value);
  if (n === null) return opts.placeholder ?? NOT_COMPUTABLE;
  return formatMetric(opts.ratio ? n * 100 : n, { decimals: opts.decimals ?? 0, unit: "%", sign: opts.sign });
}

/** "4.2/5" — or "—". Never renders a rating for missing data. */
export function formatRating(value: MetricInput, opts: { max?: number; decimals?: number; placeholder?: string } = {}): string {
  const n = toFiniteNumber(value);
  if (n === null) return opts.placeholder ?? NOT_COMPUTABLE;
  return `${formatMetric(n, { decimals: opts.decimals ?? 1 })}/${opts.max ?? 5}`;
}

/** "$1,234.50" (en-AU, AUD) — or "—". Zero is a real amount and renders as "$0.00". */
export function formatCurrency(value: MetricInput, opts: { decimals?: number; placeholder?: string } = {}): string {
  const n = toFiniteNumber(value);
  if (n === null) return opts.placeholder ?? NOT_COMPUTABLE;
  const d = Math.max(0, Math.trunc(opts.decimals ?? 2));
  return new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD", minimumFractionDigits: d, maximumFractionDigits: d }).format(roundTo(n, d));
}

export interface MetricDisplay {
  text: string;
  computable: boolean;
  /** Tooltip to put on the element — set only when not computable. */
  title: string | undefined;
  /** Extra classes — the muted style when not computable, "" otherwise. */
  className: string;
}

/** Pure JSX helper: everything a tile needs to render a value honestly.
 *  `const d = metricDisplay(rate, formatPercent); <span title={d.title} className={d.className}>{d.text}</span>` */
export function metricDisplay(
  value: MetricInput,
  format: (n: number) => string = (n) => formatMetric(n),
  reason: string = NOT_COMPUTABLE_TITLE,
): MetricDisplay {
  const n = toFiniteNumber(value);
  if (n === null) return { text: NOT_COMPUTABLE, computable: false, title: reason, className: NOT_COMPUTABLE_CLASS };
  return { text: format(n), computable: true, title: undefined, className: "" };
}

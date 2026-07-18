// Tiered umbrella platform fee. PRTCAS is the registered provider of record; subcontractors
// deliver under the umbrella and PRTCAS retains a platform fee per service type before remitting
// the balance. Published schedule (Decision: tiered umbrella pricing):
//   Direct support (weekday/eve/weekend) 17%  ·  SIL (all ratios) 20%
//   Sleepover / active night 20%  ·  Group / centre-based programs 20%
//   Support coordination (under umbrella) 15%  ·  Complex / restrictive-practice +2% QA levy
//
// Classification is derived from the NDIS support-item number and, where the item number alone
// is ambiguous (sleepover / active-night codes vary), the support description text. We NEVER
// guess a regulatory line-item code — sleepover/active-night are matched on description keywords,
// and unknown items fall back to the conservative 'direct' tier.

export type FeeTier = "direct" | "sil" | "sleepover" | "group" | "coordination";

export type FeeSchedule = Record<FeeTier, number>;

/** Published default schedule (fractions of the amount claimed and paid by the NDIA). */
export const DEFAULT_UMBRELLA_FEE_SCHEDULE: FeeSchedule = {
  direct: 0.17,
  sil: 0.2,
  sleepover: 0.2,
  group: 0.2,
  coordination: 0.15,
};

/** Additive levy for complex / restrictive-practice participants. */
export const COMPLEX_RP_LEVY = 0.02;

const isFrac = (n: number) => Number.isFinite(n) && n > 0 && n < 1;

const FEE_TIERS: readonly FeeTier[] = ["direct", "sil", "sleepover", "group", "coordination"];

/** Narrow an arbitrary string to a FeeTier, or null if it isn't one. */
export function asFeeTier(v: string | null | undefined): FeeTier | null {
  return v && (FEE_TIERS as readonly string[]).includes(v) ? (v as FeeTier) : null;
}

/**
 * Map an NDIS support item (+ optional description) to a fee tier. Reliable signals only:
 * support category 07 → coordination; registration group 0136 → group/centre-based;
 * 800-series daily-living items → SIL; sleepover/active-night matched on description keywords.
 * Everything else → direct (the lowest umbrella tier), so ambiguity never over-charges a contractor.
 */
export function classifyFeeTier(
  itemNumber?: string | null,
  description?: string | null,
): FeeTier {
  const it = (itemNumber ?? "").trim();
  const d = (description ?? "").toLowerCase();

  if (/sleepover|active[\s-]*(night|overnight)/.test(d)) return "sleepover";
  if (/^07[_\s]/.test(it) || /support coordination|recovery coach/.test(d)) return "coordination";
  if (it.includes("_0136_") || /group|centre[\s-]*based|center[\s-]*based/.test(d)) return "group";
  if (/^01[_\s]?8/.test(it) || /supported independent living|\bsil\b/.test(d)) return "sil";
  return "direct";
}

/**
 * Build the effective per-tenant schedule: start from the published defaults, override the
 * 'direct' tier with the tenant's legacy flat `umbrella_fee_percent` if set, then apply any
 * explicit per-tier overrides stored in `tenants.umbrella_fee_schedule` (jsonb). Invalid values
 * are ignored (must be a fraction 0<f<1).
 */
export function buildFeeSchedule(raw?: unknown, flatDirect?: number | null): FeeSchedule {
  const out: FeeSchedule = { ...DEFAULT_UMBRELLA_FEE_SCHEDULE };
  const flat = Number(flatDirect);
  if (isFrac(flat)) out.direct = flat;
  if (raw && typeof raw === "object") {
    for (const tier of Object.keys(out) as FeeTier[]) {
      const v = Number((raw as Record<string, unknown>)[tier]);
      if (isFrac(v)) out[tier] = v;
    }
  }
  return out;
}

export interface ResolvedFee {
  tier: FeeTier;
  /** Total fee fraction to retain (base tier + complex/RP levy). */
  feeFraction: number;
  baseFraction: number;
  leviedComplex: boolean;
}

/**
 * Resolve the total umbrella fee fraction for a shift, given a built schedule. If a valid
 * `explicitTier` is supplied (e.g. client_shifts.service_type set at roster time), it wins over
 * item-number/description classification — deterministic tiering beats re-inference at bill time.
 */
export function resolveUmbrellaFee(opts: {
  itemNumber?: string | null;
  description?: string | null;
  schedule: FeeSchedule;
  isComplex?: boolean;
  explicitTier?: string | null;
}): ResolvedFee {
  const tier = asFeeTier(opts.explicitTier) ?? classifyFeeTier(opts.itemNumber, opts.description);
  const base = isFrac(opts.schedule[tier]) ? opts.schedule[tier] : DEFAULT_UMBRELLA_FEE_SCHEDULE[tier];
  const leviedComplex = !!opts.isComplex;
  let feeFraction = base + (leviedComplex ? COMPLEX_RP_LEVY : 0);
  if (feeFraction >= 1) feeFraction = 0.99; // safety clamp — never remit a negative amount
  return { tier, feeFraction, baseFraction: base, leviedComplex };
}

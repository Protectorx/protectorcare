// Umbrella platform fee — FLAT 18%. PRTCAS is the registered provider of record; subcontractors
// deliver under the umbrella and PRTCAS retains 18% of the amount claimed and paid, remitting 82%.
//
// Operator ruling (2026-08-10) — supersedes the previous TIERED schedule (direct 17% / SIL 20% /
// sleepover 20% / group 20% / coordination 15%, plus a +2% complex-RP levy). There is no service-type
// variation and no complexity uplift: one rate, both programmes.
//
// The fee TIER is still classified and recorded (provider_remittances.fee_tier) because it is useful
// for reporting and dispute history — it just no longer drives the rate.
//
// History is NOT recomputed: remittances already written keep the rate they were calculated at, per
// the "no retroactive re-routing" principle. (At cutover there were zero remittances, so this is a
// principle rather than a migration.)

export type FeeTier = "direct" | "sil" | "sleepover" | "group" | "coordination";

export type FeeSchedule = Record<FeeTier, number>;

/** The single umbrella fee fraction. Subcontractor receives 1 - this = 82%. */
export const UMBRELLA_FEE_FRACTION = 0.18;

/**
 * Kept as a flat schedule so existing callers keep type-checking and every tier resolves to the same
 * 18%. Per-service-type pricing is retired.
 */
export const DEFAULT_UMBRELLA_FEE_SCHEDULE: FeeSchedule = {
  direct: UMBRELLA_FEE_FRACTION,
  sil: UMBRELLA_FEE_FRACTION,
  sleepover: UMBRELLA_FEE_FRACTION,
  group: UMBRELLA_FEE_FRACTION,
  coordination: UMBRELLA_FEE_FRACTION,
};

/**
 * Retired. The complex / restrictive-practice uplift no longer applies under flat pricing; exported
 * as 0 so any remaining caller is arithmetically correct rather than broken.
 */
export const COMPLEX_RP_LEVY = 0;

const FEE_TIERS: readonly FeeTier[] = ["direct", "sil", "sleepover", "group", "coordination"];

/** Narrow an arbitrary string to a FeeTier, or null if it isn't one. */
export function asFeeTier(v: string | null | undefined): FeeTier | null {
  return v && (FEE_TIERS as readonly string[]).includes(v) ? (v as FeeTier) : null;
}

/**
 * Map an NDIS support item (+ optional description) to a fee tier. Reliable signals only:
 * support category 07 → coordination; registration group 0136 → group/centre-based;
 * 800-series daily-living items → SIL; sleepover/active-night matched on description keywords.
 * Everything else → direct.
 *
 * This is now purely DESCRIPTIVE — it labels the remittance for reporting and dispute history. It
 * does not affect the fee, which is flat.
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
 * Returns the flat schedule. The arguments are accepted and IGNORED on purpose: the fee is flat, so
 * `tenants.umbrella_fee_schedule` and the legacy `tenants.umbrella_fee_percent` no longer influence
 * pricing. They are retained only so historical rows remain interpretable — reinstating per-tenant
 * pricing would be a deliberate decision, not a config edit that silently changes remittances.
 */
export function buildFeeSchedule(_raw?: unknown, _flatDirect?: number | null): FeeSchedule {
  return { ...DEFAULT_UMBRELLA_FEE_SCHEDULE };
}

export interface ResolvedFee {
  tier: FeeTier;
  /** Total fee fraction to retain — always the flat 18%. */
  feeFraction: number;
  baseFraction: number;
  leviedComplex: boolean;
}

/**
 * Resolve the umbrella fee for a shift. The tier is still derived (explicit `service_type` set at
 * roster time wins over re-inference) and returned so it can be recorded, but the fee itself is the
 * flat 18% regardless of tier or participant complexity.
 */
export function resolveUmbrellaFee(opts: {
  itemNumber?: string | null;
  description?: string | null;
  schedule?: FeeSchedule;
  isComplex?: boolean;
  explicitTier?: string | null;
}): ResolvedFee {
  const tier = asFeeTier(opts.explicitTier) ?? classifyFeeTier(opts.itemNumber, opts.description);
  return {
    tier,
    feeFraction: UMBRELLA_FEE_FRACTION,
    baseFraction: UMBRELLA_FEE_FRACTION,
    leviedComplex: false,
  };
}

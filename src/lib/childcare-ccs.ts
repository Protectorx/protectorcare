/**
 * Childcare Subsidy (CCS) Calculator — FY25-26 (AU)
 *
 * Pure, deterministic calculation of CCS entitlement on a per-session basis.
 * All monetary values are integer cents to avoid floating-point drift.
 *
 * TODO(CCSS): Rates here mirror the seed in `childcare_ccs_rate_table`. For
 * production, load the active band row from the DB by `effective_from <= today`
 * rather than relying on this in-memory table — keeps a single source of truth.
 */

export type CcsServiceType = "ldc" | "oshc" | "fdc" | "ihc";
export type ActivityBand = "0-8" | "8-16" | "16-48" | "48+";

export interface CcsRateBand {
  incomeLowerCents: number;
  incomeUpperCents: number | null; // null = no upper bound
  ccsPercent: number; // 0..100
  hourlyCapCents: number;
  serviceType: CcsServiceType;
}

/** FY25-26 indexed bands (mirrors `childcare_ccs_rate_table` seed). */
export const CCS_RATE_TABLE_FY25_26: CcsRateBand[] = [
  // Long Day Care (cap $14.66/hr)
  { incomeLowerCents: 0,         incomeUpperCents: 8_300_000,  ccsPercent: 90, hourlyCapCents: 1466, serviceType: "ldc" },
  { incomeLowerCents: 8_300_000, incomeUpperCents: 36_268_500, ccsPercent: 85, hourlyCapCents: 1466, serviceType: "ldc" },
  { incomeLowerCents: 36_268_500, incomeUpperCents: 53_041_800, ccsPercent: 50, hourlyCapCents: 1466, serviceType: "ldc" },
  { incomeLowerCents: 53_041_800, incomeUpperCents: 65_189_000, ccsPercent: 20, hourlyCapCents: 1466, serviceType: "ldc" },
  { incomeLowerCents: 65_189_000, incomeUpperCents: null,        ccsPercent: 0,  hourlyCapCents: 1466, serviceType: "ldc" },
  // Outside School Hours Care (cap $12.83/hr)
  { incomeLowerCents: 0,         incomeUpperCents: 8_300_000,  ccsPercent: 90, hourlyCapCents: 1283, serviceType: "oshc" },
  { incomeLowerCents: 8_300_000, incomeUpperCents: 36_268_500, ccsPercent: 85, hourlyCapCents: 1283, serviceType: "oshc" },
  { incomeLowerCents: 65_189_000, incomeUpperCents: null,        ccsPercent: 0,  hourlyCapCents: 1283, serviceType: "oshc" },
];

/** Activity test bands → max subsidised hours per fortnight. */
export const ACTIVITY_BAND_HOURS: Record<ActivityBand, number> = {
  "0-8": 0,    // <8h activity → 0 hrs subsidised (unless preschool exemption)
  "8-16": 36,
  "16-48": 72,
  "48+": 100,
};

export function computeActivityBand(activityHoursPerFortnight: number): ActivityBand {
  if (activityHoursPerFortnight < 8) return "0-8";
  if (activityHoursPerFortnight < 16) return "8-16";
  if (activityHoursPerFortnight < 48) return "16-48";
  return "48+";
}

export function lookupRateBand(
  serviceType: CcsServiceType,
  combinedFamilyIncomeCents: number,
  table: CcsRateBand[] = CCS_RATE_TABLE_FY25_26,
): CcsRateBand | null {
  for (const band of table) {
    if (band.serviceType !== serviceType) continue;
    const inLower = combinedFamilyIncomeCents >= band.incomeLowerCents;
    const inUpper = band.incomeUpperCents == null || combinedFamilyIncomeCents < band.incomeUpperCents;
    if (inLower && inUpper) return band;
  }
  return null;
}

export interface CcsCalcInput {
  serviceType: CcsServiceType;
  /** Combined annual family income in cents */
  combinedFamilyIncomeCents: number;
  /** Session length in hours (e.g. 10) */
  sessionHours: number;
  /** Provider's gap-fee for the session in cents (i.e. fee_amount_cents) */
  sessionFeeCents: number;
  /** Hours already used in this fortnight (for cap enforcement) */
  fortnightHoursUsed: number;
  activityBand: ActivityBand;
  /** Optional override of rate table (for testing) */
  rateTable?: CcsRateBand[];
}

export interface CcsCalcResult {
  /** Subsidy paid by govt to provider, in cents */
  subsidyCents: number;
  /** Family's gap to pay, in cents */
  familyGapCents: number;
  /** Effective hourly rate considered for subsidy (min of fee/hr, cap/hr) */
  cappedHourlyRateCents: number;
  /** Subsidy percentage applied (0..100) */
  appliedPercent: number;
  /** Hours within fortnightly entitlement that received subsidy */
  subsidisedHours: number;
  /** Hours over the fortnightly entitlement (charged at full fee) */
  unsubsidisedHours: number;
  /** Reason if subsidy is zero / partial */
  reason?: string;
}

/**
 * Calculate CCS for a single session.
 *
 * Formula (per AU CCS rules, simplified):
 *   1. hourly_rate = sessionFeeCents / sessionHours
 *   2. capped_rate = min(hourly_rate, band.hourlyCapCents)
 *   3. entitlement_hours = max(0, ACTIVITY_BAND_HOURS[band] - fortnightHoursUsed)
 *   4. subsidised_hours = min(sessionHours, entitlement_hours)
 *   5. subsidy = capped_rate * subsidised_hours * (ccs_percent / 100)
 *   6. family_gap = sessionFeeCents - subsidy
 */
export function calculateCcsForSession(input: CcsCalcInput): CcsCalcResult {
  const { serviceType, combinedFamilyIncomeCents, sessionHours, sessionFeeCents,
          fortnightHoursUsed, activityBand, rateTable } = input;

  if (sessionHours <= 0 || sessionFeeCents < 0) {
    return {
      subsidyCents: 0, familyGapCents: sessionFeeCents,
      cappedHourlyRateCents: 0, appliedPercent: 0,
      subsidisedHours: 0, unsubsidisedHours: 0,
      reason: "invalid_input",
    };
  }

  const band = lookupRateBand(serviceType, combinedFamilyIncomeCents, rateTable);
  if (!band) {
    return {
      subsidyCents: 0, familyGapCents: sessionFeeCents,
      cappedHourlyRateCents: 0, appliedPercent: 0,
      subsidisedHours: 0, unsubsidisedHours: sessionHours,
      reason: "no_rate_band",
    };
  }

  const hourlyRateCents = Math.floor(sessionFeeCents / sessionHours);
  const cappedHourlyRateCents = Math.min(hourlyRateCents, band.hourlyCapCents);

  const fortnightCapHours = ACTIVITY_BAND_HOURS[activityBand];
  const entitlementHoursLeft = Math.max(0, fortnightCapHours - fortnightHoursUsed);
  const subsidisedHours = Math.min(sessionHours, entitlementHoursLeft);
  const unsubsidisedHours = sessionHours - subsidisedHours;

  // Subsidy in cents — round to nearest cent (banker's rounding not required by ATO for CCS)
  const subsidyCents = Math.round(
    cappedHourlyRateCents * subsidisedHours * (band.ccsPercent / 100),
  );
  const familyGapCents = Math.max(0, sessionFeeCents - subsidyCents);

  let reason: string | undefined;
  if (band.ccsPercent === 0) reason = "income_above_threshold";
  else if (subsidisedHours === 0) reason = "fortnight_cap_exhausted";
  else if (unsubsidisedHours > 0) reason = "partial_fortnight_cap";
  else if (cappedHourlyRateCents < hourlyRateCents) reason = "fee_above_hourly_cap";

  return {
    subsidyCents,
    familyGapCents,
    cappedHourlyRateCents,
    appliedPercent: band.ccsPercent,
    subsidisedHours,
    unsubsidisedHours,
    reason,
  };
}

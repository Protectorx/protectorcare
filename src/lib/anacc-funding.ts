// Residential aged care AN-ACC funding math. Pure + rate-injected: the AN-ACC
// price ($/NWAU/day), per-class NWAU weights (classes 1–13), and Base Care Tariff
// NWAU all come from the versioned an_acc_rates reference table — NOTHING annual
// is hardcoded here. Daily subsidy = variable (class NWAU × price) + fixed (BCT
// NWAU × price) + supplements.
//
// Source model: NDIA/Health AN-ACC funding model. AN-ACC price verified live
// (health.gov.au, $295.64 from 1 Oct 2025).

/** The current-effective AN-ACC rate set, loaded from an_acc_rates. */
export interface AnaccRates {
  pricePerNwauPerDay: number;            // AN-ACC price ($ per NWAU per day)
  classNwau: Record<number, number>;     // class 1..13 → NWAU weight
  baseCareTariffNwau?: number | null;    // facility BCT NWAU (per resident/day)
}

/** A daily supplement (e.g. oxygen, enteral feeding, hardship) in dollars/day. */
export interface Supplement {
  code: string;
  dailyAmount: number;
}

export interface SubsidyResult {
  valid: boolean;
  error?: string;
  classification: number;
  dailySubsidy: number;
  breakdown: {
    classNwau: number;
    variable: number;         // class NWAU × price
    baseCareTariff: number;   // BCT NWAU × price
    supplements: number;
  };
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Daily AN-ACC subsidy for a resident's classification. Rejects an unknown /
 * out-of-range class with an error — never silently defaults (a wrong class must
 * surface, not pay $0 or a fallback).
 */
export function calculateDailySubsidy(
  classification: number,
  rates: AnaccRates,
  supplements: Supplement[] = [],
): SubsidyResult {
  const empty = { classNwau: 0, variable: 0, baseCareTariff: 0, supplements: 0 };

  if (!Number.isInteger(classification) || classification < 1 || classification > 13) {
    return { valid: false, error: `AN-ACC classification must be an integer 1–13 (got ${classification})`, classification, dailySubsidy: 0, breakdown: empty };
  }
  const price = Number(rates.pricePerNwauPerDay);
  if (!(price > 0)) {
    return { valid: false, error: "AN-ACC price per NWAU is not loaded", classification, dailySubsidy: 0, breakdown: empty };
  }
  const classNwau = rates.classNwau?.[classification];
  if (classNwau == null || !(Number(classNwau) > 0)) {
    return { valid: false, error: `No NWAU weight loaded for AN-ACC class ${classification}`, classification, dailySubsidy: 0, breakdown: empty };
  }

  const variable = round2(Number(classNwau) * price);
  const bctNwau = rates.baseCareTariffNwau == null ? 0 : Number(rates.baseCareTariffNwau);
  const baseCareTariff = round2(bctNwau * price);
  const supplementsTotal = round2(supplements.reduce((s, x) => s + (Number(x.dailyAmount) || 0), 0));
  const dailySubsidy = round2(variable + baseCareTariff + supplementsTotal);

  return {
    valid: true,
    classification,
    dailySubsidy,
    breakdown: { classNwau: Number(classNwau), variable, baseCareTariff, supplements: supplementsTotal },
  };
}

export interface ReassessmentResult {
  from: SubsidyResult;
  to: SubsidyResult;
  dailyDelta: number;   // new − old daily subsidy
}

/**
 * Recalculate on reassessment: a resident's class changes (e.g. after a review),
 * so recompute the daily subsidy and report the delta. Either side may be invalid
 * (e.g. reassessed into a class not yet loaded) — the caller checks .valid.
 */
export function recalcOnReassessment(
  oldClassification: number,
  newClassification: number,
  rates: AnaccRates,
  supplements: Supplement[] = [],
): ReassessmentResult {
  const from = calculateDailySubsidy(oldClassification, rates, supplements);
  const to = calculateDailySubsidy(newClassification, rates, supplements);
  return {
    from,
    to,
    dailyDelta: round2((to.valid ? to.dailySubsidy : 0) - (from.valid ? from.dailySubsidy : 0)),
  };
}

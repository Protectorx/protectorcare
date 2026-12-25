/**
 * Australian PAYG withholding.
 *
 * From 1 July 2026 (by the date the pay is worked out): the ATO's statements of formulas, each published
 * 17 June 2026 for payments from 1 July 2026 (read 2026-12-24):
 *   - Schedule 1, amounts to be withheld:
 *     https://www.ato.gov.au/tax-rates-and-codes/payg-withholding-schedule-1-statement-of-formulas-for-calculating-amounts-to-be-withheld
 *   - Schedule 8, study and training support loans components:
 *     https://www.ato.gov.au/tax-rates-and-codes/schedule-8-statement-of-formulas-for-calculating-study-and-training-support-loans-components
 *   - Schedule 15, working holiday makers:
 *     https://www.ato.gov.au/tax-rates-and-codes/schedule-15-tax-table-for-working-holiday-makers
 * See calculateWithholding and scheduleOneWithholding below.
 *
 * Before 1 July 2026: the FY2025-26 calculation kept as it was (calculatePAYGTax and the annualised variants),
 * which annualises the gross pay to find the bracket and divides back.
 *
 * Bracket boundaries use inclusive lower bounds matching the previous bracket's
 * upper limit so that `(income - bracket.min) * rate` never produces negative
 * values.  E.g. the 16 % bracket starts at $18 200 (the tax-free threshold),
 * not $18 201.
 */

interface TaxBracket {
  min: number;
  max: number;
  rate: number;
  base: number; // cumulative tax at bottom of bracket
}

// FY2025-26 resident tax brackets (annual)
// Source: https://www.ato.gov.au/tax-rates-and-codes/tax-rates-australian-residents
const TAX_BRACKETS: TaxBracket[] = [
  { min: 0,       max: 18_200,    rate: 0,    base: 0 },
  { min: 18_200,  max: 45_000,    rate: 0.16, base: 0 },
  { min: 45_000,  max: 135_000,   rate: 0.30, base: 4_288 },
  { min: 135_000, max: 190_000,   rate: 0.37, base: 31_288 },
  { min: 190_000, max: Infinity,  rate: 0.45, base: 51_638 },
];

/**
 * Calculate annual tax for a given annual taxable income.
 */
export function calculateAnnualTax(annualIncome: number): number {
  if (annualIncome <= 0) return 0;

  for (const bracket of TAX_BRACKETS) {
    if (annualIncome <= bracket.max) {
      return bracket.base + (annualIncome - bracket.min) * bracket.rate;
    }
  }

  // Shouldn't reach here but handle max bracket
  const last = TAX_BRACKETS[TAX_BRACKETS.length - 1];
  return last.base + (annualIncome - last.min) * last.rate;
}

/**
 * Calculate Medicare Levy for an annual income.
 *
 * FY2025-26 (single, no dependants): 2 % of taxable income above the upper
 * threshold. Below the low-income threshold ($26,000) the levy is nil; between
 * $26,000 and $32,500 it shades in at 10 % of the amount over $26,000 (this meets
 * the 2 % line exactly at $32,500 = 26,000 / 0.8). Review thresholds each FY.
 */
function calculateMedicareLevy(annualIncome: number): number {
  const LOWER = 26_000;
  const UPPER = 32_500; // = LOWER / 0.8, where 10% shade-in equals the full 2%
  if (annualIncome <= LOWER) return 0;
  if (annualIncome < UPPER) return (annualIncome - LOWER) * 0.10;
  return annualIncome * 0.02;
}

/**
 * Calculate PAYG tax for a pay period.
 * @param grossPay - Gross pay for the period
 * @param periodsPerYear - Number of pay periods per year (26 for fortnightly, 52 for weekly, 12 for monthly)
 * @returns Tax amount for the period
 */
export function calculatePAYGTax(grossPay: number, periodsPerYear: number = 26): number {
  if (grossPay <= 0) return 0;

  const annualised = grossPay * periodsPerYear;
  const annualTax = calculateAnnualTax(annualised);
  const periodTax = annualTax / periodsPerYear;

  const medicareLevyAnnual = calculateMedicareLevy(annualised);
  const medicareLevy = medicareLevyAnnual / periodsPerYear;

  return Math.round((periodTax + medicareLevy) * 100) / 100;
}

/**
 * Get the effective tax rate for display purposes.
 */
export function getEffectiveTaxRate(grossPay: number, periodsPerYear: number = 26): number {
  if (grossPay <= 0) return 0;
  const tax = calculatePAYGTax(grossPay, periodsPerYear);
  return Math.round((tax / grossPay) * 10000) / 100; // percentage with 2 decimals
}

// ── Withholding from the worker's tax file number declaration ─────────────────────────────────
// The resident calculator above assumes a resident claiming the tax-free threshold. The TFN
// declaration says otherwise for some workers; these are the FY2025-26 variants. Like the calculator
// above they annualise the period's pay — an approximation of the ATO schedules, not the formula
// coefficients themselves.

export type TfnStatus = "provided" | "applied" | "under_18" | "pensioner" | "not_provided";
export type Residency = "resident" | "foreign" | "working_holiday";
export interface TaxDeclaration {
  tfn_status: TfnStatus;
  residency: Residency;
  claims_tax_free_threshold: boolean;
  has_study_loan: boolean;
  declared_at: string;
  /** When the TFN was first declared as applied-for (carried across re-declarations). */
  tfn_applied_at?: string | null;
}
export interface Withholding {
  tax: number;
  /** Which tables were applied, recorded on the pay run entry ("ATO_SCHEDULES_2026-27" or "PAYG_FY2025-26"). */
  method: string;
  /** Plain words for the pay run and pay slip ("resident · tax-free threshold · study loan"). */
  basis: string;
  /** Set when payroll should look at this worker's tax before paying (not a pay block). */
  warning: string | null;
  /** Set when the app's own tables may be out of date for the pay date: a note for the whole run, not the worker. */
  tablesNotice?: string | null;
}

/** The run-level notice when a pay date is past the last income year whose schedules are in the app. */
export const STALE_TABLES_NOTICE = "the ATO's 2027-28 withholding schedules are not in the app yet: the 2026-27 schedules were used";

/** ATO: a TFN applied for has 28 days before the no-TFN rate applies. */
export const TFN_APPLIED_GRACE_DAYS = 28;
/** No TFN quoted: top marginal rate plus Medicare levy (residents), top rate (foreign residents). */
const NO_TFN_RATE: Record<Residency, number> = { resident: 0.47, foreign: 0.45, working_holiday: 0.45 };

const FOREIGN: TaxBracket[] = [
  { min: 0, max: 135_000, rate: 0.30, base: 0 },
  { min: 135_000, max: 190_000, rate: 0.37, base: 40_500 },
  { min: 190_000, max: Infinity, rate: 0.45, base: 60_850 },
];
const WORKING_HOLIDAY: TaxBracket[] = [
  { min: 0, max: 45_000, rate: 0.15, base: 0 },
  { min: 45_000, max: 135_000, rate: 0.30, base: 6_750 },
  { min: 135_000, max: 190_000, rate: 0.37, base: 33_750 },
  { min: 190_000, max: Infinity, rate: 0.45, base: 54_100 },
];
const fromBrackets = (b: TaxBracket[], income: number) => {
  if (income <= 0) return 0;
  const br = b.find((x) => income <= x.max) ?? b[b.length - 1];
  return br.base + (income - br.min) * br.rate;
};

/** FY2025-26 HELP / VSL / SFSS / SSL / TSL repayment: 15% of income over $67,000, then $8,700 + 17% over $125,000. */
export function studyLoanRepayment(annualIncome: number): number {
  if (annualIncome <= 67_000) return 0;
  if (annualIncome <= 125_000) return (annualIncome - 67_000) * 0.15;
  return 8_700 + (annualIncome - 125_000) * 0.17;
}

/**
 * The amount to withhold from one pay, from the worker's TFN declaration.
 * @param asOf when the pay is worked out (in practice the pay date): from 1 July 2026 the ATO's 2026-27
 *             schedules apply, before it the FY2025-26 calculation.
 * @param opts.ytdGross a working holiday maker's payments from this employer earlier in the income year
 *             (Schedule 15 sets their rate by it; 0 when not given).
 */
export function calculateWithholding(grossPay: number, periodsPerYear: number, decl: TaxDeclaration | null, asOf: Date = new Date(),
  opts: { ytdGross?: number } = {}): Withholding {
  if (asOf.getTime() >= Date.parse(`${FY2026_START}T00:00:00+10:00`)) return withholding2026(grossPay, periodsPerYear, decl, asOf, opts.ytdGross ?? 0);
  return withholding2025(grossPay, periodsPerYear, decl, asOf);
}

/** FY2025-26 (pay worked out before 1 July 2026): kept as it was. */
function withholding2025(grossPay: number, periodsPerYear: number, decl: TaxDeclaration | null, asOf: Date): Withholding {
  const r2 = (n: number) => Math.round(n * 100) / 100;
  if (!decl) {
    // No declaration on file: withhold as before (resident, threshold) and say so. Whether to move
    // these workers to the no-TFN rate is an owner decision — it would change every existing worker.
    return { tax: calculatePAYGTax(grossPay, periodsPerYear), basis: "no TFN declaration on file — resident rates with the tax-free threshold assumed", warning: "no TFN declaration on file", method: M2025 };
  }
  if (grossPay <= 0) return { tax: 0, basis: basisOf(decl), warning: null, method: M2025 };

  const appliedDays = (asOf.getTime() - new Date(decl.tfn_applied_at ?? decl.declared_at).getTime()) / 86_400_000;
  const noTfn = decl.tfn_status === "not_provided" || (decl.tfn_status === "applied" && appliedDays > TFN_APPLIED_GRACE_DAYS);
  if (noTfn) {
    return {
      tax: r2(grossPay * NO_TFN_RATE[decl.residency]),
      basis: `no TFN quoted — ${Math.round(NO_TFN_RATE[decl.residency] * 100)}% flat`,
      warning: decl.tfn_status === "applied" ? `TFN applied for more than ${TFN_APPLIED_GRACE_DAYS} days ago and still not provided` : "worker declined to quote a TFN",
      method: M2025,
    };
  }

  const annual = grossPay * periodsPerYear;
  let annualTax: number;
  if (decl.residency === "foreign") annualTax = fromBrackets(FOREIGN, annual);
  else if (decl.residency === "working_holiday") annualTax = fromBrackets(WORKING_HOLIDAY, annual);
  else if (decl.claims_tax_free_threshold) return withLoan(calculatePAYGTax(grossPay, periodsPerYear));
  // Resident, threshold claimed with another employer: every dollar here is above the threshold.
  else annualTax = calculateAnnualTax(annual + 18_200) + annual * 0.02;

  return withLoan(r2(annualTax / periodsPerYear));

  function withLoan(periodTax: number): Withholding {
    const loan = decl!.has_study_loan ? r2(studyLoanRepayment(annual) / periodsPerYear) : 0;
    return { tax: r2(periodTax + loan), basis: basisOf(decl!), warning: null, method: M2025 };
  }
}

// ── From 1 July 2026: the ATO's statements of formulas (2026-27) ──────────────────────────────────────
// Weekly formulas y = a*x - b, where x is the weekly earnings in whole dollars plus 99 cents; each band applies
// while x is less than its limit. Fortnightly, monthly and quarterly pay go through the weekly equivalent and
// back, rounding where the schedule says. Coefficients: Schedule 1 (scales 1-3; scale 4 is the no-TFN rate),
// Schedule 8 (the study and training support loans component), Schedule 15 (working holiday makers).

const FY2026_START = "2026-07-01";
/** The schedules here are for 2026-27. From this date the ATO's 2027-28 schedules apply, and the pay run is warned. */
const FY2027_START = "2027-07-01";
const M2025 = "PAYG_FY2025-26";
const M2026 = "ATO_SCHEDULES_2026-27";
type Band = readonly [limit: number, a: number, b: number];
/** Schedule 1, scale 1: the tax-free threshold not claimed. */
const S1_SCALE1: readonly Band[] = [[188, 0.15, 0.15], [371, 0.2084, 11.0185], [515, 0.179, 0.1066], [932, 0.3227, 74.1674],
  [2246, 0.32, 71.6508], [3303, 0.39, 228.8816], [Infinity, 0.47, 493.1893]];
/** Schedule 1, scale 2: the tax-free threshold claimed (nil below $362 a week). */
const S1_SCALE2: readonly Band[] = [[362, 0, 0], [538, 0.15, 54.3462], [673, 0.25, 108.2135], [721, 0.17, 54.3473], [865, 0.179, 60.8377],
  [1282, 0.3227, 185.1935], [2596, 0.32, 181.7319], [3653, 0.39, 363.4627], [Infinity, 0.47, 655.7704]];
/** Schedule 1, scale 3: foreign residents. */
const S1_SCALE3: readonly Band[] = [[2596, 0.3, 0.3], [3653, 0.37, 181.7308], [Infinity, 0.45, 474.0385]];
/** Schedule 8 component: the tax-free threshold claimed, or a foreign resident. */
const S8_TFT: readonly Band[] = [[1337, 0, 0], [2494, 0.15, 200.5615], [3577, 0.17, 250.4527], [Infinity, 0.1, 0]];
/** Schedule 8 component: the tax-free threshold not claimed. */
const S8_NO_TFT: readonly Band[] = [[987, 0, 0], [2144, 0.15, 148.0615], [2727, 0.17, 190.9527], [Infinity, 0.1, 0]];
/** Schedule 1, scale 4 (no TFN): a flat rate on the earnings, cents ignored in both. */
const NO_TFN_2026: Record<Residency, number> = { resident: 0.47, foreign: 0.45, working_holiday: 0.45 };

export type PayFrequency = "weekly" | "fortnightly" | "monthly" | "quarterly";
export function payFrequency(periodsPerYear: number): PayFrequency | null {
  return periodsPerYear === 52 ? "weekly" : periodsPerYear === 26 ? "fortnightly" : periodsPerYear === 12 ? "monthly" : periodsPerYear === 4 ? "quarterly" : null;
}
/** To the nearest dollar, 50 cents up, straight from the unrounded value (the schedules' rule). */
const nearestDollar = (v: number) => Math.floor(v + 0.5 + 1e-9);

/** The weekly equivalent of a period's earnings, as x: whole dollars plus 99 cents (Schedule 1). */
export function weeklyEarnings(earnings: number, f: PayFrequency): number {
  const cents = Math.round(earnings * 100);
  const weeklyCents = f === "weekly" ? cents
    : f === "fortnightly" ? cents / 2
      : f === "monthly" ? ((cents % 100 === 33 ? cents + 1 : cents) * 3) / 13
        : cents / 13;
  return Math.floor(weeklyCents / 100) + 0.99;
}
function weeklyAmount(x: number, bands: readonly Band[]): number {
  const [, a, b] = bands.find(([limit]) => x < limit) ?? bands[bands.length - 1];
  return Math.max(0, nearestDollar(a * x - b));
}
function periodAmount(weekly: number, f: PayFrequency): number {
  return f === "weekly" ? weekly : f === "fortnightly" ? weekly * 2 : f === "monthly" ? nearestDollar((weekly * 13) / 3) : weekly * 13;
}
/** Schedule 1: the amount to withhold from one pay (whole dollars), before tax offsets and Medicare levy adjustments. */
export function scheduleOneWithholding(earnings: number, f: PayFrequency, scale: 1 | 2 | 3): number {
  if (!(earnings > 0)) return 0;
  return periodAmount(weeklyAmount(weeklyEarnings(earnings, f), scale === 1 ? S1_SCALE1 : scale === 2 ? S1_SCALE2 : S1_SCALE3), f);
}
/** Schedule 8: the study and training support loans component of one pay (whole dollars). */
export function studyLoanComponent(earnings: number, f: PayFrequency, taxFreeThresholdOrForeign: boolean): number {
  if (!(earnings > 0)) return 0;
  return periodAmount(weeklyAmount(weeklyEarnings(earnings, f), taxFreeThresholdOrForeign ? S8_TFT : S8_NO_TFT), f);
}
/** Schedule 15: a working holiday maker's withholding, by this employer's payments to them earlier in the income
 *  year (assumes an employer registered for the working holiday maker rates). */
export function workingHolidayWithholding(earnings: number, ytdBefore: number, tfnProvided: boolean): number {
  const x = Math.floor(Math.max(0, earnings));
  // the schedule's columns are in whole dollars; to the cent first, since a sum of pays in floating point can fall just
  // short of a whole dollar (17 pays totalling exactly $45,001 add up to 45000.99999999999)
  const ytd = Math.floor(Math.round(Math.max(0, ytdBefore) * 100) / 100);
  const a = !tfnProvided ? 0.45 : ytd < 45001 ? 0.15 : ytd <= 135000 ? 0.3 : ytd <= 190000 ? 0.37 : 0.45;
  // At the top rate (and with no TFN) cents are ignored in the result; otherwise the nearest dollar.
  return a === 0.45 ? Math.floor(a * x + 1e-9) : nearestDollar(a * x);
}

function withholding2026(grossPay: number, periodsPerYear: number, decl: TaxDeclaration | null, asOf: Date, ytdGross: number): Withholding {
  const w = withholding2026Core(grossPay, periodsPerYear, decl, asOf, ytdGross);
  if (asOf.getTime() < Date.parse(`${FY2027_START}T00:00:00+10:00`)) return w;
  return { ...w, tablesNotice: STALE_TABLES_NOTICE };
}

function withholding2026Core(grossPay: number, periodsPerYear: number, decl: TaxDeclaration | null, asOf: Date, ytdGross: number): Omit<Withholding, "method"> & { method: string } {
  const f = payFrequency(periodsPerYear);
  if (!f) throw new Error(`PAYG withholding: pay frequency of ${periodsPerYear} pays a year is not in the ATO schedules (weekly, fortnightly, monthly or quarterly)`);
  if (!decl) {
    return { tax: scheduleOneWithholding(grossPay, f, 2), basis: "no TFN declaration on file — resident rates with the tax-free threshold assumed", warning: "no TFN declaration on file", method: M2026 };
  }
  if (!(grossPay > 0)) return { tax: 0, basis: basisOf(decl), warning: null, method: M2026 };
  const appliedDays = (asOf.getTime() - new Date(decl.tfn_applied_at ?? decl.declared_at).getTime()) / 86_400_000;
  const noTfn = decl.tfn_status === "not_provided" || (decl.tfn_status === "applied" && appliedDays > TFN_APPLIED_GRACE_DAYS);
  if (noTfn) {
    const rate = NO_TFN_2026[decl.residency];
    return {
      tax: decl.residency === "working_holiday" ? workingHolidayWithholding(grossPay, ytdGross, false) : Math.floor(Math.floor(grossPay) * rate + 1e-9),
      basis: `no TFN quoted — ${Math.round(rate * 100)}% flat`,
      warning: decl.tfn_status === "applied" ? `TFN applied for more than ${TFN_APPLIED_GRACE_DAYS} days ago and still not provided` : "worker declined to quote a TFN",
      method: M2026,
    };
  }
  if (decl.residency === "working_holiday") {
    // Working holiday makers cannot have a study and training support loan debt (Schedule 15).
    return { tax: workingHolidayWithholding(grossPay, ytdGross, true), basis: basisOf(decl), warning: null, method: M2026 };
  }
  const scale = decl.residency === "foreign" ? 3 : decl.claims_tax_free_threshold ? 2 : 1;
  const loan = decl.has_study_loan ? studyLoanComponent(grossPay, f, decl.residency === "foreign" || decl.claims_tax_free_threshold) : 0;
  return { tax: scheduleOneWithholding(grossPay, f, scale) + loan, basis: basisOf(decl), warning: null, method: M2026 };
}

function basisOf(d: TaxDeclaration): string {
  return [
    d.residency === "resident" ? "resident" : d.residency === "foreign" ? "foreign resident" : "working holiday maker",
    d.residency === "resident" ? (d.claims_tax_free_threshold ? "tax-free threshold" : "no tax-free threshold") : null,
    d.has_study_loan ? "study loan" : null,
    d.tfn_status === "applied" ? "TFN applied for" : null,
  ].filter(Boolean).join(" · ");
}

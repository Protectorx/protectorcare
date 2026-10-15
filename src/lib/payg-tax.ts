/**
 * Australian PAYG Tax Calculator — FY2025-26 Tax Tables
 * Based on ATO marginal tax rates for residents.
 * Annualises the gross pay to determine bracket, then de-annualises.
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
  /** Plain words for the pay run and pay slip ("resident · tax-free threshold · study loan"). */
  basis: string;
  /** Set when payroll should look at this worker's tax before paying (not a pay block). */
  warning: string | null;
}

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

export function calculateWithholding(grossPay: number, periodsPerYear: number, decl: TaxDeclaration | null, asOf: Date = new Date()): Withholding {
  const r2 = (n: number) => Math.round(n * 100) / 100;
  if (!decl) {
    // No declaration on file: withhold as before (resident, threshold) and say so. Whether to move
    // these workers to the no-TFN rate is an owner decision — it would change every existing worker.
    return { tax: calculatePAYGTax(grossPay, periodsPerYear), basis: "no TFN declaration on file — resident rates with the tax-free threshold assumed", warning: "no TFN declaration on file" };
  }
  if (grossPay <= 0) return { tax: 0, basis: basisOf(decl), warning: null };

  const appliedDays = (asOf.getTime() - new Date(decl.tfn_applied_at ?? decl.declared_at).getTime()) / 86_400_000;
  const noTfn = decl.tfn_status === "not_provided" || (decl.tfn_status === "applied" && appliedDays > TFN_APPLIED_GRACE_DAYS);
  if (noTfn) {
    return {
      tax: r2(grossPay * NO_TFN_RATE[decl.residency]),
      basis: `no TFN quoted — ${Math.round(NO_TFN_RATE[decl.residency] * 100)}% flat`,
      warning: decl.tfn_status === "applied" ? `TFN applied for more than ${TFN_APPLIED_GRACE_DAYS} days ago and still not provided` : "worker declined to quote a TFN",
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
    return { tax: r2(periodTax + loan), basis: basisOf(decl!), warning: null };
  }
}

function basisOf(d: TaxDeclaration): string {
  return [
    d.residency === "resident" ? "resident" : d.residency === "foreign" ? "foreign resident" : "working holiday maker",
    d.residency === "resident" ? (d.claims_tax_free_threshold ? "tax-free threshold" : "no tax-free threshold") : null,
    d.has_study_loan ? "study loan" : null,
    d.tfn_status === "applied" ? "TFN applied for" : null,
  ].filter(Boolean).join(" · ");
}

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
 * FY2025-26: 2 % of taxable income.  Low-income threshold is $26 000 —
 * incomes below this are exempt.  There is a 10 % shade-in between $26 000
 * and $32 500, but for V1 we use the hard threshold.
 *
 * TODO (V1.1): Implement the 10 % shade-in phase between $26 000 – $32 500.
 */
function calculateMedicareLevy(annualIncome: number): number {
  if (annualIncome <= 26_000) return 0;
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

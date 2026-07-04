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

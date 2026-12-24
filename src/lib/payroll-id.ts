// A worker's ID in the payroll system (employees.external_id): the Employee external ID in Employment Hero
// (KeyPay), or the Employee Card ID in MYOB Business. The payroll export (payroll-export.ts) matches hours to people
// by it and refuses a file when it is missing or would break the file, so the worker profile checks it the same way
// before saving. The Xero entry sheet does not use it.
/** A value a spreadsheet would run as a formula. The payroll export refuses such values too (payroll-export.ts). */
export const FORMULA_START = /^[=+\-@]/;

/** MYOB Business limits the Employee Card ID to 15 characters (payroll-export.ts, MYOB timesheet import). */
export const MYOB_CARD_ID_MAX = 15;
/** A generous bound for any system's ID, so a pasted paragraph is not saved as an ID. */
export const PAYROLL_ID_MAX = 50;

export interface PayrollIdCheck {
  /** What is saved: trimmed, or null when blank. */
  value: string | null;
  /** Why it cannot be saved (the export would refuse it). */
  error: string | null;
  /** Saved, but one system will not take it. */
  warning: string | null;
}

export function checkPayrollId(input: string): PayrollIdCheck {
  const value = input.trim();
  if (!value) return { value: null, error: null, warning: null };
  if (/[\t\r\n]/.test(value)) {
    return { value, error: "The payroll ID can't contain a tab or line break.", warning: null };
  }
  if (FORMULA_START.test(value)) {
    return { value, error: `The payroll ID can't start with ${value[0]}: spreadsheets read that as a formula, so the export refuses it.`, warning: null };
  }
  if (value.length > PAYROLL_ID_MAX) {
    return { value, error: `Keep the payroll ID to ${PAYROLL_ID_MAX} characters or fewer.`, warning: null };
  }
  const warning = value.length > MYOB_CARD_ID_MAX
    ? `MYOB Employee Card IDs are at most ${MYOB_CARD_ID_MAX} characters, so a MYOB export will refuse this one. Employment Hero takes it.`
    : null;
  return { value, error: null, warning };
}

/** Plain words for the database's refusal when another worker of the organisation already has the ID. */
export function payrollIdSaveError(message: string, value: string | null): string {
  if (/idx_employees_tenant_external_id/.test(message)) {
    return `Another worker in your organisation already has payroll ID "${value ?? ""}" (it may be an archived worker). Each worker needs their own.`;
  }
  return message;
}

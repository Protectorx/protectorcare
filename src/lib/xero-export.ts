// Xero export — builds a Xero "Sales Invoices" import CSV from platform invoices. This is the
// no-credentials MVP: the operator downloads the CSV and imports it via Xero (Business → Invoices →
// Import), which matches/creates contacts by name. Pure + unit-tested; the DB fetch lives in the UI.
//
// STAGED: two things must be reconciled to the operator's Xero org before a real import —
//  1. AccountCode must be a real code in their Xero chart of accounts (default "200" = Xero's stock
//     Sales account; operator overrides).
//  2. Date format: Xero's precise-format import expects the org's regional format; we emit AU
//     dd/mm/yyyy. The operator confirms the format in Xero's import wizard.
// Fail-closed: invoices missing a required field (contact/number/date/due date) or with no lines are
// SKIPPED and reported in `warnings`, never guessed.

export interface XeroExportLine {
  description: string | null;
  sortOrder?: number | null;        // the line's place on its invoice (the pay-run bills' accounts go by it)
  quantity: number | null;
  unitAmount: number | null;        // unit_price
  gstTreatment?: string | null;     // platform gst_treatment (free text)
  accountCode?: string | null;      // per-line override; else opts.defaultAccountCode
}

export interface XeroExportInvoice {
  invoiceNumber: string | null;
  contactName: string | null;
  invoiceDate: string | null;       // YYYY-MM-DD (issued_date)
  dueDate: string | null;           // YYYY-MM-DD
  reference?: string | null;
  /** What the invoice was made from (invoices.source_type): the pay run's bills are named by it. */
  sourceType?: string | null;
  lines: XeroExportLine[];
}

export interface XeroExportOptions {
  defaultAccountCode?: string;      // Xero sales account code; default "200"
  defaultTaxType?: string;          // fallback when a line's gst_treatment doesn't map
}

export interface XeroExportResult {
  csv: string;
  invoicesExported: number;
  invoicesSkipped: number;
  lineCount: number;
  warnings: string[];
}

// Xero AU tax types. NDIS supports are predominantly GST-free, so that's the safe fallback.
const TAX_MAP: Record<string, string> = {
  gstfree: "GST Free Income",
  gstfreeincome: "GST Free Income",
  free: "GST Free Income",
  exempt: "GST Free Income",
  exemptoutput: "GST Free Income",
  gst: "GST on Income",
  gstonincome: "GST on Income",
  taxable: "GST on Income",
  standard: "GST on Income",
  output: "GST on Income",
  basexcluded: "BAS Excluded",
  excluded: "BAS Excluded",
  none: "BAS Excluded",
};

// Xero AU tax types for bills (purchases). Wages, PAYG and super are outside GST: BAS Excluded.
const BILL_TAX_MAP: Record<string, string> = {
  gstfree: "GST Free Expenses",
  free: "GST Free Expenses",
  exempt: "GST Free Expenses",
  gst: "GST on Expenses",
  taxable: "GST on Expenses",
  standard: "GST on Expenses",
  input: "GST on Expenses",
  outofscope: "BAS Excluded",
  basexcluded: "BAS Excluded",
  excluded: "BAS Excluded",
  none: "BAS Excluded",
};

/** Map a platform gst_treatment string to a Xero AU TaxType. `mapped=false` means the fallback was used. */
export function xeroTaxType(gst: string | null | undefined, fallback: string, map: Record<string, string> = TAX_MAP): { taxType: string; mapped: boolean } {
  if (!gst || !String(gst).trim()) return { taxType: fallback, mapped: false };
  const key = String(gst).toLowerCase().replace(/[^a-z]/g, "");
  if (map[key]) return { taxType: map[key], mapped: true };
  return { taxType: fallback, mapped: false };
}

/** A bill is not a sale: a vendor bill, or a plan manager's payable to a provider, goes to Xero as a bill (Business →
 *  Bills to pay → Import), never in the sales file. */
export function isVendorBill(invoiceType: string | null | undefined): boolean {
  return invoiceType === "vendor_bill" || invoiceType === "payable";
}

// The pay run's bills (booked by the server when a run is approved, Q54) carry no contact: the accounting sync would
// push one with a contact as a sales invoice. In the bills file they are made out to these payees.
export const PAYROLL_BILL_CONTACTS: Record<string, string> = {
  payroll: "Employees (net wages)",
  payroll_tax: "Australian Taxation Office",
  payroll_super: "Superannuation funds",
};
// Xero AU's standard chart: 477 Wages and Salaries, 478 Superannuation (the operator confirms them against their own).
export const XERO_WAGES_ACCOUNT = "477";
export const XERO_SUPER_ACCOUNT = "478";

/** The account of a pay-run bill's line: the net wages, the PAYG withheld and the salary sacrifice are wages (their
 *  sum is the gross); the super guarantee is super; anything else (travel reimbursements) the default expense account. */
export function payrollBillAccount(sourceType: string | null | undefined, sortOrder: number | null | undefined): string | null {
  if (sourceType === "payroll") return sortOrder === 1 ? XERO_WAGES_ACCOUNT : null;
  if (sourceType === "payroll_tax") return XERO_WAGES_ACCOUNT;
  if (sourceType === "payroll_super") return sortOrder === 2 ? XERO_WAGES_ACCOUNT : XERO_SUPER_ACCOUNT;
  return null;
}

/** YYYY-MM-DD (or ISO) → dd/mm/yyyy. Returns "" for empty/invalid. */
export function toAuDate(iso: string | null | undefined): string {
  if (!iso) return "";
  const [y, m, d] = String(iso).split("T")[0].split("-");
  if (!y || !m || !d) return "";
  return `${d.padStart(2, "0")}/${m.padStart(2, "0")}/${y}`;
}

const esc = (v: unknown): string => {
  const s = v == null ? "" : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

const HEADER = [
  "*ContactName", "*InvoiceNumber", "Reference", "*InvoiceDate", "*DueDate",
  "*Description", "*Quantity", "*UnitAmount", "*AccountCode", "*TaxType",
];

/** Build the Xero Sales Invoices import CSV. One row per line item (Xero repeats header fields). */
export function buildXeroInvoiceCsv(invoices: XeroExportInvoice[], opts: XeroExportOptions = {}): XeroExportResult {
  const defaultAccountCode = opts.defaultAccountCode ?? "200";
  const fallbackTax = opts.defaultTaxType ?? "GST Free Income";
  const warnings: string[] = [];
  const rows: string[] = [HEADER.join(",")];
  let exported = 0, skipped = 0, lineCount = 0;
  const unmappedGst = new Set<string>();

  for (const inv of invoices) {
    const missing: string[] = [];
    if (!inv.contactName || !inv.contactName.trim()) missing.push("contact");
    if (!inv.invoiceNumber || !inv.invoiceNumber.trim()) missing.push("invoice number");
    if (!inv.invoiceDate) missing.push("invoice date");
    if (!inv.dueDate) missing.push("due date");
    const lines = (inv.lines ?? []).filter((l) => (Number(l.quantity) || 0) !== 0 || (Number(l.unitAmount) || 0) !== 0);
    if (!lines.length) missing.push("line items");
    if (missing.length) {
      skipped++;
      warnings.push(`Invoice ${inv.invoiceNumber || "(no number)"} skipped — missing ${missing.join(", ")}.`);
      continue;
    }
    exported++;
    for (const l of lines) {
      const { taxType, mapped } = xeroTaxType(l.gstTreatment, fallbackTax);
      if (!mapped && l.gstTreatment) unmappedGst.add(String(l.gstTreatment));
      rows.push([
        esc(inv.contactName!.trim()), esc(inv.invoiceNumber!.trim()), esc(inv.reference ?? ""),
        esc(toAuDate(inv.invoiceDate)), esc(toAuDate(inv.dueDate)),
        esc(l.description ?? ""), esc(Number(l.quantity) || 0), esc(Number(l.unitAmount) || 0),
        esc(l.accountCode ?? defaultAccountCode), esc(taxType),
      ].join(","));
      lineCount++;
    }
  }

  if (unmappedGst.size) warnings.push(`Unmapped GST treatment(s) defaulted to "${fallbackTax}": ${[...unmappedGst].join(", ")}. Confirm the Xero tax type before import.`);
  warnings.push(`AccountCode "${defaultAccountCode}" and AU date format (dd/mm/yyyy) must match your Xero org — confirm in the import wizard.`);

  return { csv: rows.join("\n"), invoicesExported: exported, invoicesSkipped: skipped, lineCount, warnings };
}

export interface XeroBillExportOptions {
  defaultAccountCode?: string;      // Xero expense account code; default "429" (General Expenses)
  defaultTaxType?: string;          // fallback when a line's gst_treatment doesn't map; default "GST Free Expenses"
}

/** Build the Xero bills import CSV (the same columns as the sales file) from vendor bills. The pay run's bills are made
 *  out to their payees (PAYROLL_BILL_CONTACTS) and their lines go to the wages and super accounts. Fail-closed as the
 *  sales file is. */
export function buildXeroBillCsv(bills: XeroExportInvoice[], opts: XeroBillExportOptions = {}): XeroExportResult {
  const defaultAccountCode = opts.defaultAccountCode ?? "429";
  const fallbackTax = opts.defaultTaxType ?? "GST Free Expenses";
  const warnings: string[] = [];
  const rows: string[] = [HEADER.join(",")];
  let exported = 0, skipped = 0, lineCount = 0, payroll = 0;
  const unmappedGst = new Set<string>();

  for (const bill of bills) {
    const payee = bill.sourceType ? PAYROLL_BILL_CONTACTS[bill.sourceType] : undefined;
    const contact = bill.contactName && bill.contactName.trim() ? bill.contactName.trim() : (payee ?? null);
    const missing: string[] = [];
    if (!contact) missing.push("contact");
    if (!bill.invoiceNumber || !bill.invoiceNumber.trim()) missing.push("bill number");
    if (!bill.invoiceDate) missing.push("bill date");
    if (!bill.dueDate) missing.push("due date");
    const lines = (bill.lines ?? []).filter((l) => (Number(l.quantity) || 0) !== 0 || (Number(l.unitAmount) || 0) !== 0);
    if (!lines.length) missing.push("line items");
    if (missing.length) {
      skipped++;
      warnings.push(`Bill ${bill.invoiceNumber || "(no number)"} skipped — missing ${missing.join(", ")}.`);
      continue;
    }
    exported++;
    if (payee) payroll++;
    for (const l of lines) {
      const { taxType, mapped } = xeroTaxType(l.gstTreatment, fallbackTax, BILL_TAX_MAP);
      if (!mapped && l.gstTreatment) unmappedGst.add(String(l.gstTreatment));
      const account = l.accountCode ?? (payee ? payrollBillAccount(bill.sourceType, l.sortOrder) : null) ?? defaultAccountCode;
      rows.push([
        esc(contact), esc(bill.invoiceNumber!.trim()), esc(bill.reference ?? ""),
        esc(toAuDate(bill.invoiceDate)), esc(toAuDate(bill.dueDate)),
        esc(l.description ?? ""), esc(Number(l.quantity) || 0), esc(Number(l.unitAmount) || 0),
        esc(account), esc(taxType),
      ].join(","));
      lineCount++;
    }
  }

  if (unmappedGst.size) warnings.push(`Unmapped GST treatment(s) defaulted to "${fallbackTax}": ${[...unmappedGst].join(", ")}. Confirm the Xero tax type before import.`);
  if (payroll) warnings.push(`Pay-run bills are made out to ${Object.values(PAYROLL_BILL_CONTACTS).join(", ")}, with accounts ${XERO_WAGES_ACCOUNT} (Wages and Salaries) and ${XERO_SUPER_ACCOUNT} (Superannuation): confirm them against your Xero chart.`);
  warnings.push(`AccountCode "${defaultAccountCode}" and AU date format (dd/mm/yyyy) must match your Xero org — import this file as bills (Business → Bills to pay → Import), not as sales invoices.`);

  return { csv: rows.join("\n"), invoicesExported: exported, invoicesSkipped: skipped, lineCount, warnings };
}

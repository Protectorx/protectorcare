// A bill is not a sale (Q64): a vendor bill, or a plan manager's payable to a provider, is never pushed to the accounting
// system as a sales invoice (pushInvoice creates one), nor is its status pulled back from one. The Finance page exports
// bills to Xero in a file of their own. Kept in step with isVendorBill in src/lib/xero-export.ts.
export const BILL_INVOICE_TYPES = ["vendor_bill", "payable"] as const;

export function isBillInvoiceType(t: string | null | undefined): boolean {
  return (BILL_INVOICE_TYPES as readonly string[]).includes(String(t ?? ""));
}

/** PostgREST's list form, for .not("invoice_type", "in", BILL_INVOICE_TYPES_FILTER). */
export const BILL_INVOICE_TYPES_FILTER = `(${BILL_INVOICE_TYPES.join(",")})`;

/** Why the sync leaves bills out, for its summary. */
export const BILLS_LEFT_OUT_REASON =
  "bills are not sales invoices: they are not pushed as such; export them from Finance (Export to Xero writes a bills file)";

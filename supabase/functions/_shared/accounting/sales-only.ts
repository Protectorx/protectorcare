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

// A credit note (Q73) is not a sales invoice either: pushInvoice would book the customer's credit as a
// sale. The sync pushes it through each adapter's pushCreditNote instead (a Xero ACCRECCREDIT, a
// QuickBooks credit memo, a MYOB negative service sale), and pulls no status back onto one. Local credit
// note lines carry negative amounts (the Support at Home statement generator stores the negative total).
export const CREDIT_NOTE_INVOICE_TYPES = ["credit_note"] as const;

export function isCreditNoteInvoiceType(t: string | null | undefined): boolean {
  return (CREDIT_NOTE_INVOICE_TYPES as readonly string[]).includes(String(t ?? ""));
}

/** PostgREST's list form of every type pushInvoice must never see: bills and credit notes. */
export const NON_SALE_INVOICE_TYPES_FILTER = `(${[...BILL_INVOICE_TYPES, ...CREDIT_NOTE_INVOICE_TYPES].join(",")})`;

/** Why the summary lists credit notes that already have an external id. */
export const creditNotesSyncedNote = (provider: string) =>
  `credit notes already in ${provider}: any synced before credit notes were pushed as provider credit notes were booked there as sales invoices — void and rebook those in ${provider}`;

/** Credit notes whose external_id was set before this instant were pushed by the pre-fix code, as sales
 *  invoices; the sync lists them for the owner (with creditNotesSyncedNote) to void and rebook in the
 *  provider. Set to the build date: the fix reaches the deployed function only after merge and deploy, so
 *  every pushCreditNote push lands after this cut-off and can never be listed. Trade-off: a credit note
 *  pushed (as a sale, by the still-live old code) between this instant and the deploy is not listed, and
 *  a listed row whose updated_at is later bumped (a pull status change or an edit) drops off — both false
 *  negatives, never a false positive on a correctly-booked credit. */
export const CREDIT_NOTE_SALES_PUSH_CUTOFF = "2026-12-28T00:00:00+11:00";

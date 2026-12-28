// Q73: a credit note is not pushed to the accounting provider as a sales invoice. It goes through each
// adapter's pushCreditNote (a Xero ACCRECCREDIT, a QuickBooks credit memo, a MYOB negative service sale),
// no status is pulled back onto one, and the summary lists credit notes already in the provider (those
// synced before this fix were booked there as sales invoices).
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  CREDIT_NOTE_INVOICE_TYPES,
  CREDIT_NOTE_SALES_PUSH_CUTOFF,
  NON_SALE_INVOICE_TYPES_FILTER,
  creditNotesSyncedNote,
  isCreditNoteInvoiceType,
} from "../../supabase/functions/_shared/accounting/sales-only";

const sync = readFileSync(resolve(__dirname, "../../supabase/functions/accounting/sync.ts"), "utf8");
const section = (from: string, to: string) => sync.slice(sync.indexOf(from), sync.indexOf(to));

describe("accounting sync: credit notes are not sales invoices", () => {
  it("tells a credit note from a sale", () => {
    expect(CREDIT_NOTE_INVOICE_TYPES).toEqual(["credit_note"]);
    expect(NON_SALE_INVOICE_TYPES_FILTER).toBe("(vendor_bill,payable,credit_note)");
    expect(isCreditNoteInvoiceType("credit_note")).toBe(true);
    expect(isCreditNoteInvoiceType("invoice")).toBe(false);
    expect(isCreditNoteInvoiceType(null)).toBe(false);
  });

  it("routes credit notes to pushCreditNote, sales invoices to pushInvoice", () => {
    const push = section("// ── PUSH ── unsynced local invoices", "// ── PUSH (subcontractor)");
    // the sales-invoice query no longer sees credit notes
    expect(push).toContain('.not("invoice_type", "in", NON_SALE_INVOICE_TYPES_FILTER)');
    // a credit note is pushed as a provider credit, a sale as a sales invoice
    expect(push).toContain("const creditNote = isCreditNoteInvoiceType(inv.invoice_type);");
    expect(push).toMatch(/creditNote\s*\?\s*await adapter\.pushCreditNote[\s\S]*:\s*await adapter\.pushInvoice/);
  });

  it("lists credit notes already in the provider, for the owner", () => {
    const push = section("// ── PUSH ── unsynced local invoices", "// ── PUSH (subcontractor)");
    expect(push).toContain('.eq("invoice_type", "credit_note")');
    expect(push).toContain('.eq("external_provider", adapter.provider)');
    expect(push).toContain('.not("external_id", "is", null)');
    expect(push).toContain('.lt("updated_at", CREDIT_NOTE_SALES_PUSH_CUTOFF)');
    expect(CREDIT_NOTE_SALES_PUSH_CUTOFF).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(sync).toContain("creditNotesSynced: (syncedCreditNotes ?? []).map((i) => i.invoice_number)");
    expect(sync).toContain("creditNotesSyncedNote: creditNotesSyncedNote(adapter.provider)");
    expect(creditNotesSyncedNote("Xero")).toContain("sales invoices");
  });

  it("pulls no status back onto a credit note", () => {
    const pull = section("// ── PULL ──", "const summary");
    expect(pull).toContain('.not("invoice_type", "in", NON_SALE_INVOICE_TYPES_FILTER)');
  });
});

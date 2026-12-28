// Q64: the accounting sync never pushes a bill (a vendor bill, or a plan manager's payable) as a sales invoice, and
// never pulls a status back onto one; its summary says how many it left out.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { BILL_INVOICE_TYPES, BILL_INVOICE_TYPES_FILTER, isBillInvoiceType } from "../../supabase/functions/_shared/accounting/sales-only";

const sync = readFileSync(resolve(__dirname, "../../supabase/functions/accounting/sync.ts"), "utf8");
const section = (from: string, to: string) => sync.slice(sync.indexOf(from), sync.indexOf(to));

describe("accounting sync: bills are not sales invoices", () => {
  it("tells a bill from a sale", () => {
    expect(BILL_INVOICE_TYPES).toEqual(["vendor_bill", "payable"]);
    expect(BILL_INVOICE_TYPES_FILTER).toBe("(vendor_bill,payable)");
    expect(isBillInvoiceType("vendor_bill")).toBe(true);
    expect(isBillInvoiceType("payable")).toBe(true);
    expect(isBillInvoiceType("invoice")).toBe(false);
    expect(isBillInvoiceType(null)).toBe(false);
  });

  it("leaves bills out of the push, twice over, and counts them", () => {
    const push = section("// ── PUSH ── unsynced local invoices", "// ── PUSH (subcontractor)");
    expect(push).toContain('.not("invoice_type", "in", NON_SALE_INVOICE_TYPES_FILTER)');
    expect(push).toMatch(/if \(isBillInvoiceType\(inv\.invoice_type\)\) continue;[\s\S]*adapter\.pushInvoice/);
    expect(push).toContain('.in("invoice_type", [...BILL_INVOICE_TYPES])');
    expect(sync).toContain("billsLeftOut: billsLeftOut ?? 0");
  });

  it("pulls no status back onto a bill", () => {
    const pull = section("// ── PULL ──", "const summary");
    expect(pull).toContain('.not("invoice_type", "in", NON_SALE_INVOICE_TYPES_FILTER)');
  });
});

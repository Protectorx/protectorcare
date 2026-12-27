import { describe, it, expect } from "vitest";
import { buildXeroInvoiceCsv, buildXeroBillCsv, isVendorBill, payrollBillAccount, xeroTaxType, toAuDate, type XeroExportInvoice } from "@/lib/xero-export";

describe("xeroTaxType", () => {
  it("maps common NDIS/GST treatments to Xero AU tax types", () => {
    expect(xeroTaxType("gst_free", "GST Free Income")).toEqual({ taxType: "GST Free Income", mapped: true });
    expect(xeroTaxType("GST Free", "x")).toEqual({ taxType: "GST Free Income", mapped: true });
    expect(xeroTaxType("taxable", "x")).toEqual({ taxType: "GST on Income", mapped: true });
    expect(xeroTaxType("bas_excluded", "x")).toEqual({ taxType: "BAS Excluded", mapped: true });
  });
  it("falls back (mapped=false) for unknown or empty treatments", () => {
    expect(xeroTaxType("weird", "GST Free Income")).toEqual({ taxType: "GST Free Income", mapped: false });
    expect(xeroTaxType(null, "GST Free Income")).toEqual({ taxType: "GST Free Income", mapped: false });
    expect(xeroTaxType("", "BAS Excluded")).toEqual({ taxType: "BAS Excluded", mapped: false });
  });
});

describe("toAuDate", () => {
  it("converts YYYY-MM-DD / ISO to dd/mm/yyyy", () => {
    expect(toAuDate("2026-07-04")).toBe("04/07/2026");
    expect(toAuDate("2026-12-31T09:00:00Z")).toBe("31/12/2026");
  });
  it("returns empty for missing/invalid", () => {
    expect(toAuDate(null)).toBe("");
    expect(toAuDate("nope")).toBe("");
  });
});

const goodInvoice: XeroExportInvoice = {
  invoiceNumber: "INV-1001", contactName: "Pat Participant", invoiceDate: "2026-07-01", dueDate: "2026-07-15",
  reference: "Plan 43000123",
  lines: [
    { description: "Assistance with self-care", quantity: 2, unitAmount: 66.78, gstTreatment: "gst_free" },
    { description: "Travel", quantity: 10, unitAmount: 1.02, gstTreatment: "gst_free" },
  ],
};

describe("buildXeroInvoiceCsv", () => {
  it("emits the Xero header + one row per line item with header fields repeated", () => {
    const r = buildXeroInvoiceCsv([goodInvoice], { defaultAccountCode: "200" });
    const lines = r.csv.split("\n");
    expect(lines[0]).toBe("*ContactName,*InvoiceNumber,Reference,*InvoiceDate,*DueDate,*Description,*Quantity,*UnitAmount,*AccountCode,*TaxType");
    expect(r.invoicesExported).toBe(1);
    expect(r.lineCount).toBe(2);
    expect(lines).toHaveLength(1 + 2);
    expect(lines[1]).toBe("Pat Participant,INV-1001,Plan 43000123,01/07/2026,15/07/2026,Assistance with self-care,2,66.78,200,GST Free Income");
  });

  it("uses the default account code and per-line override", () => {
    const r = buildXeroInvoiceCsv([{ ...goodInvoice, lines: [{ description: "X", quantity: 1, unitAmount: 5, gstTreatment: "gst_free", accountCode: "220" }] }], { defaultAccountCode: "200" });
    expect(r.csv).toContain(",220,GST Free Income");
  });

  it("fail-closed: skips invoices missing required fields and reports why", () => {
    const r = buildXeroInvoiceCsv([
      { ...goodInvoice, contactName: null },
      { ...goodInvoice, invoiceNumber: "INV-2", dueDate: null },
      { ...goodInvoice, invoiceNumber: "INV-3", lines: [] },
    ]);
    expect(r.invoicesExported).toBe(0);
    expect(r.invoicesSkipped).toBe(3);
    expect(r.warnings.some((w) => w.includes("missing contact"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("INV-2") && w.includes("due date"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("INV-3") && w.includes("line items"))).toBe(true);
  });

  it("warns when a GST treatment can't be mapped (defaulted), listing the value", () => {
    const r = buildXeroInvoiceCsv([{ ...goodInvoice, lines: [{ description: "Y", quantity: 1, unitAmount: 5, gstTreatment: "mystery" }] }], { defaultTaxType: "GST Free Income" });
    expect(r.csv).toContain(",GST Free Income");
    expect(r.warnings.some((w) => w.includes("mystery"))).toBe(true);
  });

  it("escapes commas in contact/description", () => {
    const r = buildXeroInvoiceCsv([{ ...goodInvoice, contactName: "Participant, Pat", lines: [{ description: "Meals, delivered", quantity: 1, unitAmount: 9, gstTreatment: "gst_free" }] }]);
    expect(r.csv).toContain('"Participant, Pat"');
    expect(r.csv).toContain('"Meals, delivered"');
  });
});

describe("buildXeroBillCsv (Q54: vendor bills go to Xero as bills, never as sales invoices)", () => {
  const run = (sourceType: string, number: string, lines: Array<[number, number]>): XeroExportInvoice => ({
    invoiceNumber: number, contactName: null, invoiceDate: "2026-12-28", dueDate: "2027-01-06", sourceType,
    lines: lines.map(([sortOrder, amount]) => ({ description: `line ${sortOrder}`, quantity: 1, unitAmount: amount, gstTreatment: "out_of_scope", sortOrder })),
  });

  it("makes the pay run's bills out to their payees, outside GST, on the wages and super accounts", () => {
    const r = buildXeroBillCsv([
      run("payroll", "WAGE-0004", [[1, 440.91], [2, 25.5]]),
      run("payroll_tax", "TAX-0001", [[1, 14]]),
      run("payroll_super", "SUPER-0005", [[1, 60.66], [2, 50.55]]),
    ]);
    const rows = r.csv.split("\n").slice(1).map((x) => x.split(","));
    expect(r.invoicesExported).toBe(3);
    expect(r.invoicesSkipped).toBe(0);
    expect(rows.map((x) => [x[0], x[1], x[7], x[8], x[9]])).toEqual([
      ["Employees (net wages)", "WAGE-0004", "440.91", "477", "BAS Excluded"],
      ["Employees (net wages)", "WAGE-0004", "25.5", "429", "BAS Excluded"],
      ["Australian Taxation Office", "TAX-0001", "14", "477", "BAS Excluded"],
      ["Superannuation funds", "SUPER-0005", "60.66", "478", "BAS Excluded"],
      ["Superannuation funds", "SUPER-0005", "50.55", "477", "BAS Excluded"],
    ]);
    // the wages account takes the gross (net wages + PAYG + sacrifice), the super account the guarantee
    const by = (acct: string) => rows.filter((x) => x[8] === acct).reduce((s, x) => s + Number(x[7]), 0);
    expect(by("477")).toBeCloseTo(505.46, 2);
    expect(by("478")).toBeCloseTo(60.66, 2);
    expect(r.warnings.some((w) => w.includes("import this file as bills"))).toBe(true);
  });

  it("keeps a bill's own contact and the default expense account; skips a bill with no contact or no lines", () => {
    const r = buildXeroBillCsv([
      { invoiceNumber: "BILL-1", contactName: "Office Supplies Pty Ltd", invoiceDate: "2026-12-01", dueDate: "2026-12-31", sourceType: "expense",
        lines: [{ description: "Paper", quantity: 2, unitAmount: 11, gstTreatment: "taxable" }] },
      { invoiceNumber: "BILL-2", contactName: null, invoiceDate: "2026-12-01", dueDate: "2026-12-31", sourceType: "expense",
        lines: [{ description: "x", quantity: 1, unitAmount: 1 }] },
      run("payroll", "WAGE-0009", []),
    ]);
    expect(r.invoicesExported).toBe(1);
    expect(r.csv.split("\n")[1].split(",")).toEqual(["Office Supplies Pty Ltd", "BILL-1", "", "01/12/2026", "31/12/2026", "Paper", "2", "11", "429", "GST on Expenses"]);
    expect(r.warnings).toContain("Bill BILL-2 skipped — missing contact.");
    expect(r.warnings).toContain("Bill WAGE-0009 skipped — missing line items.");
  });

  it("tells a vendor bill from a sales invoice, and maps the pay-run lines' accounts", () => {
    expect(isVendorBill("vendor_bill")).toBe(true);
    expect(isVendorBill("payable")).toBe(true);
    expect(isVendorBill("invoice")).toBe(false);
    expect(isVendorBill(null)).toBe(false);
    expect(payrollBillAccount("payroll", 1)).toBe("477");
    expect(payrollBillAccount("payroll", 2)).toBeNull();
    expect(payrollBillAccount("payroll_tax", 1)).toBe("477");
    expect(payrollBillAccount("payroll_super", 1)).toBe("478");
    expect(payrollBillAccount("payroll_super", 2)).toBe("477");
    expect(payrollBillAccount("expense", 1)).toBeNull();
  });
});

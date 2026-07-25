import { describe, it, expect } from "vitest";
import { buildXeroInvoiceCsv, xeroTaxType, toAuDate, type XeroExportInvoice } from "@/lib/xero-export";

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

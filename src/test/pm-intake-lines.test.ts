import { describe, it, expect } from "vitest";
import {
  checkEntry, claimLinesFromInvoice, entryLinesFrom, extractedSummary, fundsTag, lineProblems, toLinePayload, type EntryLine,
} from "@/lib/pm-intake-lines";

const line = (p: Partial<EntryLine>): EntryLine => ({ description: "", support_item_number: "", service_date: "2026-08-12", quantity: "", unit_price: "", ...p });

describe("intake entry lines", () => {
  it("starts from the lines read off the document, or one blank line — never the whole total on one unit", () => {
    const read = entryLinesFrom([
      { description: "Community access", support_item_number: "04_104_0125_6_1", service_date: "2026-08-12", quantity: 3, unit_price: 67.56, price_cap: 67.56 },
      { description: null, support_item_number: null, service_date: null, quantity: 6.4, unit_price: 0.99, price_cap: null },
    ], { item: null, date: "2026-08-13" });
    expect(read[0]).toEqual({ description: "Community access", support_item_number: "04_104_0125_6_1", service_date: "2026-08-12", quantity: "3", unit_price: "67.56" });
    expect(read[1]).toMatchObject({ support_item_number: "", service_date: "2026-08-13", quantity: "6.4" });
    expect(entryLinesFrom([], { item: "01_011_0107_1_1", date: "2026-08-13" })).toEqual([
      { description: "", support_item_number: "01_011_0107_1_1", service_date: "2026-08-13", quantity: "", unit_price: "" },
    ]);
  });

  it("needs a date (not in the future), a quantity and a price on every line; the item may be blank", () => {
    expect(lineProblems(line({ quantity: "3", unit_price: "67.56" }), "2026-09-29")).toEqual([]);
    expect(lineProblems(line({ service_date: "", quantity: "0", unit_price: "" }), "2026-09-29")).toEqual(["service date", "quantity", "unit price"]);
    expect(lineProblems(line({ service_date: "2026-10-01", quantity: "1", unit_price: "0" }), "2026-09-29")).toEqual(["service date is in the future"]);
  });

  it("the lines must add up to the invoice before GST", () => {
    const lines = [line({ quantity: "3", unit_price: "67.56" }), line({ quantity: "6.4", unit_price: "0.99" })];
    expect(checkEntry(lines, "209.02", "0", "2026-09-29")).toEqual({ linesTotal: 209.02, exGst: 209.02, matches: true, incomplete: [] });
    const off = checkEntry(lines, "229.92", "10", "2026-09-29");
    expect(off.matches).toBe(false);
    expect(off.exGst).toBe(219.92);
    expect(checkEntry([line({})], "10", "0", "2026-09-29").incomplete).toEqual([0]);
    expect(toLinePayload([line({ support_item_number: " 04_104_0125_6_1 ", quantity: "3", unit_price: "67.56" })])).toEqual([
      { description: null, support_item_number: "04_104_0125_6_1", service_date: "2026-08-12", quantity: 3, unit_price: 67.56 },
    ]);
  });

  it("summarises the read lines with the price-cap check, as the design's intake card does", () => {
    expect(extractedSummary([
      { description: null, support_item_number: "04_104_0125_6_1", service_date: "2026-08-12", quantity: 3, unit_price: 67.56, price_cap: 67.56 },
      { description: null, support_item_number: "15_056_0128_1_3", service_date: "2026-08-12", quantity: 1, unit_price: 210, price_cap: 193.99 },
      { description: null, support_item_number: null, service_date: null, quantity: null, unit_price: 5, price_cap: null },
    ])).toBe("04_104_0125_6_1 × 3 @ $67.56 ✓ within cap · 15_056_0128_1_3 × 1 @ $210.00 ✗ over cap $193.99 · no item @ $5.00 · 1 line to confirm");
    expect(extractedSummary([])).toBeNull();
  });
});

describe("claim lines from the invoice", () => {
  it("hourly items claim hours, others a quantity; the service date is the delivery day", () => {
    expect(claimLinesFromInvoice([
      { line_id: "a", description: null, support_item_number: "04_104_0125_6_1", service_date: "2026-08-12", quantity: 3, unit_price: 67.56, unit: "H" },
      { line_id: "b", description: null, support_item_number: "04_590_0125_6_1", service_date: null, quantity: 6.4, unit_price: 0.99, unit: "E" },
    ], "2026-09-29")).toEqual([
      { support_item_number: "04_104_0125_6_1", delivered_from: "2026-08-12", delivered_to: "2026-08-12", hours: 3, quantity: null, unit_price: 67.56, geography: "national", gst_code: "P2", provider_registered: false },
      { support_item_number: "04_590_0125_6_1", delivered_from: "2026-09-29", delivered_to: "2026-09-29", hours: null, quantity: 6.4, unit_price: 0.99, geography: "national", gst_code: "P2", provider_registered: false },
    ]);
    // A line the provider charged GST on is not claimed as GST-free.
    expect(claimLinesFromInvoice([
      { line_id: "c", description: null, support_item_number: "05_221_0103_1_1", service_date: "2026-08-12", quantity: 1, unit_price: 100, unit: "E", tax_rate: 10 },
    ], "2026-09-29")[0].gst_code).toBe("P1");
  });
});

describe("plan funds tag", () => {
  it("says when no budgets are loaded, when funds cover the invoice, and when they fall short", () => {
    expect(fundsTag(undefined)).toBeNull();
    expect(fundsTag({ invoice_id: "i", invoice_total: 100, live_categories: 0, remaining: null })).toEqual({ label: "No plan budgets loaded", tone: "outline" });
    expect(fundsTag({ invoice_id: "i", invoice_total: 100, live_categories: 2, remaining: 900 })?.tone).toBe("neutral");
    expect(fundsTag({ invoice_id: "i", invoice_total: 100, live_categories: 1, remaining: 40 })).toEqual({ label: "Plan funds short — $40.00 left across budgets", tone: "accent" });
  });
});

describe("coordinator sign-off tag", () => {
  it("shows released, partly released and not yet released; nothing for invoices without shifts", async () => {
    const { releaseTag } = await import("@/lib/pm-intake-lines");
    expect(releaseTag(undefined)).toBeNull();
    expect(releaseTag({ invoice_id: "i", shifts: 1, released: 1, last_released_at: null })).toEqual({ label: "Coordinator released ✓", tone: "neutral" });
    expect(releaseTag({ invoice_id: "i", shifts: 3, released: 1, last_released_at: null })?.label).toBe("Coordinator released 1 of 3 shifts");
    expect(releaseTag({ invoice_id: "i", shifts: 2, released: 0, last_released_at: null })?.label).toBe("Not yet released by the coordinator");
  });
});

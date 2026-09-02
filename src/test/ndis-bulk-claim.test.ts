import { describe, it, expect } from "vitest";
import {
  validateClaimRow,
  validateBatch,
  generateBulkCsv,
  parsePaymentOutcomes,
  parseDdMmYyyy,
  NDIA_BULK_COLUMNS,
  MAX_BULK_ROWS,
  type NdisClaimRow,
  type PriceGuideMap,
} from "@/lib/ndis-bulk-claim";

// Minimal current-effective price guide (loaded from ndis_price_guide in prod).
const priceGuide: PriceGuideMap = new Map([
  ["01_011_0107_1_1", { priceNational: 67.56, priceRemote: 94.58, priceVeryRemote: 101.34, unit: "H" }],
  ["04_104_0125_6_1", { priceNational: 100.0, priceRemote: null, priceVeryRemote: null, unit: "H" }],
]);

function baseRow(overrides: Partial<NdisClaimRow> = {}): NdisClaimRow {
  return {
    registrationNumber: "4050001234",
    ndisNumber: "430000001",
    supportsDeliveredFrom: "01/07/2026",
    supportsDeliveredTo: "01/07/2026",
    supportNumber: "01_011_0107_1_1",
    claimReference: "CLM-0001",
    quantity: 2,
    hours: 2,
    unitPrice: 67.56,
    gstCode: "P2",
    claimType: "",
    ...overrides,
  };
}

describe("parseDdMmYyyy", () => {
  it("accepts a real DD/MM/YYYY date", () => {
    expect(parseDdMmYyyy("29/02/2024")).toBeInstanceOf(Date); // leap year
  });
  it("rejects an impossible date", () => {
    expect(parseDdMmYyyy("31/02/2026")).toBeNull();
    expect(parseDdMmYyyy("2026-07-01")).toBeNull(); // wrong format
    expect(parseDdMmYyyy("1/7/2026")).toBeNull();    // not zero-padded
  });
});

describe("validateClaimRow", () => {
  it("passes a valid row at exactly the cap", () => {
    const r = validateClaimRow(baseRow({ unitPrice: 67.56 }), priceGuide);
    expect(r.valid).toBe(true);
    expect(r.errors).toHaveLength(0);
  });

  it("rejects UnitPrice over the national cap", () => {
    const r = validateClaimRow(baseRow({ unitPrice: 70.0 }), priceGuide);
    expect(r.valid).toBe(false);
    expect(r.errors.some((e) => e.field === "UnitPrice")).toBe(true);
  });

  it("allows a higher price when the region cap is remote", () => {
    const r = validateClaimRow(baseRow({ unitPrice: 94.58, region: "remote" }), priceGuide);
    expect(r.valid).toBe(true);
  });

  it("rejects an unknown SupportNumber (bad code)", () => {
    const r = validateClaimRow(baseRow({ supportNumber: "99_999_9999_9_9" }), priceGuide);
    expect(r.valid).toBe(false);
    expect(r.errors.some((e) => e.field === "SupportNumber")).toBe(true);
  });

  it("rejects an invalid GSTCode (bad code)", () => {
    const r = validateClaimRow(baseRow({ gstCode: "P9" }), priceGuide);
    expect(r.valid).toBe(false);
    expect(r.errors.some((e) => e.field === "GSTCode")).toBe(true);
  });

  it("requires CancellationReason when ClaimType is CANC", () => {
    const missing = validateClaimRow(baseRow({ claimType: "CANC" }), priceGuide);
    expect(missing.valid).toBe(false);
    expect(missing.errors.some((e) => e.field === "CancellationReason")).toBe(true);

    const ok = validateClaimRow(baseRow({ claimType: "CANC", cancellationReason: "NSDH" }), priceGuide);
    expect(ok.valid).toBe(true);
  });

  it("rejects a non-9-digit NDISNumber", () => {
    expect(validateClaimRow(baseRow({ ndisNumber: "12345" }), priceGuide).valid).toBe(false);
    expect(validateClaimRow(baseRow({ ndisNumber: "4300000012" }), priceGuide).valid).toBe(false);
    expect(validateClaimRow(baseRow({ ndisNumber: "43000000X" }), priceGuide).valid).toBe(false);
  });

  it("rejects bad date format and From-after-To", () => {
    expect(validateClaimRow(baseRow({ supportsDeliveredFrom: "2026-07-01" }), priceGuide).valid).toBe(false);
    const order = validateClaimRow(baseRow({ supportsDeliveredFrom: "02/07/2026", supportsDeliveredTo: "01/07/2026" }), priceGuide);
    expect(order.errors.some((e) => e.field === "SupportsDeliveredTo")).toBe(true);
  });

  it("rejects when neither Quantity nor Hours is positive", () => {
    const r = validateClaimRow(baseRow({ quantity: 0, hours: 0 }), priceGuide);
    expect(r.valid).toBe(false);
    expect(r.errors.some((e) => e.field === "Quantity")).toBe(true);
  });

  it("accumulates multiple errors per row (no silent drop)", () => {
    const r = validateClaimRow(
      baseRow({ ndisNumber: "1", gstCode: "ZZ", unitPrice: 999, supportNumber: "nope" }),
      priceGuide,
    );
    expect(r.valid).toBe(false);
    expect(r.errors.length).toBeGreaterThanOrEqual(3);
  });
});

describe("validateBatch", () => {
  it("reports valid/invalid counts and the 5000-row cap", () => {
    const rows = [baseRow(), baseRow({ claimReference: "CLM-2", gstCode: "P9" })];
    const res = validateBatch(rows, priceGuide);
    expect(res.validCount).toBe(1);
    expect(res.invalidCount).toBe(1);
    expect(res.overRowLimit).toBe(false);
    expect(MAX_BULK_ROWS).toBe(5000);
  });
});

describe("generateBulkCsv", () => {
  it("emits the exact NDIA header order", () => {
    const csv = generateBulkCsv([baseRow()]);
    const header = csv.split("\r\n")[0];
    expect(header).toBe(NDIA_BULK_COLUMNS.join(","));
  });

  it("emits one row per claim line with fields in column order", () => {
    const csv = generateBulkCsv([baseRow({ claimReference: "CLM-A" }), baseRow({ claimReference: "CLM-B" })]);
    const lines = csv.split("\r\n");
    expect(lines).toHaveLength(3); // header + 2
    expect(lines[1].split(",")[5]).toBe("CLM-A"); // ClaimReference is column 6
    expect(lines[2].split(",")[5]).toBe("CLM-B");
  });

  // BPR format law: Hours is HHH:MM, never a decimal — 7.5 h exports as 7:30.
  it("exports Hours as HHH:MM, not a decimal", () => {
    const csv = generateBulkCsv([baseRow({ hours: 7.5 })]);
    expect(csv.split("\r\n")[1].split(",")[7]).toBe("7:30"); // Hours is column 8
  });

  it("leaves Hours blank for per-occurrence lines with no hours", () => {
    const csv = generateBulkCsv([baseRow({ hours: null })]);
    expect(csv.split("\r\n")[1].split(",")[7]).toBe("");
  });

  it("escapes fields containing commas/quotes", () => {
    const csv = generateBulkCsv([baseRow({ cancellationReason: 'Sick, on "advice"' })]);
    expect(csv).toContain('"Sick, on ""advice"""');
  });
});

describe("parsePaymentOutcomes (reconciliation)", () => {
  it("maps paid and rejected outcomes back onto ClaimReference", () => {
    const outcomes = parsePaymentOutcomes([
      { ClaimReference: "CLM-0001", Status: "Paid", "Paid Amount": "135.12" },
      { ClaimReference: "CLM-0002", Status: "Rejected", "Reject Code": "E123", "Reject Reason": "No booking" },
    ]);
    expect(outcomes).toHaveLength(2);
    const paid = outcomes.find((o) => o.claimReference === "CLM-0001")!;
    expect(paid.paymentStatus).toBe("paid");
    expect(paid.paymentAmount).toBeCloseTo(135.12);
    const rej = outcomes.find((o) => o.claimReference === "CLM-0002")!;
    expect(rej.paymentStatus).toBe("rejected");
    expect(rej.rejectCode).toBe("E123");
  });

  it("skips rows without a claim reference", () => {
    expect(parsePaymentOutcomes([{ Status: "Paid" }])).toHaveLength(0);
  });
});

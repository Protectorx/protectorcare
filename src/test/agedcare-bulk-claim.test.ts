import { describe, it, expect } from "vitest";
import {
  parseDdMmYyyy,
  validateSahClaimRow,
  validateBatch,
  generateSahClaimCsv,
  parseSahPaymentOutcomes,
  SAH_CLAIM_COLUMNS,
  MAX_BULK_ROWS,
  type SahClaimRow,
  type SahCapMap,
} from "@/lib/agedcare-bulk-claim";

// Loaded Support at Home price caps (mirrors sah_price_guide → SahCapMap, keyed by lowercased code).
const caps: SahCapMap = new Map([
  ["pc001", { priceCap: 70, unit: "hour" }],
  ["cn002", { priceCap: 120, unit: "hour" }],
]);

// A valid claim line at exactly the cap: 2h × $70 = $140, no participant contribution.
function baseRow(overrides: Partial<SahClaimRow> = {}): SahClaimRow {
  return {
    claimReference: "SAH-0001",
    agedCareId: "AC1234567",
    participantName: "Pat Participant",
    serviceCode: "PC001",
    serviceCategory: "everyday_living",
    serviceDateFrom: "01/07/2026",
    serviceDateTo: "01/07/2026",
    quantity: 2,
    unit: "hour",
    unitPrice: 70,
    participantContribution: 0,
    subsidyAmount: 140,
    total: 140,
    ...overrides,
  };
}

describe("parseDdMmYyyy", () => {
  it("accepts a real DD/MM/YYYY date", () => {
    expect(parseDdMmYyyy("29/02/2024")).toBeInstanceOf(Date); // leap year
  });
  it("rejects impossible or wrongly-formatted dates", () => {
    expect(parseDdMmYyyy("31/02/2026")).toBeNull();
    expect(parseDdMmYyyy("2026-07-01")).toBeNull(); // wrong format
    expect(parseDdMmYyyy("1/7/2026")).toBeNull();   // not zero-padded
  });
});

describe("validateSahClaimRow", () => {
  it("passes a valid row at exactly the cap", () => {
    const r = validateSahClaimRow(baseRow(), caps);
    expect(r.valid).toBe(true);
    expect(r.errors).toHaveLength(0);
  });

  it("rejects UnitPrice over the SaH cap", () => {
    const r = validateSahClaimRow(baseRow({ unitPrice: 75, total: 150, subsidyAmount: 150 }), caps);
    expect(r.valid).toBe(false);
    expect(r.errors.some((e) => e.field === "UnitPrice")).toBe(true);
  });

  it("FAIL-CLOSED: rejects a service with no loaded price cap", () => {
    const r = validateSahClaimRow(baseRow({ serviceCode: "UNKNOWN" }), caps);
    expect(r.valid).toBe(false);
    expect(r.errors.some((e) => e.field === "ServiceCode")).toBe(true);
  });

  it("rejects an empty caps map for any service (nothing loaded)", () => {
    const r = validateSahClaimRow(baseRow(), new Map());
    expect(r.valid).toBe(false);
    expect(r.errors.some((e) => e.field === "ServiceCode")).toBe(true);
  });

  it("rejects bad date format and From-after-To", () => {
    expect(validateSahClaimRow(baseRow({ serviceDateFrom: "2026-07-01" }), caps).valid).toBe(false);
    const order = validateSahClaimRow(baseRow({ serviceDateFrom: "02/07/2026", serviceDateTo: "01/07/2026" }), caps);
    expect(order.valid).toBe(false);
    expect(order.errors.some((e) => e.field === "ServiceDeliveredTo")).toBe(true);
  });

  it("rejects a non-positive Quantity", () => {
    const r = validateSahClaimRow(baseRow({ quantity: 0 }), caps);
    expect(r.valid).toBe(false);
    expect(r.errors.some((e) => e.field === "Quantity")).toBe(true);
  });

  it("rejects a non-positive UnitPrice", () => {
    const r = validateSahClaimRow(baseRow({ unitPrice: 0 }), caps);
    expect(r.valid).toBe(false);
    expect(r.errors.some((e) => e.field === "UnitPrice")).toBe(true);
  });

  it("rejects a negative ParticipantContribution", () => {
    const r = validateSahClaimRow(baseRow({ participantContribution: -5 }), caps);
    expect(r.valid).toBe(false);
    expect(r.errors.some((e) => e.field === "ParticipantContribution")).toBe(true);
  });

  it("enforces SubsidyClaimed = Total − ParticipantContribution", () => {
    // total 140, contribution 40 → subsidy should be 100; here it is wrongly 140.
    const bad = validateSahClaimRow(baseRow({ participantContribution: 40, subsidyAmount: 140 }), caps);
    expect(bad.valid).toBe(false);
    expect(bad.errors.some((e) => e.field === "SubsidyClaimed")).toBe(true);
    const ok = validateSahClaimRow(baseRow({ participantContribution: 40, subsidyAmount: 100 }), caps);
    expect(ok.valid).toBe(true);
  });

  it("accumulates multiple errors per row (no silent drop)", () => {
    const r = validateSahClaimRow(
      baseRow({ serviceCode: "UNKNOWN", quantity: 0, serviceDateFrom: "bad", unitPrice: 0 }),
      caps,
    );
    expect(r.valid).toBe(false);
    expect(r.errors.length).toBeGreaterThanOrEqual(3);
  });
});

describe("validateBatch", () => {
  it("reports valid/invalid counts", () => {
    const rows = [baseRow(), baseRow({ claimReference: "SAH-2", serviceCode: "UNKNOWN" })];
    const res = validateBatch(rows, caps);
    expect(res.validCount).toBe(1);
    expect(res.invalidCount).toBe(1);
  });

  it("caps the batch at MAX_BULK_ROWS (5000)", () => {
    expect(MAX_BULK_ROWS).toBe(5000);
    const rows = Array.from({ length: 5001 }, (_, i) => baseRow({ claimReference: `SAH-${i}` }));
    const res = validateBatch(rows, caps);
    expect(res.validCount).toBe(0);
    expect(res.results[0].errors.some((e) => e.field === "batch")).toBe(true);
  });
});

describe("generateSahClaimCsv", () => {
  it("emits the exact draft header order", () => {
    const csv = generateSahClaimCsv([baseRow()]);
    expect(csv.split("\n")[0]).toBe(SAH_CLAIM_COLUMNS.join(","));
  });

  it("emits one row per claim line", () => {
    const csv = generateSahClaimCsv([baseRow({ claimReference: "SAH-A" }), baseRow({ claimReference: "SAH-B" })]);
    const lines = csv.split("\n");
    expect(lines).toHaveLength(3); // header + 2
    expect(lines[1].split(",")[0]).toBe("SAH-A"); // ClaimReference is column 1
    expect(lines[2].split(",")[0]).toBe("SAH-B");
  });

  it("escapes fields containing commas/quotes", () => {
    const csv = generateSahClaimCsv([baseRow({ serviceCategory: 'Care, "clinical"' })]);
    expect(csv).toContain('"Care, ""clinical"""');
  });
});

describe("parseSahPaymentOutcomes (reconciliation)", () => {
  it("maps paid and rejected outcomes back onto ClaimReference", () => {
    const outcomes = parseSahPaymentOutcomes([
      { ClaimReference: "SAH-0001", Status: "Paid", "Paid Amount": "140.00" },
      { ClaimReference: "SAH-0002", Status: "Rejected", "Reject Code": "E77", "Reject Reason": "Over budget" },
    ]);
    expect(outcomes).toHaveLength(2);
    const paid = outcomes.find((o) => o.claimReference === "SAH-0001")!;
    expect(paid.paymentStatus).toBe("paid");
    expect(paid.paidAmount).toBeCloseTo(140);
    const rej = outcomes.find((o) => o.claimReference === "SAH-0002")!;
    expect(rej.paymentStatus).toBe("rejected");
    expect(rej.rejectCode).toBe("E77");
  });

  it("infers rejected when only a reject code is present", () => {
    const [o] = parseSahPaymentOutcomes([{ ClaimReference: "SAH-9", "Reason Code": "E1" }]);
    expect(o.paymentStatus).toBe("rejected");
  });

  it("skips rows without a claim reference", () => {
    expect(parseSahPaymentOutcomes([{ Status: "Paid" }])).toHaveLength(0);
  });
});

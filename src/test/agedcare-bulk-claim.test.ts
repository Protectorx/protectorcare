import { describe, it, expect } from "vitest";
import {
  parseDdMmYyyy,
  validateSahClaimRow,
  validateBatch,
  generateSahClaimCsv,
  parseSahPaymentOutcomes,
  SAH_CLAIM_COLUMNS,
  MAX_BULK_ROWS,
  sahCheckFromRecheck,
  summariseSentContributionErrors,
  sahProblemMessage,
  type SahClaimRow,
  type SahCapMap,
  type SahServerCheck,
  type SahRecheckRow,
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

// The server's view of a line at its SERVICE DATE (sah_recheck_claims). Personal care delivered from
// 1 Oct 2026 is a Clinical support: the server says the contribution should be 0.
function check(overrides: Partial<SahServerCheck> = {}): SahServerCheck {
  return {
    priceCap: 70, contributionCategory: "everyday_living", expectedContribution: 0, contributionMismatch: false,
    categoryMismatch: false, problem: null, status: "draft", storedTotal: 140, storedContribution: 0, storedSubsidy: 140,
    ...overrides,
  };
}

describe("validateSahClaimRow with the server's service-date check", () => {
  it("passes when the server agrees with the stored contribution", () => {
    expect(validateSahClaimRow(baseRow(), caps, 0, check()).valid).toBe(true);
  });

  it("refuses a personal care line from 1 Oct 2026 still charging the Independence rate", () => {
    const row = baseRow({ serviceCategory: "independence", participantContribution: 9.8, subsidyAmount: 130.2 });
    const r = validateSahClaimRow(row, caps, 0, check({ contributionCategory: "clinical", expectedContribution: 0, contributionMismatch: true,
      categoryMismatch: true, storedContribution: 9.8, storedSubsidy: 130.2 }));
    expect(r.valid).toBe(false);
    const e = r.errors.find((x) => x.field === "ParticipantContribution");
    expect(e?.message).toContain("$0");
    expect(e?.message).toContain("clinical on the service date");
  });

  it("uses the cap in force on the service date, not today's cap map", () => {
    // Today's map says 70 (row at 70 passes against it), but the service date's cap was 65.
    const r = validateSahClaimRow(baseRow(), caps, 0, check({ priceCap: 65 }));
    expect(r.valid).toBe(false);
    expect(r.errors.some((x) => x.field === "UnitPrice" && x.message.includes("$65"))).toBe(true);
    // And the other way: today's map has no such service, the service date had a cap.
    const unknownToday = baseRow({ serviceCode: "OLD01" });
    expect(validateSahClaimRow(unknownToday, caps).valid).toBe(false);
    expect(validateSahClaimRow(unknownToday, caps, 0, check()).valid).toBe(true);
  });

  it("FAIL-CLOSED: no cap on the service date is refused even when today's map has one", () => {
    const r = validateSahClaimRow(baseRow(), caps, 0, check({ priceCap: null, problem: "no_price_cap" }));
    expect(r.valid).toBe(false);
    expect(r.errors.some((x) => x.field === "ServiceCode" && x.message.includes("on the service date"))).toBe(true);
  });

  it.each(["no_means_test_class", "no_contribution_rate", "unknown_category", "no_service_date", "category_changes_within_dates",
    "service_type_needed", "no_unit_price", "a_code_this_build_does_not_know"])(
    "refuses a line the server cannot price (%s), whatever contribution is stored", (problem) => {
      const r = validateSahClaimRow(baseRow(), caps, 0, check({ problem, expectedContribution: null }));
      expect(r.valid).toBe(false);
      expect(r.errors.some((x) => x.field === "ParticipantContribution" && x.message === sahProblemMessage(problem))).toBe(true);
    });

  it("refuses a stored contribution of null (never claimed as 0)", () => {
    const r = validateSahClaimRow(baseRow({ participantContribution: null }), caps, 0, check({ storedContribution: null }));
    expect(r.valid).toBe(false);
    expect(r.errors.some((x) => x.field === "ParticipantContribution")).toBe(true);
  });

  it("does not report a mismatch the server did not flag", () => {
    const r = validateSahClaimRow(baseRow(), caps, 0, check({ expectedContribution: 5, contributionMismatch: false }));
    expect(r.valid).toBe(true);
  });

  it("refuses a row whose figures differ from the server's copy (changed after the page loaded)", () => {
    // Another user repriced the claim to 0 / 140; this page still holds 11.20 / 128.80.
    const stale = baseRow({ participantContribution: 11.2, subsidyAmount: 128.8 });
    const r = validateSahClaimRow(stale, caps, 0, check({ storedContribution: 0, storedSubsidy: 140 }));
    expect(r.valid).toBe(false);
    expect(r.errors.some((x) => /changed since the page loaded/.test(x.message))).toBe(true);
    const t = validateSahClaimRow(baseRow(), caps, 0, check({ storedTotal: 150 }));
    expect(t.valid).toBe(false);
  });

  it("refuses a stored category that is not the category on the service date", () => {
    // A $0 draft for personal care that still says "independence" on a 1 Oct 2026 line.
    const r = validateSahClaimRow(baseRow({ serviceCategory: "independence" }), caps, 0,
      check({ contributionCategory: "clinical", categoryMismatch: true }));
    expect(r.valid).toBe(false);
    expect(r.errors.some((x) => x.field === "ServiceCategory" && x.message.includes("clinical"))).toBe(true);
  });
});

describe("validateBatch with checks", () => {
  it("refuses a row the server returned no check for (fail-closed)", () => {
    const { results, validCount } = validateBatch([baseRow({ claimReference: "A" }), baseRow({ claimReference: "B" })], caps, [check(), undefined]);
    expect(validCount).toBe(1);
    expect(results[1].valid).toBe(false);
    expect(results[1].errors[0].message).toMatch(/service date/);
  });
});

describe("sahCheckFromRecheck", () => {
  it("maps PostgREST's numeric strings and nulls", () => {
    const c = sahCheckFromRecheck({
      claim_id: "x", status: "draft", service_date: "2026-10-01", contribution_category: "clinical",
      price_cap: "80.00", stored_contribution: "11.20", expected_contribution: "0.00", contribution_mismatch: true, problem: null,
    });
    expect(c).toEqual({ priceCap: 80, contributionCategory: "clinical", expectedContribution: 0, contributionMismatch: true,
      categoryMismatch: false, problem: null, status: "draft", storedTotal: null, storedContribution: 11.2, storedSubsidy: null });
    const d = sahCheckFromRecheck({
      claim_id: "y", status: "draft", service_date: null, contribution_category: null,
      price_cap: null, stored_contribution: null, expected_contribution: null, contribution_mismatch: null, problem: "no_service_date",
    });
    expect(d.priceCap).toBeNull();
    expect(d.expectedContribution).toBeNull();
    expect(d.contributionMismatch).toBe(false);
  });
});

describe("summariseSentContributionErrors", () => {
  const rc = (o: Partial<SahRecheckRow>): SahRecheckRow => ({
    claim_id: "c", status: "submitted", service_date: "2026-10-01", contribution_category: "clinical", price_cap: 80,
    stored_contribution: 0, expected_contribution: 0, contribution_mismatch: false, problem: null, ...o,
  });
  it("counts and totals only sent claims that charged more than the service-date rules", () => {
    const s = summariseSentContributionErrors([
      rc({ stored_contribution: "11.20", expected_contribution: "0", contribution_mismatch: true }),              // overcharged 11.20
      rc({ status: "paid", stored_contribution: 5.6, expected_contribution: 0, contribution_mismatch: true }),    // overcharged 5.60
      rc({ status: "exported", stored_contribution: 0, expected_contribution: 25.2, contribution_mismatch: true }), // undercharged
      rc({ status: "draft", stored_contribution: 11.2, expected_contribution: 0, contribution_mismatch: true }),  // not sent: ignored
      rc({ stored_contribution: 3, expected_contribution: 3, contribution_mismatch: false }),                     // correct
      rc({ stored_contribution: 3, expected_contribution: null, contribution_mismatch: false, problem: "no_contribution_rate" }), // unchecked
      rc({ stored_contribution: 11.2, expected_contribution: null, contribution_mismatch: false, problem: "service_type_needed" }), // unchecked
      rc({ status: "draft", stored_contribution: 3, expected_contribution: null, problem: "service_type_needed" }),   // not sent: ignored
    ]);
    expect(s).toEqual({ overchargedCount: 2, overchargedTotal: 16.8, underchargedCount: 1, uncheckedCount: 2 });
  });
});

describe("generateSahClaimCsv with an unknown contribution", () => {
  it("writes an empty cell, never 0", () => {
    const csv = generateSahClaimCsv([baseRow({ participantContribution: null })]);
    const cells = csv.split("\n")[1].split(",");
    expect(cells[SAH_CLAIM_COLUMNS.indexOf("ParticipantContribution")]).toBe("");
  });
});

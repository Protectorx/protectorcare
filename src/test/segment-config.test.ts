import { describe, it, expect } from "vitest";
import {
  SEGMENTS,
  DEFAULT_SEGMENT,
  normalizeSegment,
  isSegment,
  segmentOf,
  terminologyFor,
  billingItemSourceFor,
  toBillingItem,
  looksLikeNdisItemNumber,
  resolveShiftBilling,
  shiftBillingCode,
  claimRouteFor,
  segmentConfig,
  type BillingItem,
} from "@/lib/segment-config";

const ndisItems: BillingItem[] = [
  { id: "01_011_0107_1_1", name: "Assistance With Self-Care Activities - Standard - Weekday Daytime", price: 67.56, unit: "H", category: "0107" },
  { id: "04_104_0125_6_1", name: "Access Community Social And Rec Activities - Standard - Weekday Daytime", price: 67.56, unit: "H", category: "0125" },
];
const sahItems: BillingItem[] = [
  { id: "PC001", name: "Personal care", price: 70, unit: "hour", category: "everyday_living" },
  { id: "CN002", name: "Nursing care", price: 120, unit: "hour", category: "clinical_care" },
];

describe("segment vocabulary", () => {
  it("only models NDIS and aged care (legacy stored values are not segments)", () => {
    expect([...SEGMENTS]).toEqual(["ndis", "aged_care"]);
    expect(DEFAULT_SEGMENT).toBe("ndis");
    expect(isSegment("ndis")).toBe(true);
    expect(isSegment("aged_care")).toBe(true);
    expect(isSegment("childcare")).toBe(false);
    expect(isSegment("early_learning")).toBe(false);
  });

  it("normalises every spelling of aged care the schema and AI extraction emit", () => {
    for (const raw of ["aged_care", "AGED_CARE", " agedcare ", "aged-care", "aged care", "hcp", "HCP", "sah", "support_at_home", "Support at Home"]) {
      expect(normalizeSegment(raw), raw).toBe("aged_care");
    }
    expect(normalizeSegment("ndis")).toBe("ndis");
    expect(normalizeSegment("NDIS ")).toBe("ndis");
  });

  it("returns null (never guesses) for unknown or non-string input", () => {
    expect(normalizeSegment("early_learning")).toBeNull();
    expect(normalizeSegment("childcare")).toBeNull();
    expect(normalizeSegment("")).toBeNull();
    expect(normalizeSegment(null)).toBeNull();
    expect(normalizeSegment(undefined)).toBeNull();
    expect(normalizeSegment(42)).toBeNull();
  });
});

describe("segmentOf", () => {
  it("reads clients.segment / client_shifts.segment", () => {
    expect(segmentOf({ segment: "aged_care" })).toBe("aged_care");
    expect(segmentOf({ segment: "ndis" })).toBe("ndis");
  });

  it("falls back to care_plans.plan_type when segment is absent (coalesce(cp.segment, cp.plan_type))", () => {
    expect(segmentOf({ plan_type: "hcp" })).toBe("aged_care");
    expect(segmentOf({ segment: null, plan_type: "aged_care" })).toBe("aged_care");
    expect(segmentOf({ segment: "ndis", plan_type: "hcp" })).toBe("ndis"); // segment wins
  });

  it("mirrors the DB default ('ndis') for null / empty / unknown rows", () => {
    expect(segmentOf(null)).toBe("ndis");
    expect(segmentOf(undefined)).toBe("ndis");
    expect(segmentOf({})).toBe("ndis");
    expect(segmentOf({ segment: "early_learning" })).toBe("ndis");
    expect(segmentOf("")).toBe("ndis");
  });

  it("accepts a bare string and an explicit fallback", () => {
    expect(segmentOf("sah")).toBe("aged_care");
    expect(segmentOf("bogus", "aged_care")).toBe("aged_care");
    expect(segmentOf({}, "aged_care")).toBe("aged_care");
  });
});

describe("terminology", () => {
  it("NDIS speaks participant / NDIS number / plan / support item / plan manager / NDIA", () => {
    const t = terminologyFor("ndis");
    expect(t.person).toBe("participant");
    expect(t.identifier).toBe("NDIS number");
    expect(t.plan).toBe("plan");
    expect(t.billingItem).toBe("support item");
    expect(t.fundingManager).toBe("plan manager");
    expect(t.funder).toBe("NDIA");
    expect(t.priceList).toBe("NDIS Price Guide");
  });

  it("aged care speaks care recipient / My Aged Care ID / package / service type / care manager / Services Australia", () => {
    const t = terminologyFor("aged_care");
    expect(t.person).toBe("care recipient");
    expect(t.identifier).toBe("My Aged Care ID");
    expect(t.plan).toBe("package");
    expect(t.budget).toBe("package budget");
    expect(t.billingItem).toBe("service type");
    expect(t.fundingManager).toBe("care manager");
    expect(t.funder).toBe("Services Australia");
    expect(t.program).toBe("Support at Home");
  });

  it("never leaks NDIS wording into the aged-care vocabulary", () => {
    const t = terminologyFor("aged_care");
    for (const v of Object.values(t)) expect(v.toLowerCase(), v).not.toMatch(/ndis|ndia|participant/);
  });
});

describe("billing item source", () => {
  it("NDIS shifts bill from ndis_price_guide by support_item_number → client_shifts.ndis_support_item_number", () => {
    const s = billingItemSourceFor("ndis");
    expect(s.table).toBe("ndis_price_guide");
    expect(s.idColumn).toBe("support_item_number");
    expect(s.priceColumn).toBe("price_national");
    expect(s.shiftColumn).toBe("ndis_support_item_number");
    expect(s.forbiddenShiftColumn).toBe("service_type");
    expect(s.selectColumns.split(/,\s*/)).toEqual(expect.arrayContaining([s.idColumn, s.nameColumn, s.priceColumn, s.unitColumn]));
  });

  it("aged-care shifts bill from sah_price_guide by service_code → client_shifts.service_type (what agedcare-rate-resolver matches on)", () => {
    const s = billingItemSourceFor("aged_care");
    expect(s.table).toBe("sah_price_guide");
    expect(s.idColumn).toBe("service_code");
    expect(s.priceColumn).toBe("price_cap");
    expect(s.shiftColumn).toBe("service_type");
    expect(s.forbiddenShiftColumn).toBe("ndis_support_item_number");
    // Mirrors resolveAgedCareRate: tenant-scoped, active, effective-dated.
    expect(s.filters).toEqual({ tenantScoped: true, activeFlagColumn: "is_active", effectiveFromColumn: "effective_from", effectiveToColumn: "effective_to" });
    expect(s.label.toLowerCase()).not.toContain("ndis");
  });

  it("the two sources never share a table or a shift column", () => {
    const n = billingItemSourceFor("ndis");
    const a = billingItemSourceFor("aged_care");
    expect(n.table).not.toBe(a.table);
    expect(n.shiftColumn).not.toBe(a.shiftColumn);
    expect(n.shiftColumn).toBe(a.forbiddenShiftColumn);
    expect(a.shiftColumn).toBe(n.forbiddenShiftColumn);
  });

  it("maps raw rows of either table to one uniform BillingItem", () => {
    expect(toBillingItem("ndis", { support_item_number: "01_011_0107_1_1", support_item_name: "Self-care", price_national: "67.56", unit: "H", registration_group: "0107" }))
      .toEqual({ id: "01_011_0107_1_1", name: "Self-care", price: 67.56, unit: "H", category: "0107" });
    expect(toBillingItem("aged_care", { service_code: " PC001 ", service_name: "Personal care", price_cap: 70, unit: "", service_category: "everyday_living" }))
      .toEqual({ id: "PC001", name: "Personal care", price: 70, unit: "Hour", category: "everyday_living" });
  });

  it("drops rows with no id and tolerates junk prices", () => {
    expect(toBillingItem("ndis", null)).toBeNull();
    expect(toBillingItem("ndis", { support_item_name: "no id" })).toBeNull();
    expect(toBillingItem("aged_care", { service_code: "X", service_name: "x", price_cap: "abc" })?.price).toBe(0);
    // A row from the WRONG table has no id under this segment's idColumn → null, not a mis-mapped item.
    expect(toBillingItem("aged_care", { support_item_number: "01_011_0107_1_1", support_item_name: "NDIS row", price_national: 67 })).toBeNull();
  });
});

describe("looksLikeNdisItemNumber", () => {
  it("recognises the NDIS catalogue shape and nothing else", () => {
    expect(looksLikeNdisItemNumber("01_011_0107_1_1")).toBe(true);
    expect(looksLikeNdisItemNumber(" 04_104_0125_6_1 ")).toBe(true);
    expect(looksLikeNdisItemNumber("PC001")).toBe(false);
    expect(looksLikeNdisItemNumber("personal_care")).toBe(false);
    expect(looksLikeNdisItemNumber("")).toBe(false);
    expect(looksLikeNdisItemNumber(null)).toBe(false);
  });
});

describe("resolveShiftBilling — the cross-segment guard", () => {
  it("NDIS: writes ndis_support_item_number + price and nulls service_type", () => {
    const r = resolveShiftBilling({ segment: "ndis", itemId: "01_011_0107_1_1", items: ndisItems });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.patch).toEqual({ segment: "ndis", ndis_support_item_number: "01_011_0107_1_1", service_type: null, unit_price: 67.56 });
    expect(r.item?.id).toBe("01_011_0107_1_1");
  });

  it("aged care: writes service_type + price cap and nulls ndis_support_item_number", () => {
    const r = resolveShiftBilling({ segment: "aged_care", itemId: "PC001", items: sahItems });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.patch).toEqual({ segment: "aged_care", ndis_support_item_number: null, service_type: "PC001", unit_price: 70 });
  });

  it("REFUSES an NDIS support item on an aged-care shift, even if it were in the list", () => {
    const poisoned = [...sahItems, ndisItems[0]];
    const r = resolveShiftBilling({ segment: "aged_care", itemId: "01_011_0107_1_1", items: poisoned });
    expect(r.ok).toBe(false);
    if (r.ok !== false) return;
    expect(r.reason).toBe("cross_segment_item");
    expect(r.message).toMatch(/NDIS support item/);
    expect(r.message).toMatch(/NDIA/);
  });

  it("REFUSES a Support at Home service code on an NDIS shift", () => {
    const r = resolveShiftBilling({ segment: "ndis", itemId: "PC001", items: ndisItems });
    expect(r.ok).toBe(false);
    if (r.ok !== false) return;
    expect(r.reason).toBe("item_not_in_segment_source");
    expect(r.message).toMatch(/NDIS Price Guide/);
  });

  it("REFUSES an id that is not in the segment's own loaded list", () => {
    const r = resolveShiftBilling({ segment: "aged_care", itemId: "ZZ999", items: sahItems });
    expect(r.ok).toBe(false);
    if (r.ok !== false) return;
    expect(r.reason).toBe("item_not_in_segment_source");
    expect(r.message).toMatch(/Support at Home price caps/);
  });

  it("REFUSES when the client's segment disagrees with the view's segment", () => {
    const r = resolveShiftBilling({ segment: "aged_care", itemId: "PC001", items: sahItems, viewSegment: "ndis" });
    expect(r.ok).toBe(false);
    if (r.ok !== false) return;
    expect(r.reason).toBe("segment_mismatch");
    expect(r.message).toMatch(/care recipient/);
    expect(r.message).toMatch(/Aged Care view/);
  });

  it("allows an unpriced shift (no item chosen) with both billing columns null and the segment pinned", () => {
    for (const segment of ["ndis", "aged_care"] as const) {
      const r = resolveShiftBilling({ segment, itemId: "", items: [] });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.patch).toEqual({ segment, ndis_support_item_number: null, service_type: null, unit_price: 0 });
      expect(r.item).toBeNull();
    }
    expect(resolveShiftBilling({ segment: "ndis", itemId: null, items: ndisItems }).ok).toBe(true);
    expect(resolveShiftBilling({ segment: "ndis", itemId: undefined, items: ndisItems }).ok).toBe(true);
  });

  it("a matching viewSegment is not a mismatch", () => {
    expect(resolveShiftBilling({ segment: "ndis", itemId: "01_011_0107_1_1", items: ndisItems, viewSegment: "ndis" }).ok).toBe(true);
    expect(resolveShiftBilling({ segment: "aged_care", itemId: "CN002", items: sahItems, viewSegment: null }).ok).toBe(true);
  });
});

describe("shiftBillingCode (display)", () => {
  it("shows the NDIS item for NDIS rows and the service code for aged-care rows", () => {
    expect(shiftBillingCode({ segment: "ndis", ndis_support_item_number: "01_011_0107_1_1", service_type: null })).toBe("01_011_0107_1_1");
    expect(shiftBillingCode({ segment: "aged_care", ndis_support_item_number: null, service_type: "PC001" })).toBe("PC001");
  });

  it("never surfaces a stray NDIS item on an aged-care row (legacy contaminated data)", () => {
    expect(shiftBillingCode({ segment: "aged_care", ndis_support_item_number: "01_011_0107_1_1", service_type: null })).toBeNull();
  });

  it("treats a segment-less row as NDIS, like the DB default", () => {
    expect(shiftBillingCode({ ndis_support_item_number: "01_011_0107_1_1" })).toBe("01_011_0107_1_1");
    expect(shiftBillingCode({ segment: "ndis", ndis_support_item_number: "  " })).toBeNull();
  });
});

describe("claim route", () => {
  it("NDIS claims go to the NDIA or the plan manager under the NDIS invoice prefix", () => {
    const c = claimRouteFor("ndis");
    expect(c.funder).toBe("NDIA");
    expect(c.routeLabel).toMatch(/NDIA/);
    expect(c.invoicePrefix).toBe("NDIS");
  });

  it("aged-care claims go to Services Australia under the SAH invoice prefix (bill_completed_shift)", () => {
    const c = claimRouteFor("aged_care");
    expect(c.funder).toBe("Services Australia");
    expect(c.routeLabel).toBe("Services Australia");
    expect(c.invoicePrefix).toBe("SAH");
    expect(c.detail).toMatch(/Aged Care Provider Portal/);
    expect(c.detail.toLowerCase()).not.toMatch(/ndia|ndis/);
  });
});

describe("segmentConfig bundle", () => {
  it("bundles terminology, billing source and claim route consistently per segment", () => {
    for (const segment of SEGMENTS) {
      const cfg = segmentConfig(segment);
      expect(cfg.segment).toBe(segment);
      expect(cfg.t).toBe(terminologyFor(segment));
      expect(cfg.billing).toBe(billingItemSourceFor(segment));
      expect(cfg.claim).toBe(claimRouteFor(segment));
      expect(cfg.billing.segment).toBe(segment);
      expect(cfg.claim.segment).toBe(segment);
      expect(cfg.t.funder).toBe(cfg.claim.funder);
    }
  });
});

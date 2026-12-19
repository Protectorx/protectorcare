import { describe, it, expect } from "vitest";
import {
  pricingLocationKind,
  regionForNdisMmm,
  parseRegion,
  priceForRegion,
  parseAuPostcode,
  describePricingRegion,
  repriceForRegion,
  regionReasonRequired,
  type PricingRegionDetail,
} from "@/lib/ndis-remoteness";
import {
  validateClaimRow, validateBatch, capForRegion, bulkRowFromClaim, isoToDdMmYyyy,
  type NdisClaimRow, type PriceGuideMap,
} from "@/lib/ndis-bulk-claim";
import { silHouseLocation, silPriceFor } from "@/lib/sil-claims";
import { reconcileSil } from "@/lib/sil-reconcile";
import { RATES } from "@/lib/rates-engine";

// 2026-27 self-care weekday item: national / remote (+40%) / very remote (+50%).
const SELF_CARE = { price_national: 73.58, price_remote: 103.01, price_very_remote: 110.37 };

describe("regionForNdisMmm (mirrors public.ndis_region_for_mmm)", () => {
  it("maps MMM 1-5 to national, 6 to remote and 7 to very remote", () => {
    expect([1, 2, 3, 4, 5].map(regionForNdisMmm)).toEqual(Array(5).fill("national"));
    expect(regionForNdisMmm(6)).toBe("remote");
    expect(regionForNdisMmm(7)).toBe("very_remote");
  });
  it("has no region for a missing or impossible rating", () => {
    expect(regionForNdisMmm(null)).toBeNull();
    expect(regionForNdisMmm(0)).toBeNull();
    expect(regionForNdisMmm(8)).toBeNull();
    expect(regionForNdisMmm(6.5)).toBeNull();
  });
});

describe("pricingLocationKind (mirrors public.ndis_pricing_location_kind)", () => {
  it("prices telehealth, non-face-to-face and NDIA reports at the provider", () => {
    expect(pricingLocationKind("THLT", null, null)).toBe("provider_location");
    expect(pricingLocationKind("nf2f", null, "6770")).toBe("provider_location");
    expect(pricingLocationKind(" REPW ", null, null)).toBe("provider_location");
    expect(pricingLocationKind("", "telehealth", "6770")).toBe("provider_location");
    expect(pricingLocationKind(null, "non_face_to_face", null)).toBe("provider_location");
  });
  it("uses the service address on the claim when there is one", () => {
    expect(pricingLocationKind("", "in_person", "6770")).toBe("service_address");
    expect(pricingLocationKind("TRAN", null, "2880")).toBe("service_address");
  });
  it("otherwise uses the participant's address (travel, cancellations and blank types included)", () => {
    expect(pricingLocationKind("", "in_person", "")).toBe("participant_address");
    expect(pricingLocationKind("TRAN", null, null)).toBe("participant_address");
    expect(pricingLocationKind("CANC", null, "  ")).toBe("participant_address");
  });
});

describe("priceForRegion", () => {
  it("returns each region's price", () => {
    expect(priceForRegion(SELF_CARE, "national")).toBe(73.58);
    expect(priceForRegion(SELF_CARE, "remote")).toBe(103.01);
    expect(priceForRegion(SELF_CARE, "very_remote")).toBe(110.37);
  });
  it("gives the national price where the item has no remote amount (no loading)", () => {
    const noLoading = { price_national: 50, price_remote: null, price_very_remote: 0 };
    expect(priceForRegion(noLoading, "remote")).toBe(50);
    expect(priceForRegion(noLoading, "very_remote")).toBe(50);
  });
  it("reads numeric strings (PostgREST numeric) and has no price without a national amount", () => {
    expect(priceForRegion({ price_national: "73.58", price_remote: "103.01" }, "remote")).toBe(103.01);
    expect(priceForRegion({ price_national: null }, "national")).toBeNull();
    expect(priceForRegion(null, "remote")).toBeNull();
  });
});

describe("parseRegion / parseAuPostcode", () => {
  it("accepts only the three regions", () => {
    expect(parseRegion("very_remote")).toBe("very_remote");
    expect(parseRegion("Remote")).toBeUndefined();
    expect(parseRegion(null)).toBeUndefined();
  });
  it("takes the postcode written after the state at the end of an address", () => {
    expect(parseAuPostcode("1 Oxide St, Broken Hill NSW 2880")).toBe("2880");
    expect(parseAuPostcode("Unit 1234, 5 Main Rd, Alice Springs nt, 0870 ")).toBe("0870");
  });
  it("never reads a street or lot number as a postcode", () => {
    expect(parseAuPostcode("4825 Bruce Highway, Gin Gin QLD")).toBeNull();
    expect(parseAuPostcode("Lot 6430 Coolgardie Rd")).toBeNull();
    expect(parseAuPostcode("12 Smith St Broken Hill 2880")).toBeNull();
    expect(parseAuPostcode("12345 Long Rd")).toBeNull();
    expect(parseAuPostcode(null)).toBeNull();
  });
});

describe("describePricingRegion", () => {
  const base: PricingRegionDetail = {
    region: "remote", derived_region: "remote", override: false, ndis_mmm: 6, ambiguous: false,
    lookup_basis: "isolated_town", classification: "MMM 2023", location_kind: "participant_address",
    location_source: "participant", postcode: "2880", locality: "Broken Hill", on_date: "2026-12-01",
  };
  it("says where the region came from", () => {
    expect(describePricingRegion(base)).toEqual({
      text: "Remote (MMM 6) — from the participant's address (Broken Hill 2880).", warning: null,
    });
  });
  it("warns when the place spans regions, has no postcode, or predates MMM 2023", () => {
    expect(describePricingRegion({ ...base, ambiguous: true, lookup_basis: "postcode" }).warning).toMatch(/lowest applies/);
    expect(describePricingRegion({ ...base, region: "national", postcode: null, lookup_basis: "no_postcode" }).warning).toMatch(/No postcode/);
    expect(describePricingRegion({ ...base, lookup_basis: "no_classification_for_date" }).warning).toMatch(/24 November 2025/);
  });
  it("warns when the suburb is not a locality in that postcode", () => {
    expect(describePricingRegion({ ...base, locality: "Brokn Hill", lookup_basis: "postcode_locality_unmatched" }).warning)
      .toMatch(/not an ABS locality in postcode 2880/);
  });
  it("names an override and the region it replaced", () => {
    expect(describePricingRegion({ ...base, region: "very_remote", derived_region: "national", override: true }).text)
      .toBe("Very remote (MMM 7) — recorded override (derived: National).");
  });
});

describe("regionReasonRequired (mirrors the claim trigger)", () => {
  const typed = (derived: "national" | "remote" | "very_remote", home: "national" | "remote" | "very_remote" | null) => ({
    region: derived, derived_region: derived, override: false, ndis_mmm: null, ambiguous: false,
    lookup_basis: "locality", classification: "MMM 2023", location_kind: "service_address" as const,
    location_source: "claim", postcode: "6770", locality: "Halls Creek", on_date: "2026-12-01", home_region: home,
  });
  it("an override always needs a reason", () => {
    expect(regionReasonRequired(null, "remote")).toBe(true);
  });
  it("a typed location priced above the participant's own address needs one", () => {
    expect(regionReasonRequired(typed("very_remote", "national"), null)).toBe(true);
    expect(regionReasonRequired(typed("remote", null), null)).toBe(true);
  });
  it("a typed location at or below home, or the participant's own address, does not", () => {
    expect(regionReasonRequired(typed("remote", "very_remote"), null)).toBe(false);
    expect(regionReasonRequired(typed("remote", "remote"), null)).toBe(false);
    expect(regionReasonRequired({ ...typed("very_remote", "national"), location_source: "participant" }, null)).toBe(false);
  });
});

// ── Bulk claims: the cap follows the claim's region ─────────────────────────────────────────────
const guide: PriceGuideMap = new Map([
  ["01_011_0107_1_1", { priceNational: 73.58, priceRemote: 103.01, priceVeryRemote: 110.37, unit: "H" }],
  ["15_999_0000_1_3", { priceNational: 50, priceRemote: null, priceVeryRemote: null, unit: "H" }],
]);
const row = (o: Partial<NdisClaimRow>): NdisClaimRow => ({
  registrationNumber: "4050001234", ndisNumber: "430000001", supportsDeliveredFrom: "01/12/2026",
  supportsDeliveredTo: "01/12/2026", supportNumber: "01_011_0107_1_1", claimReference: "CLM-1",
  quantity: 1, hours: 1, unitPrice: 73.58, gstCode: "P2", claimType: "", ...o,
});
const priceErr = (r: NdisClaimRow) => validateClaimRow(r, guide).errors.find((e) => e.field === "UnitPrice");

describe("bulk claim cap by region", () => {
  it("metro (national): the remote price is over the cap", () => {
    expect(priceErr(row({ region: "national", unitPrice: 73.58 }))).toBeUndefined();
    expect(priceErr(row({ region: "national", unitPrice: 103.01 }))?.message).toMatch(/National price cap 73\.58/);
  });
  it("a row with no region is capped at national", () => {
    expect(priceErr(row({ unitPrice: 73.59 }))).toBeDefined();
  });
  it("remote: up to the remote cap, not the very remote one", () => {
    expect(priceErr(row({ region: "remote", unitPrice: 103.01 }))).toBeUndefined();
    expect(priceErr(row({ region: "remote", unitPrice: 103.02 }))?.message).toMatch(/Remote \(MMM 6\) price cap 103\.01/);
  });
  it("very remote: up to the very remote cap", () => {
    expect(priceErr(row({ region: "very_remote", unitPrice: 110.37 }))).toBeUndefined();
    expect(priceErr(row({ region: "very_remote", unitPrice: 110.38 }))).toBeDefined();
  });
  it("an item with no remote amount stays at national in a remote area", () => {
    expect(capForRegion(guide.get("15_999_0000_1_3")!, "very_remote")).toBe(50);
    expect(priceErr(row({ supportNumber: "15_999_0000_1_3", region: "remote", unitPrice: 50.01 }))).toBeDefined();
  });
});

describe("claims manager: saved claims go to the bulk file with their own region", () => {
  const ctx = { registrationNumber: "4050001234", abn: "12345678901", ndisNumber: "430000001", claimReference: "CLM-1" };
  const claim = (pricing_region: string | null, unit_price: number) => ({
    id: "c1", claim_date: "2026-12-01", supports_delivered_from: "2026-12-01", supports_delivered_to: "2026-12-01",
    support_item_number: "01_011_0107_1_1", quantity: 1, hours: 1, unit_price, gst_code: "P2", claim_type: null,
    pricing_region,
  });
  it("carries the stamped region, so a remote claim at the remote price is valid", () => {
    const r = bulkRowFromClaim(claim("remote", 103.01), ctx);
    expect(r.region).toBe("remote");
    expect(r.supportsDeliveredFrom).toBe("01/12/2026");
    expect(validateBatch([r], guide).validCount).toBe(1);
  });
  it("a very remote claim keeps its very remote cap", () => {
    expect(validateBatch([bulkRowFromClaim(claim("very_remote", 110.37), ctx)], guide).validCount).toBe(1);
  });
  it("a claim with no region (saved before remoteness pricing) is checked at national", () => {
    const r = bulkRowFromClaim(claim(null, 103.01), ctx);
    expect(r.region).toBe("national");
    expect(validateBatch([r], guide).invalidCount).toBe(1);
  });
  it("formats ISO dates as DD/MM/YYYY", () => {
    expect(isoToDdMmYyyy("2026-12-01T03:00:00Z")).toBe("01/12/2026");
    expect(isoToDdMmYyyy("01/12/2026")).toBe("");
  });
});

describe("claims manager: the pre-filled price follows the region", () => {
  it("moves a pre-filled price to the new region's price", () => {
    expect(repriceForRegion(SELF_CARE, "remote", "")).toBe("103.01");
    expect(repriceForRegion(SELF_CARE, "very_remote", "103.01")).toBe("110.37");
    expect(repriceForRegion(SELF_CARE, "national", "110.37")).toBe("73.58");
  });
  it("leaves a price the user typed, and a price already right", () => {
    expect(repriceForRegion(SELF_CARE, "remote", "80")).toBeNull();
    expect(repriceForRegion(SELF_CARE, "remote", "103.01")).toBeNull();
    expect(repriceForRegion(null, "remote", "")).toBeNull();
  });
});

// ── SIL: the house's region prices the reconciliation ───────────────────────────────────────────
describe("SIL house location and pricing", () => {
  it("uses the house's own postcode and suburb, else a postcode in its address", () => {
    expect(silHouseLocation({ postcode: "2880", suburb: "Broken Hill", address: "x" }))
      .toEqual({ postcode: "2880", locality: "Broken Hill", source: "house" });
    expect(silHouseLocation({ postcode: null, suburb: null, address: "4 Oxide St, Broken Hill NSW 2880" }))
      .toEqual({ postcode: "2880", locality: null, source: "address_text" });
    expect(silHouseLocation({ postcode: null, address: "4825 Bruce Highway, Gin Gin QLD" }))
      .toEqual({ postcode: null, locality: null, source: "none" });
    expect(silHouseLocation({ address: "Main house" })).toEqual({ postcode: null, locality: null, source: "none" });
  });

  const item = RATES.ndis.silItems.standard.wd;
  const prices = { [item]: SELF_CARE };

  it("prices each day at that day's region", () => {
    const priceFor = silPriceFor(prices, {
      byDate: { "2026-06-30": "national", "2026-07-01": "remote" }, start: "national", end: "remote",
    }, "2026-07-01");
    expect(priceFor(item, "2026-06-30")).toBe(73.58);
    expect(priceFor(item, "2026-07-01")).toBe(103.01);
    // The last night's spill past the period end takes the end region.
    expect(priceFor(item, "2026-07-02")).toBe(103.01);
    expect(priceFor("01_999_0000_0_0", "2026-07-01")).toBeNull();
  });

  it("a very remote house's reconciliation lines are priced at the very remote rate", () => {
    const result = reconcileSil({
      periodStart: "2026-12-07", periodEnd: "2026-12-07", highIntensity: false,
      // 2026-12-07 is a Monday; 06:00-20:00 is all weekday daytime.
      blocksForDate: () => [{ day_of_week: 1, start_time: "06:00", end_time: "20:00", coverage_type: "active_day", shares: { a: 1 } }],
      coverage: [{ id: "c1", shift_date: "2026-12-07", start_time: "06:00", end_time: "20:00", coverage_type: "active_day", status: "completed" }],
      absences: [], sleepoverPeriods: [], publicHolidays: [],
      priceFor: silPriceFor(prices, { byDate: { "2026-12-07": "very_remote" }, start: "very_remote", end: "very_remote" }, "2026-12-07"),
    });
    const delivered = result.lines.filter((l) => l.kind === "delivered");
    expect(delivered.length).toBeGreaterThan(0);
    expect(delivered.every((l) => l.unit_price === 110.37)).toBe(true);
    expect(result.summary.delivered_amount).toBeCloseTo(14 * 110.37, 2);
  });

  it("a period that crosses a region change prices each day's lines at that day's region", () => {
    // Mon 7 and Tue 8 Dec 2026; say the house became remote on the Tuesday.
    const result = reconcileSil({
      periodStart: "2026-12-07", periodEnd: "2026-12-08", highIntensity: false,
      blocksForDate: (date) => [{ day_of_week: new Date(`${date}T00:00:00Z`).getUTCDay(), start_time: "06:00", end_time: "20:00", coverage_type: "active_day", shares: { a: 1 } }],
      coverage: ["2026-12-07", "2026-12-08"].map((d) => ({ id: `c-${d}`, shift_date: d, start_time: "06:00", end_time: "20:00", coverage_type: "active_day", status: "completed" })),
      absences: [], sleepoverPeriods: [], publicHolidays: [],
      priceFor: silPriceFor(prices, { byDate: { "2026-12-07": "national", "2026-12-08": "remote" }, start: "national", end: "remote" }, "2026-12-08"),
    });
    const priceOn = (d: string) => [...new Set(result.lines.filter((l) => l.kind === "delivered" && l.service_date === d).map((l) => l.unit_price))];
    expect(priceOn("2026-12-07")).toEqual([73.58]);
    expect(priceOn("2026-12-08")).toEqual([103.01]);
  });
});

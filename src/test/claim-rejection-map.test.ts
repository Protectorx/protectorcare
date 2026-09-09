// Rejection→cause mapping + GST derivation (phase E).
import { describe, expect, it } from "vitest";
import { deriveGstCode, groupRejections, mapRejection } from "@/lib/claim-rejection-map";

describe("mapRejection", () => {
  it("price rejections group BY ITEM — repricing item A doesn't fix item B", () => {
    const a = mapRejection({ rejectReason: "Unit price exceeds the maximum payable", supportItemNumber: "01_011_0107_1_1" });
    const b = mapRejection({ rejectReason: "Unit price exceeds the maximum payable", supportItemNumber: "01_015_0107_1_1" });
    expect(a.key).toBe("price_mismatch");
    expect(a.groupKey).not.toBe(b.groupKey);
    expect(a.groupKey).toContain("01_011_0107_1_1");
  });

  it("insufficient-funds rejections group by participant", () => {
    const a = mapRejection({ rejectReason: "Insufficient funds available in plan", clientId: "c1" });
    const b = mapRejection({ rejectReason: "Insufficient funds available in plan", clientId: "c1" });
    expect(a.key).toBe("no_funds");
    expect(a.groupKey).toBe(b.groupKey);
  });

  it("duplicates advise withdrawal, never resubmission", () => {
    const m = mapRejection({ rejectReason: "Claim already paid under reference X" });
    expect(m.key).toBe("duplicate_claim");
    expect(m.suggestedAction).toMatch(/do not resubmit/i);
  });

  it("unknown reasons stay honest: unclassified, grouped by their raw text", () => {
    const a = mapRejection({ rejectReason: "Error 47Q: quantum flux" });
    const b = mapRejection({ rejectReason: "Error 47Q: quantum flux" });
    const c = mapRejection({ rejectReason: "Different mystery" });
    expect(a.key).toBe("unclassified");
    expect(a.groupKey).toBe(b.groupKey);
    expect(a.groupKey).not.toBe(c.groupKey);
  });

  it("participant and booking causes classify from typical NDIA phrasing", () => {
    expect(mapRejection({ rejectReason: "Participant not found for NDIS number" }).key).toBe("participant_not_found");
    expect(mapRejection({ rejectReason: "No service booking exists for this support" }).key).toBe("service_booking_missing");
    expect(mapRejection({ rejectReason: "Support item number not valid from 01/07/2026" }).key).toBe("invalid_item");
  });

  it("groupRejections collapses same-cause lines into one card", () => {
    const items = [
      { id: 1, cause: mapRejection({ rejectReason: "price exceeds cap", supportItemNumber: "X" }) },
      { id: 2, cause: mapRejection({ rejectReason: "unit price above maximum", supportItemNumber: "X" }) },
      { id: 3, cause: mapRejection({ rejectReason: "duplicate claim" }) },
    ];
    const groups = groupRejections(items);
    expect(groups.size).toBe(2);
    expect([...groups.values()].find((g) => g.cause.key === "price_mismatch")?.items).toHaveLength(2);
  });
});

describe("deriveGstCode", () => {
  it("defaults to P2 (NDIS supports are GST-free) when no treatment recorded", () => {
    expect(deriveGstCode(null)).toBe("P2");
    expect(deriveGstCode("")).toBe("P2");
    expect(deriveGstCode("GST Free")).toBe("P2");
  });
  it("maps taxable and out-of-scope treatments", () => {
    expect(deriveGstCode("Taxable")).toBe("P1");
    expect(deriveGstCode("GST payable")).toBe("P1");
    expect(deriveGstCode("Out of scope")).toBe("P5");
  });
  it("NEGATED taxable forms are GST-free, never P1", () => {
    expect(deriveGstCode("non-taxable")).toBe("P2");
    expect(deriveGstCode("Non taxable")).toBe("P2");
    expect(deriveGstCode("not taxable")).toBe("P2");
  });
});

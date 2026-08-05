import { describe, it, expect } from "vitest";
import { clientFormSchema } from "@/lib/validation/client-schema";
import { validateField } from "@/lib/migration-samples";
import { validateClaimRow, type NdisClaimRow, type PriceGuideMap } from "@/lib/ndis-bulk-claim";

/**
 * The NDIS participant number is ONE government identifier validated in three places:
 *   1. client-schema.ts   — manual entry in Client Management
 *   2. migration-samples.ts — bulk CSV import
 *   3. ndis-bulk-claim.ts  — the claim file sent to the NDIA
 *
 * They disagreed: (1) and (2) demanded TEN digits while (3) demanded NINE. Nine is correct
 * (NDIS myplace provider portal — Bulk payment requests, ndis.gov.au/media/4014: numbers start
 * with 43 and are nine digits).
 *
 * The disagreement was expensive because of WHERE it failed. A correct 9-digit number was rejected
 * at entry; padding it to 10 saved, encrypted, rostered and invoiced perfectly — then every claim
 * row was silently dropped from the export. You found out after delivering and billing the service.
 *
 * This test exists to keep the three in lockstep. If you change one, this fails.
 */

const VALID = "431234567"; // 9 digits, starts with 43
const OLD_WRONG = "4301234567"; // 10 digits — what the UI used to demand

describe("NDIS participant number — one format across every validator", () => {
  it("manual client entry accepts a genuine 9-digit number", () => {
    const r = clientFormSchema.safeParse({ name: "Test Participant", ndis_number: VALID });
    expect(r.success).toBe(true);
  });

  it("manual client entry rejects the old 10-digit form", () => {
    const r = clientFormSchema.safeParse({ name: "Test Participant", ndis_number: OLD_WRONG });
    expect(r.success).toBe(false);
  });

  it("bulk import agrees with manual entry", () => {
    expect(validateField("ndis_number", VALID)).toBeNull();
    expect(validateField("ndis_number", OLD_WRONG)).not.toBeNull();
  });

  it("the claim file accepts exactly what the other two accept", () => {
    const row = {
      registrationNumber: "4050001234",
      ndisNumber: VALID,
      supportsDeliveredFrom: "01/07/2026",
      supportsDeliveredTo: "01/07/2026",
      supportNumber: "01_011_0107_1_1",
      claimReference: "REF-1",
      quantity: 1,
      hours: 1,
      unitPrice: 100,
      gstCode: "P2",
      claimType: "",
      cancellationReason: "",
    } as unknown as NdisClaimRow;
    const caps = new Map([
      ["01_011_0107_1_1", { supportItemNumber: "01_011_0107_1_1", priceNational: 1000 }],
    ]) as unknown as PriceGuideMap;

    // A genuine 9-digit number raises no NDISNumber error.
    const ok = validateClaimRow(row, caps);
    expect(ok.errors.some((e) => e.field === "NDISNumber")).toBe(false);

    // The number the UI used to force on staff is rejected by the NDIA file.
    const bad = validateClaimRow({ ...row, ndisNumber: OLD_WRONG }, caps);
    expect(bad.errors.some((e) => e.field === "NDISNumber")).toBe(true);
  });

  it("rejects a 9-digit number with the wrong prefix", () => {
    expect(clientFormSchema.safeParse({ name: "T", ndis_number: "123456789" }).success).toBe(false);
    expect(validateField("ndis_number", "123456789")).not.toBeNull();
  });

  it("still treats the NDIS number as optional", () => {
    // Not every client is NDIS — aged care and childcare participants have none.
    expect(clientFormSchema.safeParse({ name: "Aged Care Client" }).success).toBe(true);
    expect(clientFormSchema.safeParse({ name: "Aged Care Client", ndis_number: "" }).success).toBe(true);
    expect(validateField("ndis_number", "")).toBeNull();
  });
});

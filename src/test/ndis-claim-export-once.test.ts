// Q21 / Q20 in the bulk claim file's rules (src/lib/ndis-bulk-claim.ts): a claim already in a file is not put in
// another unless chosen, one with an outcome never is, and a support is claimed only once it has been delivered.
// The server applies the same rules (supabase/tests/ndis_claims_export_once_regression.sql).
import { describe, expect, it } from "vitest";
import { bulkRowFromClaim, validateClaimRow, type NdisClaimRow } from "@/lib/ndis-bulk-claim";
import { localIsoDate } from "@/lib/claim-deadline";

const guide = new Map([["01_011_0107_1_1", { priceNational: 67.56, priceRemote: 94.58, priceVeryRemote: 101.34, unit: "H" }]]);
const row = (o: Partial<NdisClaimRow> = {}): NdisClaimRow => ({
  registrationNumber: "4050012345", ndisNumber: "430000001", supportsDeliveredFrom: "10/12/2026",
  supportsDeliveredTo: "10/12/2026", supportNumber: "01_011_0107_1_1", claimReference: "CLM-1", quantity: 1,
  hours: 1, unitPrice: 60, gstCode: "P2", claimType: "", ...o,
});
const TODAY = { today: "2026-12-24" };
const messages = (r: NdisClaimRow) => validateClaimRow(r, guide, 0, TODAY).errors.map((e) => `${e.field}: ${e.message}`);

describe("only supports already delivered", () => {
  it("accepts supports delivered before or on today", () => {
    expect(messages(row())).toEqual([]);
    expect(messages(row({ supportsDeliveredFrom: "24/12/2026", supportsDeliveredTo: "24/12/2026" }))).toEqual([]);
  });

  it("refuses supports that run past today", () => {
    expect(messages(row({ supportsDeliveredFrom: "20/12/2026", supportsDeliveredTo: "25/12/2026" }))).toEqual([
      "SupportsDeliveredTo: Supports run to 25/12/2026, after today: a support can only be claimed once it has been delivered",
    ]);
    expect(messages(row({ supportsDeliveredFrom: "04/01/2027", supportsDeliveredTo: "04/01/2027" }))[0]).toMatch(/after today/);
  });

  it("uses the start date when the end date is unreadable", () => {
    expect(messages(row({ supportsDeliveredFrom: "04/01/2027", supportsDeliveredTo: "" }))).toContain(
      "SupportsDeliveredFrom: Supports run to 04/01/2027, after today: a support can only be claimed once it has been delivered",
    );
  });

  it("checks against the browser's own date when none is given", () => {
    // (local midnight-adjacent times: a UTC date would be a day off wherever the browser is not on UTC)
    expect(localIsoDate(new Date(2026, 11, 24, 23, 30))).toBe("2026-12-24");
    expect(localIsoDate(new Date(2027, 0, 2, 0, 5))).toBe("2027-01-02");
    const far = row({ supportsDeliveredFrom: "01/01/2999", supportsDeliveredTo: "01/01/2999" });
    expect(validateClaimRow(far, guide).valid).toBe(false);
  });
});

describe("a claim goes into a file once", () => {
  it("leaves out a claim already in a file unless it is chosen to be sent again", () => {
    expect(messages(row({ alreadyExported: "pending" }))).toEqual([
      "ClaimReference: Already in a bulk claim file and awaiting its outcome: it is left out so the NDIA is not claimed twice",
    ]);
    expect(messages(row({ alreadyExported: "pending", resend: true }))).toEqual([]);
  });

  it("never sends again a claim whose outcome is recorded, even when chosen", () => {
    expect(messages(row({ alreadyExported: "outcome", resend: true }))).toEqual([
      "ClaimReference: Already sent, and its payment outcome is recorded: it is not sent again. Make a new claim to correct it",
    ]);
  });

  it("reads the claim's payment status into the row", () => {
    const ctx = { registrationNumber: "4050012345", abn: "", ndisNumber: "430000001", claimReference: "CLM-1" };
    const base = { id: "c1", unit_price: 60, support_item_number: "01_011_0107_1_1", supports_delivered_from: "2026-12-10" };
    expect(bulkRowFromClaim({ ...base, payment_status: null }, ctx).alreadyExported).toBeNull();
    expect(bulkRowFromClaim({ ...base, payment_status: "pending" }, ctx).alreadyExported).toBe("pending");
    expect(bulkRowFromClaim({ ...base, payment_status: "paid" }, ctx).alreadyExported).toBe("outcome");
    expect(bulkRowFromClaim({ ...base, payment_status: "rejected" }, ctx).alreadyExported).toBe("outcome");
    // an export on record counts even with no payment status; an outcome still wins
    const sent = { ...ctx, lastExportedAt: "2026-12-20T01:02:03+00:00" };
    expect(bulkRowFromClaim({ ...base, payment_status: null }, sent)).toMatchObject({ alreadyExported: "pending", lastExportedAt: sent.lastExportedAt });
    expect(bulkRowFromClaim({ ...base, payment_status: "paid" }, sent).alreadyExported).toBe("outcome");
  });

  it("says when the claim was sent", () => {
    expect(messages(row({ alreadyExported: "pending", lastExportedAt: "2026-12-20T01:02:03+00:00" }))).toEqual([
      "ClaimReference: Already in a bulk claim file (sent 20/12/2026) and awaiting its outcome: it is left out so the NDIA is not claimed twice",
    ]);
  });
});

import { describe, expect, it, vi, beforeEach } from "vitest";

const rpc = vi.fn();
vi.mock("@/integrations/supabase/db", () => ({
  dbRpc: (...args: unknown[]) => rpc(...args),
  dbUntyped: { from: vi.fn() },
}));

import { invoiceDisplayNumber, isOpenWeeklyDraft, isReopenedWeeklyDraft, issueReasonText, revisionNumber } from "@/lib/billing-week";
import { reissueWeeklyInvoice, reopenWeeklyInvoice, summariseReissue, type ReissueResult } from "@/lib/weekly-invoice-revisions";

const fmt = (n: number) => `$${n.toFixed(2)}`;

describe("weekly invoice revisions: state helpers", () => {
  const issued = { invoice_number: "NDIS-0101", status: "approved", source_type: "participant_week", billing_week_start: "2026-09-21" };

  it("numbers re-issues on the original number with a two-digit suffix", () => {
    expect(revisionNumber("INV-0101", 1)).toBe("INV-0101-01");
    expect(revisionNumber("INV-0101", 2)).toBe("INV-0101-02");
    expect(revisionNumber("NDIS-0007", 12)).toBe("NDIS-0007-12");
  });

  it("tells a reopened (in correction) draft apart from the week's collecting draft", () => {
    const reopened = { ...issued, status: "draft", reopened_at: "2026-09-27T01:00:00Z" };
    const collecting = { ...issued, status: "draft", invoice_number: "DRAFT-x", reopened_at: null };
    expect(isReopenedWeeklyDraft(reopened)).toBe(true);
    expect(isOpenWeeklyDraft(reopened)).toBe(false);
    expect(isOpenWeeklyDraft(collecting)).toBe(true);
    expect(isReopenedWeeklyDraft(collecting)).toBe(false);
    expect(isReopenedWeeklyDraft(issued)).toBe(false);
    // A reopened draft keeps and shows its real number, never the week placeholder
    expect(invoiceDisplayNumber(reopened)).toBe("NDIS-0101 (in correction)");
    expect(invoiceDisplayNumber(collecting)).toBe("Draft · week of 21–27 Sep");
  });

  it("explains why Issue now refuses a reopened draft", () => {
    expect(issueReasonText("reopened_use_reissue")).toMatch(/Re-issue/);
  });
});

describe("weekly invoice revisions: RPC wrappers", () => {
  beforeEach(() => rpc.mockReset());

  it("passes the reason and returns the server result", async () => {
    rpc.mockResolvedValue({ data: { reopened: true, invoice_number: "NDIS-0101", next_number: "NDIS-0101-01", locked_claims: 0, message: null }, error: null });
    const r = await reopenWeeklyInvoice("inv-1", "Participant queried hours");
    expect(rpc).toHaveBeenCalledWith("reopen_weekly_invoice", { _invoice_id: "inv-1", _reason: "Participant queried hours" });
    expect(r.next_number).toBe("NDIS-0101-01");
  });

  it("throws the database error instead of returning an empty result", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "Only a disputed weekly invoice can go back to draft (this one is approved)" } });
    await expect(reopenWeeklyInvoice("inv-1", "reason here")).rejects.toThrow(/Only a disputed weekly invoice/);
    rpc.mockResolvedValue({ data: null, error: null });
    await expect(reissueWeeklyInvoice("inv-1", "reason here")).rejects.toThrow(/returned no result/);
  });
});

describe("weekly invoice revisions: re-issue summary", () => {
  const base: ReissueResult = {
    reissued: true, invoice_id: "inv-1", invoice_number: "NDIS-0101-01", number_before: "NDIS-0101", revision: 1,
    total_before: 400, total: 150, lines: 2, claim_route: "ndia_proda",
    ndis_claims_updated: 1, ndis_claims_created: 0, ndis_claims_removed: 1, ndis_claim_errors: 0,
    claims_not_changed: [], pm_review_id: null, pm_review_error: null, warnings: [],
  };

  it("states the new number, the totals and what happened to the claims", () => {
    const s = summariseReissue(base, fmt);
    expect(s.title).toBe("Re-issued as NDIS-0101-01 (was NDIS-0101): $400.00 → $150.00. NDIS: 1 draft claim(s) updated, 1 removed.");
    expect(s.attention).toEqual([]);
  });

  it("never hides submitted claims left unchanged or claim errors", () => {
    const s = summariseReissue({
      ...base,
      claims_not_changed: [{ claim_id: "c2", shift_id: "s2", status: "submitted", claim_reference: "R1", claim_total: 100, line_total: 50 }],
      warnings: ["1 NDIS claim(s) were already submitted or paid and were NOT changed; they no longer match NDIS-0101-01. Adjust or cancel them with the NDIA."],
      ndis_claim_errors: 2,
    }, fmt);
    expect(s.attention).toHaveLength(2);
    expect(s.attention[0]).toMatch(/NOT changed/);
    expect(s.attention[1]).toMatch(/2 NDIS claim\(s\) could not be updated/);
  });
});

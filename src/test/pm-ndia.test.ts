import { describe, expect, it } from "vitest";
import { generateBulkCsv, parsePaymentOutcomes } from "@/lib/ndis-bulk-claim";
import {
  batchesFromClaims, claimableInvoiceIds, isReclaimed, openRejections, outcomesPayload, parseCsv, rejectionStats, toBulkRows, type PmNdiaClaim,
} from "@/lib/pm-ndia";

const claim = (o: Partial<PmNdiaClaim>): PmNdiaClaim => ({
  id: "c", invoice_id: "i1", invoice_number: "INV-1", participant_name: "Sarah Mitchell", provider_name: "Harbour Care",
  claim_reference: "INV-1-1", support_item_number: "01_011_0107_1_1", delivered_from: "2026-08-12", delivered_to: "2026-08-12",
  quantity: null, hours: 3, unit_price: 67.56, total: 202.68, price_cap: 67.56, status: "draft", batch_number: null,
  exported_at: null, payment_amount: null, reject_code: null, reject_reason: null, outcome_at: null, created_at: "2026-08-13T00:00:00Z", ...o,
});

describe("toBulkRows", () => {
  it("maps export rows to the NDIA bulk file with DD/MM/YYYY dates and HH:MM hours", () => {
    const rows = toBulkRows([{
      batch_number: "PMC-1", claim_id: "c1", registration_number: "4050012345", ndis_number: "431234567",
      delivered_from: "2026-08-12", delivered_to: "2026-08-14", support_item_number: "01_011_0107_1_1",
      claim_reference: "INV-1-1", quantity: null, hours: 7.5, unit_price: 67.56, gst_code: "P2", claim_type: "",
      cancellation_reason: null, provider_abn: "62118440219",
    }]);
    expect(rows[0]).toMatchObject({ supportsDeliveredFrom: "12/08/2026", supportsDeliveredTo: "14/08/2026", hours: 7.5, abn: "62118440219" });
    const csv = generateBulkCsv(rows).split("\r\n")[1];
    expect(csv).toBe("4050012345,431234567,12/08/2026,14/08/2026,01_011_0107_1_1,INV-1-1,,7:30,67.56,P2,,,,,,62118440219");
  });
});

describe("parseCsv", () => {
  it("handles quoted commas, escaped quotes, CRLF and a BOM", () => {
    const rows = parseCsv('﻿ClaimReference,Status,RejectReason\r\nINV-1-1,Paid,\r\nINV-1-2,Rejected,"Price exceeds limit, see ""PC0002"""\r\n');
    expect(rows).toEqual([
      { ClaimReference: "INV-1-1", Status: "Paid", RejectReason: "" },
      { ClaimReference: "INV-1-2", Status: "Rejected", RejectReason: 'Price exceeds limit, see "PC0002"' },
    ]);
  });
  it("feeds the existing outcome parser and the server payload", () => {
    const payload = outcomesPayload(parsePaymentOutcomes(parseCsv("ClaimReference,PaidAmount,ErrorCode\nA-1,202.68,\nA-2,,PC0002\n")));
    expect(payload).toEqual([
      { claim_reference: "A-1", status: "paid", amount: 202.68, reject_code: null, reject_reason: null },
      { claim_reference: "A-2", status: "rejected", amount: null, reject_code: "PC0002", reject_reason: null },
    ]);
  });
});

describe("claim bookkeeping", () => {
  it("offers approved invoices with no live claim — including ones whose earlier claims were all rejected", () => {
    const claims = [claim({ invoice_id: "i1", status: "exported" }), claim({ invoice_id: "i2", status: "rejected" }), claim({ invoice_id: "i2", status: "cancelled" })];
    expect(claimableInvoiceIds(["i1", "i2", "i3"], claims)).toEqual(["i2", "i3"]);
  });

  it("groups the submission queue by batch with outcome counts", () => {
    const [b] = batchesFromClaims([
      claim({ batch_number: "PMC-1", exported_at: "2026-08-14T00:00:00Z", status: "paid", total: 100, payment_amount: 100 }),
      claim({ batch_number: "PMC-1", exported_at: "2026-08-14T00:00:00Z", status: "rejected", total: 50 }),
      claim({ batch_number: "PMC-1", exported_at: "2026-08-14T00:00:00Z", status: "exported", total: 25 }),
      claim({ status: "draft" }),
    ]);
    expect(b).toMatchObject({ lines: 3, total: 175, paid: 1, rejected: 1, awaiting: 1, paidAmount: 100 });
  });

  it("computes the 30-day rejection rate, open rejections and value recovered on re-claim", () => {
    const asOf = new Date("2026-09-01T00:00:00Z");
    const s = rejectionStats([
      claim({ invoice_id: "i1", status: "cancelled", reject_code: "PC0002", outcome_at: "2026-08-20T00:00:00Z" }),
      claim({ invoice_id: "i1", status: "paid", payment_amount: 180, outcome_at: "2026-08-28T00:00:00Z", created_at: "2026-08-21T12:00:00Z" }),
      claim({ invoice_id: "i2", status: "rejected", outcome_at: "2026-08-25T00:00:00Z" }),
      claim({ invoice_id: "i3", status: "paid", payment_amount: 50, outcome_at: "2026-06-01T00:00:00Z" }),
    ], asOf);
    expect(s).toEqual({ rate30d: 0.5, open: 1, avgFixDays: 1.5, recovered: 180 });
  });

  it("closes a rejection once the invoice is claimed again, and never counts same-batch payments as recovered", () => {
    const asOf = new Date("2026-09-01T00:00:00Z");
    const rejected = claim({ id: "r1", invoice_id: "i1", status: "rejected", reject_code: "PC0002", outcome_at: "2026-08-20T00:00:00Z", created_at: "2026-08-10T00:00:00Z" });
    const sameBatchPaid = claim({ id: "p1", invoice_id: "i1", status: "paid", payment_amount: 90, outcome_at: "2026-08-20T00:00:00Z", created_at: "2026-08-10T00:00:00Z" });
    expect(isReclaimed(rejected, [rejected, sameBatchPaid])).toBe(false);
    expect(rejectionStats([rejected, sameBatchPaid], asOf)).toMatchObject({ open: 1, recovered: 0 });

    const redraft = claim({ id: "d1", invoice_id: "i1", status: "draft", created_at: "2026-08-21T00:00:00Z" });
    expect(openRejections([rejected, sameBatchPaid, redraft])).toEqual([]);
    // A withdrawn re-draft re-opens the rejection.
    expect(openRejections([rejected, { ...redraft, status: "cancelled" }])).toHaveLength(1);
  });
});

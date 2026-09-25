import { describe, expect, it } from "vitest";
import { buildPmBoard, type Batch } from "@/lib/pm-claims-board";

const batch = (o: Partial<Batch>): Batch => ({ id: "b1", batch_number: "PR-0042", status: "draft", item_count: 1, total_amount: 268.4, payment_reference: null, paid_at: null, created_at: "2026-08-10T00:00:00Z", ...o });

const board = buildPmBoard({
  intake: [
    { id: "i1", status: "extracted", extraction_status: "ok", created_at: "", provider_name: "Harbour Care", invoice_number: "INV-118", total: 412.66, participant_name: "Sarah Mitchell", rejected_reason: null },
    { id: "i2", status: "received", extraction_status: "failed", created_at: "", provider_name: null, invoice_number: null, total: null, participant_name: null, rejected_reason: null },
    { id: "i3", status: "converted", extraction_status: "ok", created_at: "", provider_name: "X", invoice_number: "1", total: 1, participant_name: null, rejected_reason: null },
    { id: "i4", status: "rejected", extraction_status: "ok", created_at: "", provider_name: "Dup Co", invoice_number: "D1", total: 9, participant_name: null, rejected_reason: "Duplicate" },
  ],
  reviews: [
    { review_id: "r1", invoice_id: "v1", invoice_number: "INV-096", invoice_total: 1204.1, participant_name: "James Cooper", provider_name: "Harbour Care", provider_affiliated: true, decision: "pending", created_at: "" },
    { review_id: "r2", invoice_id: "v2", invoice_number: "INV-069", invoice_total: 842, participant_name: "Emma Williams", provider_name: "BrightPath", provider_affiliated: false, decision: "queried", created_at: "" },
    { review_id: "r3", invoice_id: "v3", invoice_number: "INV-088", invoice_total: 268.4, participant_name: "Emma Williams", provider_name: "BrightPath", provider_affiliated: false, decision: "approved", created_at: "" },
    { review_id: "r4", invoice_id: "v4", invoice_number: "INV-081", invoice_total: 412.66, participant_name: "Sarah Mitchell", provider_name: "Harbour Care", provider_affiliated: false, decision: "approved", created_at: "" },
  ],
  payable: [{ invoice_id: "v4", invoice_number: "INV-081", total: 412.66, participant_name: "Sarah Mitchell", provider_name: "Harbour Care", provider_affiliated: false, due_date: "2026-08-30" }],
  openBatchItems: [{ invoice_id: "v3", invoice_number: "INV-088", provider_name: "BrightPath", participant_name: "Emma Williams", amount: 268.4, batch: batch({}) }],
  paidBatches: [batch({ id: "b0", batch_number: "PR-0041", status: "paid", item_count: 5, total_amount: 810, payment_reference: "EFT123", paid_at: "2026-07-31T00:00:00Z" })],
});
const lane = (id: string) => board.find((l) => l.id === id)!.cards;

describe("buildPmBoard", () => {
  it("keeps the design's lane order", () => {
    expect(board.map((l) => l.name)).toEqual(["To review", "Awaiting approval", "Ready to pay", "In payment run", "Paid", "Exceptions"]);
  });
  it("puts unconverted intake in To review and drops converted intake", () => {
    expect(lane("to_review").map((c) => c.key)).toEqual(["in-i1", "in-i2"]);
    expect(lane("to_review")[1].tag).toBe("Read failed — enter manually");
  });
  it("puts pending reviews in Awaiting approval with the affiliation flag and a decision handle", () => {
    const [c] = lane("awaiting_approval");
    expect(c).toMatchObject({ reviewId: "r1", affiliated: true, tag: "Affiliated — disclose" });
  });
  it("routes approved invoices by money state, not by review", () => {
    expect(lane("ready_to_pay").map((c) => c.invoiceId)).toEqual(["v4"]);
    expect(lane("in_payment_run").map((c) => c.invoiceId)).toEqual(["v3"]);
    expect(lane("paid")[0].sub).toBe("5 invoices · ref EFT123");
  });
  it("collects queried, rejected and intake-rejected in Exceptions; only queried stays decidable", () => {
    const ex = lane("exceptions");
    expect(ex.map((c) => c.tag)).toEqual(["Rejected at intake", "Queried with provider"]);
    expect(ex.find((c) => c.tag === "Queried with provider")?.reviewId).toBe("r2");
  });
});

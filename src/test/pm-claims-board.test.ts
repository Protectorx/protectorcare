import { describe, expect, it } from "vitest";
import { buildPmBoard, placeInvoice, type BoardInvoice } from "@/lib/pm-claims-board";

const inv = (o: Partial<BoardInvoice>): BoardInvoice => ({
  review_id: "r", invoice_id: "v", invoice_number: "INV-1", invoice_total: 100, participant_name: "Sarah Mitchell",
  provider_name: "Harbour Care", provider_affiliated: false, decision: "pending", decided_at: null, created_at: "",
  invoice_paid: false, payment_run: null, draft_lines: 0, exported_lines: 0, paid_lines: 0, rejected_lines: 0,
  reject_code: null, claimed_at: null, ndia_paid: null, line_count: 1, problem_lines: 0, ...o,
});

const board = buildPmBoard({
  intake: [
    { id: "i1", status: "extracted", extraction_status: "ok", created_at: "", provider_name: "Harbour Care", invoice_number: "INV-118", total: 412.66, participant_name: "Sarah Mitchell", rejected_reason: null },
    { id: "i2", status: "received", extraction_status: "failed", created_at: "", provider_name: null, invoice_number: null, total: null, participant_name: null, rejected_reason: null },
    { id: "i3", status: "converted", extraction_status: "ok", created_at: "", provider_name: "X", invoice_number: "1", total: 1, participant_name: null, rejected_reason: null },
    { id: "i4", status: "rejected", extraction_status: "ok", created_at: "", provider_name: "Dup Co", invoice_number: "D1", total: 9, participant_name: null, rejected_reason: "Duplicate" },
  ],
  invoices: [
    inv({ review_id: "r1", invoice_id: "v1" }),
    inv({ review_id: "r2", invoice_id: "v2", decision: "queried" }),
    inv({ review_id: "r3", invoice_id: "v3", decision: "approved" }),
    inv({ review_id: "r4", invoice_id: "v4", decision: "approved", exported_lines: 2, claimed_at: "2026-08-10T01:00:00Z" }),
    inv({ review_id: "r5", invoice_id: "v5", decision: "approved", paid_lines: 1, invoice_paid: true }),
  ],
});
const lane = (id: string) => board.find((l) => l.id === id)!.cards;

describe("buildPmBoard", () => {
  it("keeps the design's five lanes in order", () => {
    expect(board.map((l) => l.name)).toEqual(["To Review", "Awaiting Approval", "Ready for Claim", "Pending Payment", "Exceptions"]);
  });
  it("puts unconverted intake in To Review and drops converted intake", () => {
    expect(lane("to_review").map((c) => c.key)).toEqual(["in-i1", "in-i2"]);
    expect(lane("to_review")[1].tag).toBe("Read failed — enter manually");
    expect(lane("to_review")[0].action).toBe("enter");
  });
  it("routes reviewed invoices by decision, claim and payment", () => {
    expect(lane("awaiting_approval").map((c) => c.reviewId)).toEqual(["r1"]);
    expect(lane("ready_for_claim").map((c) => [c.invoiceId, c.action])).toEqual([["v3", "draft_claim"]]);
    expect(lane("pending_payment").map((c) => c.tag)).toEqual(["Claimed 10 Aug"]);
    expect(lane("exceptions").map((c) => c.tag)).toEqual(["Rejected at intake", "Queried with provider"]);
  });
  it("drops settled invoices (NDIA paid and provider paid)", () => {
    expect(board.flatMap((l) => l.cards).some((c) => c.invoiceId === "v5")).toBe(false);
  });
  it("puts a re-sent copy in Exceptions as a duplicate, never in To Review (E2E #22)", () => {
    const b = buildPmBoard({
      intake: [{ id: "d1", status: "duplicate", extraction_status: "ok", created_at: "", provider_name: "E2E Therapy Co", invoice_number: "E2E-INV-001",
        total: 193.99, participant_name: null, rejected_reason: null, duplicate_of_number: "E2E-INV-001" }],
      invoices: [],
    });
    const at = (id: string) => b.find((l) => l.id === id)!.cards;
    expect(at("to_review")).toEqual([]);
    expect(at("exceptions").map((c) => [c.key, c.tag, c.action])).toEqual([["in-d1", "Duplicate — not entered", "enter"]]);
    expect(at("exceptions")[0].sub).toBe("E2E Therapy Co · copy of E2E-INV-001");
  });
});

describe("placeInvoice", () => {
  it("flags validation failures and affiliation before approval", () => {
    expect(placeInvoice(inv({ problem_lines: 2 }))).toMatchObject({ lane: "awaiting_approval", tag: "2 lines failed validation", tone: "accent" });
    expect(placeInvoice(inv({ provider_affiliated: true }))).toMatchObject({ tag: "Affiliated — disclose" });
    expect(placeInvoice(inv({}))).toMatchObject({ tag: "Validated", tone: "neutral" });
  });
  it("keeps drafts in Ready for Claim until exported", () => {
    expect(placeInvoice(inv({ decision: "approved", draft_lines: 1 }))).toMatchObject({ lane: "ready_for_claim", tag: "Draft · 1 line", action: "export" });
  });
  it("asks for the provider payment once the NDIA has paid", () => {
    expect(placeInvoice(inv({ decision: "approved", paid_lines: 1 }))).toMatchObject({ lane: "pending_payment", action: "pay_provider" });
    expect(placeInvoice(inv({ decision: "approved", paid_lines: 1, payment_run: "PMB-7" }))).toMatchObject({ tag: "Payment run PMB-7" });
  });
  it("keeps a part-rejected claim in Exceptions after the provider is paid", () => {
    expect(placeInvoice(inv({ decision: "approved", paid_lines: 1, invoice_paid: true, rejected_lines: 1, reject_code: "PB0003" })))
      .toMatchObject({ lane: "exceptions", tag: "PB0003 · 1 line", action: "view_rejection" });
    expect(placeInvoice(inv({ decision: "approved", paid_lines: 1, invoice_paid: true }))).toBeNull();
  });
  it("sends a fully rejected claim to Exceptions under its NDIA code", () => {
    expect(placeInvoice(inv({ decision: "approved", rejected_lines: 1, reject_code: "PC0002" }))).toMatchObject({ lane: "exceptions", tag: "PC0002", action: "fix_rejection" });
  });
});

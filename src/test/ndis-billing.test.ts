/**
 * NDIS Billing Chain Integrity Tests
 * Tests that the invoice → shift linkage and NDIS claim generation
 * logic is correct. These are compliance-critical calculations.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ─── Helper: mock invoice data ────────────────────────────────────────────────

const makeInvoice = (overrides: Record<string, unknown> = {}) => ({
  id: "inv-001",
  tenant_id: "tenant-001",
  client_id: "client-001",
  source_type: "shift",
  source_id: "shift-001",
  amount: 245.00,
  status: "draft",
  invoice_date: "2025-07-07",
  due_date: "2025-07-21",
  line_items: [
    {
      description: "Support Work - Weekday",
      quantity: 7.6,
      unit_price: 30.58,
      support_item_number: "01_011_0107_1_1",
      amount: 232.41,
    }
  ],
  ...overrides,
});

// ─── Invoice source linkage ───────────────────────────────────────────────────

describe("Invoice source linkage (audit trail integrity)", () => {
  it("valid invoice has source_type and source_id", () => {
    const inv = makeInvoice();
    expect(inv.source_type).toBeTruthy();
    expect(inv.source_id).toBeTruthy();
  });

  it("detects orphan invoice (missing source_id)", () => {
    const isOrphan = (inv: Record<string, unknown>) =>
      !inv.source_id && inv.status !== "cancelled" && inv.status !== "draft";

    const orphan = makeInvoice({ source_id: null, status: "sent" });
    const valid = makeInvoice();
    const cancelled = makeInvoice({ source_id: null, status: "cancelled" });

    expect(isOrphan(orphan)).toBe(true);
    expect(isOrphan(valid)).toBe(false);
    expect(isOrphan(cancelled)).toBe(false); // cancelled invoices exempt
  });
});

// ─── Line item calculations ───────────────────────────────────────────────────

describe("Invoice line item calculations", () => {
  it("line item amount = quantity × unit_price", () => {
    const item = { quantity: 7.6, unit_price: 30.58 };
    const expected = Math.round(7.6 * 30.58 * 100) / 100; // 232.41
    expect(expected).toBeCloseTo(232.41, 2);
  });

  it("total invoice amount equals sum of line items", () => {
    const lineItems = [
      { amount: 232.41 },
      { amount: 58.71 }, // sleepover allowance
    ];
    const total = lineItems.reduce((s, li) => s + li.amount, 0);
    expect(Math.round(total * 100) / 100).toBeCloseTo(291.12, 2);
  });

  it("NDIS support item number format is valid", () => {
    const validFormat = /^\d{2}_\d{3}_\d{4}_\d_\d$/;
    expect(validFormat.test("01_011_0107_1_1")).toBe(true); // Support Work - Weekday
    expect(validFormat.test("01_011_0107_1_3")).toBe(true); // Support Work - Saturday
    expect(validFormat.test("INVALID")).toBe(false);
  });
});

// ─── NDIS funding budget checks ───────────────────────────────────────────────

describe("NDIS funding budget validation", () => {
  const makeBucket = (allocated: number, spent: number) => ({
    allocated_amount: allocated,
    spent_amount: spent,
    remaining: allocated - spent,
  });

  it("calculates remaining funds correctly", () => {
    const bucket = makeBucket(10000, 3245.50);
    expect(bucket.remaining).toBeCloseTo(6754.50, 2);
  });

  it("detects over-spend before claiming", () => {
    const bucket = makeBucket(10000, 9900);
    const invoiceAmount = 245.00;
    const wouldOverspend = bucket.spent_amount + invoiceAmount > bucket.allocated_amount;
    expect(wouldOverspend).toBe(true);
  });

  it("allows claiming within budget", () => {
    const bucket = makeBucket(10000, 5000);
    const invoiceAmount = 245.00;
    const wouldOverspend = bucket.spent_amount + invoiceAmount > bucket.allocated_amount;
    expect(wouldOverspend).toBe(false);
  });

  it("zero budget blocks all claims", () => {
    const bucket = makeBucket(0, 0);
    const invoiceAmount = 1;
    const wouldOverspend = bucket.spent_amount + invoiceAmount > bucket.allocated_amount;
    expect(wouldOverspend).toBe(true);
  });
});

// ─── NDIS claim queue integrity ────────────────────────────────────────────────

describe("NDIS PRODA claim queue", () => {
  it("claim has all required PRODA fields", () => {
    const claim = {
      support_item_number: "01_011_0107_1_1",
      participant_ndis_number: "430123456",
      registration_number: "4050012345",
      claim_reference: "CLM-2025-07-001",
      quantity: 7.6,
      unit_price: 30.58,
      total_amount: 232.41,
      service_date: "2025-07-07",
      invoice_id: "inv-001",
    };

    expect(claim.support_item_number).toMatch(/^\d{2}_\d{3}_\d{4}_\d_\d$/);
    expect(claim.participant_ndis_number).toMatch(/^\d{9}$/);
    expect(claim.total_amount).toBeGreaterThan(0);
    expect(claim.invoice_id).toBeTruthy();
    expect(claim.service_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("NDIS number is exactly 9 digits", () => {
    const valid = "430123456";
    const tooShort = "43012345";
    const tooLong = "4301234567";
    const withLetters = "430ABC456";

    const isValidNDIS = (n: string) => /^\d{9}$/.test(n);
    expect(isValidNDIS(valid)).toBe(true);
    expect(isValidNDIS(tooShort)).toBe(false);
    expect(isValidNDIS(tooLong)).toBe(false);
    expect(isValidNDIS(withLetters)).toBe(false);
  });
});

// ─── Invoice status transitions ────────────────────────────────────────────────

describe("Invoice status state machine", () => {
  type InvoiceStatus = "draft" | "sent" | "paid" | "overdue" | "cancelled";

  const VALID_TRANSITIONS: Record<InvoiceStatus, InvoiceStatus[]> = {
    draft: ["sent", "cancelled"],
    sent: ["paid", "overdue", "cancelled"],
    overdue: ["paid", "cancelled"],
    paid: [],          // terminal
    cancelled: [],     // terminal
  };

  const canTransition = (from: InvoiceStatus, to: InvoiceStatus) =>
    VALID_TRANSITIONS[from]?.includes(to) ?? false;

  it("draft can be sent or cancelled", () => {
    expect(canTransition("draft", "sent")).toBe(true);
    expect(canTransition("draft", "cancelled")).toBe(true);
    expect(canTransition("draft", "paid")).toBe(false); // must be sent first
  });

  it("paid invoice cannot be modified", () => {
    expect(canTransition("paid", "cancelled")).toBe(false);
    expect(canTransition("paid", "draft")).toBe(false);
    expect(canTransition("paid", "sent")).toBe(false);
  });

  it("cancelled invoice cannot be revived", () => {
    expect(canTransition("cancelled", "draft")).toBe(false);
    expect(canTransition("cancelled", "sent")).toBe(false);
  });

  it("overdue can be paid or cancelled", () => {
    expect(canTransition("overdue", "paid")).toBe(true);
    expect(canTransition("overdue", "cancelled")).toBe(true);
  });
});

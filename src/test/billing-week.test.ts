import { describe, expect, it, vi, beforeEach } from "vitest";

const calls: Array<{ table: string; filters: Array<[string, unknown]> }> = [];
let linkRows: unknown[] = [];
let legacyRows: unknown[] = [];
let linkError: { message: string } | null = null;

vi.mock("@/integrations/supabase/db", () => {
  const builder = (table: string) => {
    const rec = { table, filters: [] as Array<[string, unknown]> };
    calls.push(rec);
    const b: Record<string, unknown> = {};
    for (const m of ["select", "eq", "is", "in", "order", "limit"]) {
      b[m] = (...args: unknown[]) => { rec.filters.push([m, args]); return b; };
    }
    b.then = (resolve: (v: unknown) => unknown) =>
      resolve(table === "invoice_shift_links" ? { data: linkRows, error: linkError } : { data: legacyRows, error: null });
    return b;
  };
  return { dbUntyped: { from: builder }, dbRpc: vi.fn() };
});

import {
  billingWeekEnd, billingWeekLabel, billingWeekStart, fetchShiftInvoiceMap, invoiceDisplayNumber, isOpenWeeklyDraft,
  issueReasonText, payerLabel, summariseBillResults,
} from "@/lib/billing-week";

describe("billing week (Monday–Sunday)", () => {
  it("maps every day of a week to its Monday", () => {
    // 2026-09-21 is a Monday; 2026-09-27 is the Sunday that closes that week
    for (const d of ["2026-09-21", "2026-09-23", "2026-09-26", "2026-09-27"]) {
      expect(billingWeekStart(d)).toBe("2026-09-21");
    }
    expect(billingWeekStart("2026-09-28")).toBe("2026-09-28");
    expect(billingWeekStart("2026-09-20")).toBe("2026-09-14");
  });
  it("crosses month and year boundaries", () => {
    expect(billingWeekStart("2027-01-01")).toBe("2026-12-28");
    expect(billingWeekEnd("2026-12-28")).toBe("2027-01-03");
    expect(billingWeekLabel("2026-09-21")).toBe("21–27 Sep");
    expect(billingWeekLabel("2026-09-28")).toBe("28 Sep – 4 Oct");
  });
});

describe("weekly invoice display", () => {
  it("never shows the placeholder number of an open weekly draft", () => {
    const open = { invoice_number: "DRAFT-5f0c", status: "draft", source_type: "participant_week", billing_week_start: "2026-09-21" };
    expect(isOpenWeeklyDraft(open)).toBe(true);
    expect(invoiceDisplayNumber(open)).toBe("Draft · week of 21–27 Sep");
    expect(invoiceDisplayNumber({ ...open, status: "approved", invoice_number: "NDIS-0042" })).toBe("NDIS-0042");
    expect(invoiceDisplayNumber({ invoice_number: "INV-7", status: "draft", source_type: "manual" })).toBe("INV-7");
  });
  it("names the payer from the server payer key", () => {
    expect(payerLabel("ndis.plan_managed:plan:partner")).toBe("Plan-managed");
    expect(payerLabel("aged_care.sah:plan:none")).toBe("Support at Home");
    expect(payerLabel("ndis.ndia_managed:p:none")).toBe("NDIA-managed");
    expect(payerLabel(null)).toBe("Payer");
  });
  it("explains why an invoice was not issued", () => {
    expect(issueReasonText("week_open")).toBe("the week hasn't closed yet");
    expect(issueReasonText("something_new")).toBe("something new");
    expect(issueReasonText(undefined)).toBe("refused");
  });
});

describe("summariseBillResults", () => {
  it("groups added shifts by the weekly invoice they landed on", () => {
    const s = summariseBillResults([
      { shift_id: "a", billed: true, invoice_id: "i1", new_invoice: true, week_start: "2026-09-14", week_closed: true },
      { shift_id: "b", billed: true, invoice_id: "i1", new_invoice: false, week_start: "2026-09-14", week_closed: true },
      { shift_id: "c", billed: true, invoice_id: "i2", new_invoice: true, week_start: "2026-09-21", week_closed: false },
      { shift_id: "d", billed: true, existing: true, invoice_id: "i0" },
      { shift_id: "e", billed: false, reason: "no_unit_price" },
    ]);
    expect(s.added.map((r) => r.shift_id)).toEqual(["a", "b", "c"]);
    expect(s.already).toHaveLength(1);
    expect(s.refused).toHaveLength(1);
    expect(s.invoices).toHaveLength(2);
    expect(s.invoices.find((i) => i.invoiceId === "i1")).toMatchObject({ shifts: 2, isNew: true, weekClosed: true });
  });
});

describe("fetchShiftInvoiceMap", () => {
  beforeEach(() => { calls.length = 0; linkRows = []; legacyRows = []; linkError = null; });

  it("resolves weekly line links and legacy per-shift invoices, ignoring deleted invoices", async () => {
    linkRows = [
      { shift_id: "s1", invoice_id: "w1", invoices: { id: "w1", invoice_number: "DRAFT-w1", status: "draft", total: 300, source_type: "participant_week", billing_week_start: "2026-09-21", deleted_at: null } },
      { shift_id: "s2", invoice_id: "w1", invoices: { id: "w1", invoice_number: "DRAFT-w1", status: "draft", total: 300, source_type: "participant_week", billing_week_start: "2026-09-21", deleted_at: null } },
      { shift_id: "s4", invoice_id: "w9", invoices: { id: "w9", invoice_number: "NDIS-1", status: "approved", total: 1, source_type: "participant_week", billing_week_start: "2026-09-14", deleted_at: "2026-09-25T00:00:00Z" } },
    ];
    legacyRows = [{ id: "l1", invoice_number: "NDIS-0001", status: "approved", total: 120, source_id: "s3", source_type: "client_shift" }];
    const m = await fetchShiftInvoiceMap("t1", ["s1", "s2", "s3", "s4", "s5"]);
    expect(m.get("s1")?.invoice_id).toBe("w1");
    expect(m.get("s2")?.invoice_id).toBe("w1");
    expect(m.get("s3")).toMatchObject({ invoice_id: "l1", source_type: "client_shift" });
    expect(m.has("s4")).toBe(false);
    expect(m.has("s5")).toBe(false);
    const links = calls.find((c) => c.table === "invoice_shift_links");
    expect(links?.filters).toContainEqual(["is", ["released_at", null]]);
    expect(links?.filters).toContainEqual(["eq", ["tenant_id", "t1"]]);
  });

  it("throws on a query error instead of reporting shifts as unbilled", async () => {
    linkError = { message: "permission denied" };
    await expect(fetchShiftInvoiceMap("t1", ["s1"])).rejects.toThrow("permission denied");
  });

  it("does not query for no shifts", async () => {
    const m = await fetchShiftInvoiceMap("t1", []);
    expect(m.size).toBe(0);
    expect(calls).toHaveLength(0);
  });
});

describe("issueReasonText", () => {
  it("shows the database error for an invoice that failed to issue, never a bare 'refused'", () => {
    expect(issueReasonText("error", "Price cap exceeded")).toBe("failed: Price cap exceeded");
    expect(issueReasonText("error")).toBe("failed");
    expect(issueReasonText("week_open")).toMatch(/hasn't closed/);
  });
});

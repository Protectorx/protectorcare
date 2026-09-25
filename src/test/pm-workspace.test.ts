import { describe, expect, it } from "vitest";
import { isProblem, onboardingProblems, pmWorkspaceError, safeFileName, sortValidation, validationSummary, type ValidationLine } from "@/lib/pm-workspace";

const line = (o: Partial<ValidationLine>): ValidationLine => ({
  invoice_id: "i1", invoice_number: "INV-1", participant_name: "Sarah", provider_name: "Harbour", decision: "pending",
  line_id: Math.random().toString(36), description: "x", support_item_number: "04_104_0125_6_1", service_date: "2026-09-01",
  quantity: 1, unit_price: 67.56, price_cap: 67.56, result: "pass", ...o,
});

describe("pm validation", () => {
  it("flags only lines that block a claim", () => {
    expect(isProblem("pass")).toBe(false);
    expect(isProblem("no_cap")).toBe(false);
    expect(isProblem("over_cap")).toBe(true);
    expect(isProblem("unknown_item")).toBe(true);
    expect(isProblem("no_item")).toBe(true);
  });

  it("summarises pending lines only, with the amount over the limits", () => {
    const s = validationSummary([
      line({}),
      line({ invoice_id: "i2", result: "over_cap", unit_price: 210, price_cap: 193.99, quantity: 2 }),
      line({ invoice_id: "i3", decision: "approved", result: "over_cap", unit_price: 999, price_cap: 1 }),
    ]);
    expect(s).toEqual({ lines: 2, passed: 1, invoices: 2, blockedInvoices: 1, overBy: 32.02 });
  });

  it("sorts problems first", () => {
    const rows = sortValidation([line({ line_id: "a" }), line({ line_id: "b", result: "no_item" })]);
    expect(rows.map((r) => r.line_id)).toEqual(["b", "a"]);
  });
});

describe("pm onboarding", () => {
  const d = { name: "Nina New", email: "", phone: "", dob: "", planStart: "", planEnd: "", notes: "" };
  it("validates the draft and the plan file", () => {
    expect(onboardingProblems(d, null)).toEqual([]);
    expect(onboardingProblems({ ...d, name: " " }, null)).toHaveLength(1);
    expect(onboardingProblems({ ...d, email: "nope" }, null)[0]).toMatch(/email/);
    expect(onboardingProblems({ ...d, planStart: "2026-09-01", planEnd: "2026-01-01" }, null)[0]).toMatch(/before/);
    expect(onboardingProblems(d, { size: 20 * 1024 * 1024, type: "application/pdf" })[0]).toMatch(/15 MB/);
    expect(onboardingProblems(d, { size: 10, type: "application/zip" })[0]).toMatch(/PDF/);
    expect(onboardingProblems(d, { size: 10, type: "image/jpeg" })).toEqual([]);
  });

  it("makes storage-safe file names and readable errors", () => {
    expect(safeFileName("NDIS plan (final).pdf")).toBe("NDIS_plan_final_.pdf");
    expect(pmWorkspaceError(new Error("reason_required"))).toMatch(/reason/i);
  });
});

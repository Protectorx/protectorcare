import { describe, expect, it } from "vitest";
import { budgetPayload, budgetsStatus, isProblem, onboardingProblems, pmWorkspaceError, safeFileName, sortValidation, validationSummary, type ValidationLine } from "@/lib/pm-workspace";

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

  it("stages plan budgets only with the plan period, one row per support category", () => {
    const withDates = { ...d, planStart: "2026-07-01", planEnd: "2027-06-30" };
    const b = [{ category: "core_daily_activities", amount: "26200" }, { category: "cb_support_coordination", amount: "3800.505" }];
    expect(onboardingProblems({ ...withDates, budgets: b }, null)).toEqual([]);
    expect(onboardingProblems({ ...d, budgets: b }, null)[0]).toMatch(/plan start and end/);
    expect(onboardingProblems({ ...withDates, budgets: [...b, { category: "core_daily_activities", amount: "1" }] }, null)).toContain("Each support category can only be entered once.");
    expect(onboardingProblems({ ...withDates, budgets: [{ category: "", amount: "5" }] }, null)).toContain("Choose the support category for every budget.");
    expect(onboardingProblems({ ...withDates, budgets: [{ category: "core_transport", amount: "0" }] }, null)).toContain("Every budget needs an amount above zero.");
    // An untouched blank row is ignored rather than blocking the request.
    expect(onboardingProblems({ ...d, budgets: [{ category: "", amount: "" }] }, null)).toEqual([]);
    expect(budgetPayload(b)).toEqual([{ support_category: "core_daily_activities", allocated: 26200 }, { support_category: "cb_support_coordination", allocated: 3800.51 }]);
    expect(budgetPayload([{ category: "", amount: "" }])).toBeNull();
    expect(pmWorkspaceError(new Error("plan_dates_required"))).toMatch(/plan start/);
  });

  it("says truthfully whether staged budgets went live", () => {
    const staged = [{ support_category: "core_transport", allocated: 1200 }];
    expect(budgetsStatus({ status: "submitted", staged_budgets: null, budgets_loaded_at: null, budgets_note: null })).toBeNull();
    expect(budgetsStatus({ status: "submitted", staged_budgets: staged, budgets_loaded_at: null, budgets_note: null })).toMatch(/staged — loaded when the provider confirms/);
    expect(budgetsStatus({ status: "confirmed", staged_budgets: staged, budgets_loaded_at: "2026-09-30T00:00:00Z", budgets_note: null })).toMatch(/1 budget .*live$/);
    expect(budgetsStatus({ status: "confirmed", staged_budgets: staged, budgets_loaded_at: null, budgets_note: "already had budgets" })).toMatch(/not loaded — already had budgets/);
    expect(budgetsStatus({ status: "declined", staged_budgets: staged, budgets_loaded_at: null, budgets_note: null })).toMatch(/not loaded$/);
  });

  it("makes storage-safe file names and readable errors", () => {
    expect(safeFileName("NDIS plan (final).pdf")).toBe("NDIS_plan_final_.pdf");
    expect(pmWorkspaceError(new Error("reason_required"))).toMatch(/reason/i);
  });
});

import { describe, expect, it } from "vitest";
import { calculateAnnualTax, calculatePAYGTax, calculateWithholding, studyLoanRepayment, type TaxDeclaration } from "@/lib/payg-tax";
import { applySalarySacrifice } from "@/lib/payroll-engine";
import {
  canSubmit, emptyTaxForm, outstanding, readinessError, taxFormArgs, taxFormProblems, taxSummary, tfnValid,
  type Readiness,
} from "@/lib/worker-readiness";

const decl = (p: Partial<TaxDeclaration> = {}): TaxDeclaration => ({
  tfn_status: "provided", residency: "resident", claims_tax_free_threshold: true, has_study_loan: false,
  declared_at: "2026-09-01T00:00:00Z", ...p,
});
const asOf = new Date("2026-09-15T00:00:00Z");

describe("TFN check digit", () => {
  it("accepts valid 9- and 8-digit numbers, with spaces", () => {
    expect(tfnValid("123 456 782")).toBe(true);
    expect(tfnValid("876543210")).toBe(true);
    expect(tfnValid("12345678")).toBe(false);
  });
  it("refuses bad digits and the ATO placeholder codes", () => {
    expect(tfnValid("123456789")).toBe(false);
    expect(tfnValid("111111111")).toBe(false);
    expect(tfnValid("000000000")).toBe(false);
    expect(tfnValid("12a456782")).toBe(false);
  });
});

describe("TFN declaration form", () => {
  it("lists what's missing", () => {
    const p = taxFormProblems(emptyTaxForm(""));
    expect(p).toContain("Say whether you have a tax file number.");
    expect(p).toContain("Type your full name to sign.");
    expect(p).toContain("Confirm the declaration is true and correct.");
  });
  it("refuses an invalid TFN and a foreign resident claiming the threshold", () => {
    const f = { ...emptyTaxForm("Alice Johnson"), status: "provided" as const, tfn: "123456789", residency: "foreign" as const, threshold: true, studyLoan: false, agree: true };
    const p = taxFormProblems(f);
    expect(p.some((x) => x.includes("isn’t valid"))).toBe(true);
    expect(p.some((x) => x.includes("Only Australian residents"))).toBe(true);
  });
  it("sends digits only, and no TFN with an exemption", () => {
    const ok = { ...emptyTaxForm("Alice Johnson"), status: "provided" as const, tfn: "123 456 782", residency: "resident" as const, threshold: true, studyLoan: true, agree: true };
    expect(taxFormProblems(ok)).toEqual([]);
    expect(taxFormArgs(ok)).toMatchObject({ _tfn: "123456782", _tfn_status: "provided", _claims_threshold: true, _study_loan: true, _signed_name: "Alice Johnson" });
    expect(taxFormArgs({ ...ok, status: "applied" })._tfn).toBe("");
  });
  it("summarises without the full number", () => {
    const s = taxSummary({ tfn_status: "provided", tfn_mask: "••• ••• 782", residency: "resident", claims_tax_free_threshold: false, has_study_loan: true, signed_name: "A", declared_at: "2026-09-01", source: "worker_mobile" });
    expect(s).toBe("TFN ••• ••• 782 · Australian resident for tax · no tax-free threshold · study loan");
  });
});

describe("withholding from the TFN declaration", () => {
  it("keeps the old resident calculation when there's no declaration, and flags it", () => {
    const w = calculateWithholding(1500, 26, null, asOf);
    expect(w.tax).toBe(calculatePAYGTax(1500, 26));
    expect(w.warning).toBe("no TFN declaration on file");
  });
  it("resident with the threshold matches the resident calculator", () => {
    const w = calculateWithholding(1500, 26, decl(), asOf);
    expect(w.tax).toBe(calculatePAYGTax(1500, 26));
    expect(w.warning).toBeNull();
  });
  it("no threshold taxes from the first dollar", () => {
    const w = calculateWithholding(500, 26, decl({ claims_tax_free_threshold: false }), asOf);
    const annual = 500 * 26;
    expect(w.tax).toBeCloseTo((calculateAnnualTax(annual + 18_200) + annual * 0.02) / 26, 2);
    expect(w.tax).toBeGreaterThan(calculatePAYGTax(500, 26));
  });
  it("no TFN quoted withholds 47% (resident) / 45% (foreign)", () => {
    expect(calculateWithholding(1000, 26, decl({ tfn_status: "not_provided" }), asOf).tax).toBe(470);
    expect(calculateWithholding(1000, 26, decl({ tfn_status: "not_provided", residency: "foreign", claims_tax_free_threshold: false }), asOf).tax).toBe(450);
  });
  it("a TFN applied for gets 28 days", () => {
    const applied = decl({ tfn_status: "applied", declared_at: "2026-09-01T00:00:00Z" });
    expect(calculateWithholding(1000, 26, applied, new Date("2026-09-20T00:00:00Z")).tax).toBe(calculatePAYGTax(1000, 26));
    const late = calculateWithholding(1000, 26, applied, new Date("2026-10-15T00:00:00Z"));
    expect(late.tax).toBe(470);
    expect(late.warning).toMatch(/more than 28 days/);
  });
  it("re-declaring 'applied' doesn't restart the 28 days (tfn_applied_at wins over declared_at)", () => {
    const redeclared = decl({ tfn_status: "applied", declared_at: "2026-10-10T00:00:00Z", tfn_applied_at: "2026-09-01T00:00:00Z" });
    expect(calculateWithholding(1000, 26, redeclared, new Date("2026-10-15T00:00:00Z")).tax).toBe(470);
  });
  it("words the new details refusals", () => {
    expect(readinessError(new Error("dob_on_file"))).toMatch(/ask your manager/);
    expect(readinessError(new Error("email_in_use"))).toMatch(/already uses/);
  });
  it("foreign residents and working holiday makers use their own rates", () => {
    expect(calculateWithholding(1000, 26, decl({ residency: "foreign", claims_tax_free_threshold: false }), asOf).tax).toBe(300);
    expect(calculateWithholding(1000, 26, decl({ residency: "working_holiday", claims_tax_free_threshold: false }), asOf).tax).toBe(150);
  });
  it("adds study loan repayments above $67,000 a year", () => {
    expect(studyLoanRepayment(60_000)).toBe(0);
    expect(studyLoanRepayment(77_000)).toBe(1_500);
    expect(studyLoanRepayment(135_000)).toBe(8_700 + 1_700);
    const low = calculateWithholding(1000, 26, decl({ has_study_loan: true }), asOf);
    expect(low.tax).toBe(calculatePAYGTax(1000, 26));
    const high = calculateWithholding(3500, 26, decl({ has_study_loan: true }), asOf);
    expect(high.tax).toBeCloseTo(calculatePAYGTax(3500, 26) + Math.round((studyLoanRepayment(91_000) / 26) * 100) / 100, 2);
  });
  it("payroll applies the declaration after salary sacrifice", () => {
    const r = applySalarySacrifice(2000, 10, 0.12, 26, decl({ tfn_status: "not_provided" }));
    expect(r.taxable).toBe(1800);
    expect(r.tax).toBe(846);
    expect(r.taxWarning).toBe("worker declined to quote a TFN");
  });
});

describe("readiness", () => {
  const base: Readiness = {
    employee_id: "e", full_name: "A", onboarding_status: "not_started", submitted_at: null, approved_at: null, changes_requested: null,
    ready: false, qualifications_on_file: 0, next_shift: null,
    items: [
      { key: "tax", label: "Tax", required: true, done: false },
      { key: "super", label: "Super", required: false, done: false },
      { key: "approval", label: "Approved", required: true, done: false },
      { key: "bank", label: "Bank", required: true, done: true },
    ],
  };
  it("lists only required, undone items the worker can fix", () => {
    expect(outstanding(base).map((i) => i.key)).toEqual(["tax"]);
  });
  it("can resend unless with the manager or approved", () => {
    expect(canSubmit(base)).toBe(true);
    expect(canSubmit({ ...base, onboarding_status: "rejected" })).toBe(true);
    expect(canSubmit({ ...base, onboarding_status: "submitted" })).toBe(false);
    expect(canSubmit({ ...base, onboarding_status: "approved" })).toBe(false);
  });
  it("words the server's refusals", () => {
    expect(readinessError(new Error("qualification_exists"))).toMatch(/already on your file/);
    expect(readinessError(new Error("something odd"))).toBe("something odd");
  });
});

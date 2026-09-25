import { describe, expect, it } from "vitest";
import { buildPayslipHtml, payslipDataFromEntry, payslipLines, payslipSummary } from "../../supabase/functions/_shared/payslip";

// Every row shape the payroll engine writes into breakdown_json.shifts.
const ROWS = [
  { date: "2026-09-01", hours: 3, dayType: "weekday", baseRate: 32.1, effectiveRate: 32.1, total: 96.3 },
  { date: "2026-09-06", hours: 4, dayType: "saturday", baseRate: 32.1, effectiveRate: 48.15, overtime: 0, total: 192.6 },
  { date: "2026-09-03", hours: 0, brokenShiftTier: 1, total: 20.82, breakdown: "broken shift (1 break) +$20.82" },
  { adjustment: "weekly_38h_ot_topup", missing_ot_hours: 2, topup_amount: 96.3 },
  { leave: true, annual_leave_hours: 7.6, other_paid_leave_hours: 0, annual_leave_loading_pct: 17.5, base_rate: 32.1, leave_pay: 286.65 },
  { cancelled_shift_pay: true, hours: 3, amount: 96.3, pay_item_ids: ["x"], breakdown: "cancelled-shift pay" },
  { date: "2026-09-08", hours: 2, rate: 30, total: 60, method: "flat_rate" },
];

const entry = {
  total_hours: 24.6, overtime_hours: 2, gross_pay: 2000, tax_amount: 300, super_amount: 440, net_pay: 1525.34,
  breakdown_json: {
    schadsLevel: 2, superRate: 0.12, taxRate: 0.1667, shifts: ROWS,
    salarySacrificePct: 10, salarySacrificeSuper: 200, taxableGross: 1800,
    reimbursements: { km_travel: 25.34 },
  },
};
const data = payslipDataFromEntry({
  entry,
  run: { run_number: "PAY-0007", period_start: "2026-09-01", period_end: "2026-09-14", approved_at: "2026-09-16T01:00:00Z" },
  tenant: { name: "Harbour Care", legal_name: "Harbour Care Pty Ltd", abn: "51 824 753 556" },
  employee: { full_name: "Alice <Johnson>", department: "Community", schads_level: 2, super_fund_name: "Hostplus" },
});

describe("payslip lines", () => {
  it("renders every breakdown shape with a real amount — nothing dropped, nothing NaN", () => {
    const lines = payslipLines(ROWS);
    expect(lines).toHaveLength(ROWS.length);
    expect(lines.every((l) => Number.isFinite(l.amount))).toBe(true);
    expect(lines.map((l) => l.amount)).toEqual([96.3, 192.6, 20.82, 96.3, 286.65, 96.3, 60]);
    expect(lines[1].description).toMatch(/saturday/);
    expect(lines[1].rate).toBe(48.15);
    expect(lines[4].description).toMatch(/17.5% loading/);
    expect(lines[5].description).toMatch(/Cancelled-shift/);
  });

  it("ignores junk rows rather than crashing", () => {
    expect(payslipLines([null, 3, "x", {}])).toHaveLength(1);
  });
});

describe("payslip summary", () => {
  it("walks gross → salary sacrifice → taxable → tax → reimbursement → net, then splits super", () => {
    const rows = payslipSummary(data);
    expect(rows.map((r) => [r.label.replace(/ \(.*\)/, ""), r.amount])).toEqual([
      ["Gross pay", 2000],
      ["Salary sacrifice to super", 200],
      ["Taxable pay", 1800],
      ["PAYG tax withheld", 300],
      ["Travel reimbursement", 25.34],
      ["Net pay", 1525.34],
      ["Super guarantee", 240],
      ["Total super this pay", 440],
    ]);
    // the arithmetic on the slip adds up
    expect(1800 - 300 + 25.34).toBeCloseTo(1525.34, 2);
    expect(rows.find((r) => r.label.startsWith("Salary sacrifice"))?.note).toMatch(/Hostplus/);
  });

  it("omits the sacrifice rows when there is none", () => {
    const plain = payslipSummary({ ...data, salarySacrificeSuper: 0, superAmount: 240, reimbursements: {} });
    expect(plain.map((r) => r.label)).not.toContain("Taxable pay");
    expect(plain.find((r) => r.label.startsWith("Super guarantee"))?.amount).toBe(240);
  });
});

describe("payslip html", () => {
  const html = buildPayslipHtml(data);
  it("carries the Fair Work required details", () => {
    expect(html).toContain("Harbour Care Pty Ltd (trading as Harbour Care)");
    expect(html).toContain("ABN 51 824 753 556");
    expect(html).toContain("2026-09-16");              // payment date
    expect(html).toContain("2026-09-01 to 2026-09-14"); // period
    expect(html).toContain("Hostplus");                 // super fund
    expect(html).toContain("Salary sacrifice to super (10%)");
    expect(html).not.toContain("NaN");
  });
  it("escapes worker-controlled text", () => {
    expect(html).toContain("Alice &lt;Johnson&gt;");
    expect(html).not.toContain("<Johnson>");
  });
  it("says so when the employer ABN is missing", () => {
    expect(buildPayslipHtml({ ...data, employerAbn: null })).toContain("ABN not recorded");
  });
});

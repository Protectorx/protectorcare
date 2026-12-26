import { describe, expect, it } from "vitest";
import { payslipDataFromEntry, payslipLines } from "../../supabase/functions/_shared/payslip";
import { payRows } from "@/lib/worker-work";

// correct_payroll_entry appends breakdown_json.corrections (in place, before payment);
// apply_payroll_adjustments appends breakdown_json.adjustments (a correction to an earlier PAID run).
// The printed lines must still add up to the entry's gross.
const shifts = [{ date: "2026-09-01", hours: 10, dayType: "weekday", baseRate: 40, effectiveRate: 40, total: 400 }];
const breakdown = {
  schadsLevel: 2, superRate: 0.12, shifts,
  corrections: [
    { correction_id: "c1", at: "2026-09-16T01:00:00Z", reason: "Tuesday 2h missing", before: { gross_pay: 400, total_hours: 10 }, after: { gross_pay: 480, total_hours: 12 } },
    { correction_id: "c2", at: "2026-09-16T02:00:00Z", reason: "Rounding fix", before: { gross_pay: 480, total_hours: 12 }, after: { gross_pay: 470, total_hours: 12 } },
  ],
  adjustments: [
    { correction_id: "a1", source_run_number: "PAY-0006", reason: "Sleepover allowance missed", delta_gross: 60, delta_net: 48 },
  ],
};
const gross = 400 + 80 - 10 + 60;

describe("the payslip's payment date (Fair Work Regulations reg 3.46)", () => {
  const entry = { gross_pay: 400, breakdown_json: {} };
  it("is the day the run was paid", () => {
    const d = payslipDataFromEntry({ entry, run: { payment_date: "2026-09-18", approved_at: "2026-09-16T01:00:00Z" }, tenant: null, employee: null });
    expect(d.paymentDate).toBe("2026-09-18");
  });
  it("is the approval day for a run not yet paid", () => {
    const d = payslipDataFromEntry({ entry, run: { payment_date: null, approved_at: "2026-09-16T01:00:00Z" }, tenant: null, employee: null });
    expect(d.paymentDate).toBe("2026-09-16");
  });
});

describe("payslip lines include payroll corrections", () => {
  const data = payslipDataFromEntry({
    entry: { total_hours: 12, overtime_hours: 0, gross_pay: gross, tax_amount: 100, super_amount: 63.6, net_pay: gross - 100, breakdown_json: breakdown },
    run: { run_number: "PAY-0007", period_start: "2026-09-01", period_end: "2026-09-14", approved_at: "2026-09-16T01:00:00Z" },
    tenant: { name: "T" }, employee: { full_name: "W" },
  });

  it("adds one line per correction and per carried adjustment, and the lines add up to gross", () => {
    const lines = payslipLines(data.shifts);
    expect(lines).toHaveLength(4);
    expect(lines[1].description).toMatch(/Pay correction before payment — Tuesday 2h missing/);
    expect(lines[1].amount).toBe(80);
    expect(lines[1].hours).toBe(2);
    expect(lines[2].amount).toBe(-10);
    expect(lines[3].description).toMatch(/Correction to pay run PAY-0006 — Sleepover allowance missed/);
    expect(lines[3].amount).toBe(60);
    const sum = Math.round(lines.reduce((s, l) => s + l.amount, 0) * 100) / 100;
    expect(sum).toBe(gross);
  });

  it("an entry without corrections is unchanged", () => {
    const plain = payslipDataFromEntry({ entry: { gross_pay: 400, breakdown_json: { shifts } }, run: {}, tenant: null, employee: null });
    expect(plain.shifts).toEqual(shifts);
  });
});

describe("worker mobile pay slip rows include payroll corrections", () => {
  it("shows the in-place correction total and each carried adjustment", () => {
    const rows = payRows({ gross, tax: 100, super: 63.6, net: gross - 100, hours: 12, breakdown }, null);
    expect(rows.find((r) => r.k === "Pay correction before payment")?.v).toBe("+$70.00");
    expect(rows.find((r) => r.k === "Correction to pay run PAY-0006")?.v).toBe("+$60.00");
  });
});

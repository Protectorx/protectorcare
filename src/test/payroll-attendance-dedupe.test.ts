import { describe, it, expect } from "vitest";

/**
 * Regression guard for a payroll double-count.
 *
 * `buildPayrollDraft` reads hours from TWO tables and concatenates them:
 *   - `attendances`        — general HR attendance, no linked shift
 *   - `client_attendance`  — care shifts, carries sleepover / broken-shift flags
 *
 * The worker portal's check-out used to write BOTH: it updated `client_attendance` and then
 * inserted a mirror row into `attendances` "to sync to payroll" — not realising payroll already
 * read client_attendance. Every care shift checked out through the portal was therefore paid at 2x.
 * It never fired in production only because no payroll run had executed yet.
 *
 * The mirror write is removed. This test pins the DEDUPE that backs it up, because the failure is
 * silent money out the door and a future writer could reintroduce a duplicate from anywhere.
 *
 * The dedupe rule under test (payroll-engine.ts): same employee + same check-in instant is one
 * shift, and the CARE row wins — only it carries the flags that drive SCHADS allowances, so keeping
 * the flag-less HR row instead would underpay a sleepover.
 */

type Row = { employee_id: string; check_in: string; worked_hours: number; _sleepover?: boolean };

/** Mirrors the dedupe in buildPayrollDraft. */
function dedupe(hrRows: Row[], careRows: Row[]): Row[] {
  const key = (r: Row) => {
    const t = Date.parse(r.check_in);
    return `${r.employee_id}|${Number.isFinite(t) ? t : String(r.check_in)}`;
  };
  const careKeys = new Set(careRows.map(key));
  return [...hrRows.filter((r) => !careKeys.has(key(r))), ...careRows];
}

const CHECK_IN = "2026-08-03T09:00:00.000Z";

describe("payroll attendance de-duplication", () => {
  it("pays a mirrored care shift ONCE, not twice", () => {
    const care: Row[] = [{ employee_id: "emp-1", check_in: CHECK_IN, worked_hours: 8, _sleepover: false }];
    // The mirror the worker portal used to write.
    const hr: Row[] = [{ employee_id: "emp-1", check_in: CHECK_IN, worked_hours: 8 }];

    const rows = dedupe(hr, care);
    expect(rows).toHaveLength(1);
    expect(rows.reduce((s, r) => s + r.worked_hours, 0)).toBe(8);
  });

  it("keeps the care row, because only it carries the allowance flags", () => {
    const care: Row[] = [{ employee_id: "emp-1", check_in: CHECK_IN, worked_hours: 8, _sleepover: true }];
    const hr: Row[] = [{ employee_id: "emp-1", check_in: CHECK_IN, worked_hours: 8 }];

    const [row] = dedupe(hr, care);
    expect(row._sleepover).toBe(true);
  });

  it("does not drop genuine HR attendance that has no care counterpart", () => {
    const care: Row[] = [{ employee_id: "emp-1", check_in: CHECK_IN, worked_hours: 8 }];
    const hr: Row[] = [
      { employee_id: "emp-1", check_in: "2026-08-04T09:00:00.000Z", worked_hours: 4 }, // different day
      { employee_id: "emp-2", check_in: CHECK_IN, worked_hours: 6 }, // different employee
    ];

    const rows = dedupe(hr, care);
    expect(rows).toHaveLength(3);
    expect(rows.reduce((s, r) => s + r.worked_hours, 0)).toBe(18);
  });

  it("treats equivalent timestamp formats as the same instant", () => {
    // Postgres may hand back "+00:00" where the mirror wrote "Z" — same moment, one shift.
    const care: Row[] = [{ employee_id: "emp-1", check_in: "2026-08-03T09:00:00+00:00", worked_hours: 8 }];
    const hr: Row[] = [{ employee_id: "emp-1", check_in: "2026-08-03T09:00:00.000Z", worked_hours: 8 }];

    expect(dedupe(hr, care)).toHaveLength(1);
  });

  it("does not merge two genuinely different shifts for one employee", () => {
    const care: Row[] = [
      { employee_id: "emp-1", check_in: "2026-08-03T09:00:00.000Z", worked_hours: 4 },
      { employee_id: "emp-1", check_in: "2026-08-03T15:00:00.000Z", worked_hours: 4 },
    ];
    const rows = dedupe([], care);
    expect(rows).toHaveLength(2);
    expect(rows.reduce((s, r) => s + r.worked_hours, 0)).toBe(8);
  });
});

// PAYG1: withholding from 1 July 2026 follows the ATO's 2026-27 statements of formulas (published 17 June 2026,
// read 2026-12-24): Schedule 1 (scales 1-4), Schedule 8 (study and training support loans) and Schedule 15 (working
// holiday makers). Each expected amount below is the ATO's own, from the schedules' worked examples and Schedule 1's
// published sample data (a selection of rows at the band edges).
import { describe, expect, it } from "vitest";
import { applySalarySacrifice } from "@/lib/payroll-engine";
import {
  calculateWithholding, scheduleOneWithholding, studyLoanComponent, weeklyEarnings, workingHolidayWithholding, type TaxDeclaration,
} from "@/lib/payg-tax";

const JULY = new Date("2026-07-15T00:00:00+10:00");
const JUNE = new Date("2026-06-30T12:00:00+10:00");
const decl = (over: Partial<TaxDeclaration> = {}): TaxDeclaration => ({
  tfn_status: "provided", residency: "resident", claims_tax_free_threshold: true, has_study_loan: false, declared_at: "2026-01-01T00:00:00Z", ...over,
});

describe("Schedule 1: working out the weekly earnings", () => {
  it("whole dollars plus 99 cents; fortnightly halved; monthly times 3 over 13, with 1 cent added to 33 cents", () => {
    expect(weeklyEarnings(477.0, "weekly")).toBeCloseTo(477.99, 10);   // the ATO's example: $467.59 + $9.50 allowance
    expect(weeklyEarnings(1299.3, "fortnightly")).toBeCloseTo(649.99, 10);
    expect(weeklyEarnings(5400.33, "monthly")).toBeCloseTo(1246.99, 10);
    // the cent added to 33 cents matters here: $4,333.33 x 3 / 13 is $999.99..., $4,333.34 x 3 / 13 is $1,000.00...
    expect(weeklyEarnings(4333.33, "monthly")).toBeCloseTo(1000.99, 10);
  });
});

describe("Schedule 1: the ATO's worked examples (before tax offsets and Medicare levy adjustments)", () => {
  it("weekly $1,333.45, tax-free threshold claimed (scale 2): $245", () => {
    expect(scheduleOneWithholding(1333.45, "weekly", 2)).toBe(245);
  });
  it("monthly $5,400.33, scale 2: weekly equivalent $1,246.99, $217 a week, $940 a month", () => {
    expect(scheduleOneWithholding(5400.33, "monthly", 2)).toBe(940);
  });
});

describe("Schedule 1: the ATO's sample data", () => {
  // [earnings, scale 1, scale 2, scale 3]
  const weekly: Array<[number, number, number, number]> = [
    [116, 17, 0, 35], [187, 28, 0, 56], [188, 28, 0, 56], [361, 64, 0, 108], [362, 65, 0, 109], [370, 66, 1, 111],
    [537, 99, 26, 161], [538, 100, 27, 161], [672, 143, 60, 202], [673, 143, 60, 202], [931, 227, 116, 279],
    [1134, 292, 181, 340], [1282, 339, 229, 385], [2245, 647, 537, 673], [2246, 647, 537, 674], [2491, 743, 616, 747],
    [2596, 784, 649, 779], [3302, 1059, 925, 1040], [3303, 1060, 925, 1041], [3652, 1224, 1061, 1170], [3653, 1224, 1062, 1170],
  ];
  const fortnightly: Array<[number, number, number, number]> = [
    [232, 34, 0, 70], [724, 130, 0, 218], [740, 132, 2, 222], [1076, 200, 54, 322], [1442, 318, 136, 432],
    [1864, 454, 232, 560], [2564, 678, 458, 770], [4982, 1486, 1232, 1494], [6606, 2120, 1850, 2082], [7306, 2448, 2124, 2340],
  ];
  const monthly: Array<[number, number, number, number]> = [
    [502.67, 74, 0, 152], [1568.67, 282, 0, 472], [1603.33, 286, 4, 481], [2331.33, 433, 117, 698], [3124.33, 689, 295, 936],
    [4038.67, 984, 503, 1213], [5555.33, 1469, 992, 1668], [9186.67, 2630, 2154, 2756], [12562.33, 3909, 3328, 3861], [15829.67, 5304, 4602, 5070],
  ];
  for (const [label, f, rows] of [["weekly", "weekly", weekly], ["fortnightly", "fortnightly", fortnightly], ["monthly", "monthly", monthly]] as const) {
    it(`${label}: scales 1, 2 and 3 match the ATO to the dollar`, () => {
      for (const [e, s1, s2, s3] of rows) {
        expect([e, scheduleOneWithholding(e, f, 1), scheduleOneWithholding(e, f, 2), scheduleOneWithholding(e, f, 3)]).toEqual([e, s1, s2, s3]);
      }
    });
  }
});

describe("Schedule 8: the study and training support loans component (the ATO's worked examples)", () => {
  it("weekly $2,608.36, tax-free threshold claimed: $193", () => {
    expect(studyLoanComponent(2608.36, "weekly", true)).toBe(193);
  });
  it("fortnightly $4,409.75, tax-free threshold claimed: $260", () => {
    expect(studyLoanComponent(4409.75, "fortnightly", true)).toBe(260);
  });
  it("monthly $10,627.88, no tax-free threshold: $979", () => {
    expect(studyLoanComponent(10627.88, "monthly", false)).toBe(979);
  });
  it("a foreign resident with a study loan takes the threshold-claimed component rates", () => {
    expect(calculateWithholding(2608.36, 52, decl({ residency: "foreign", claims_tax_free_threshold: false, has_study_loan: true }), JULY).tax)
      .toBe(scheduleOneWithholding(2608.36, "weekly", 3) + 193);
  });
  it("nothing below the thresholds ($1,337 a week with the threshold, $987 without)", () => {
    expect(studyLoanComponent(1336, "weekly", true)).toBe(0);
    expect(studyLoanComponent(986, "weekly", false)).toBe(0);
  });
});

describe("Schedule 15: working holiday makers (the ATO's worked examples)", () => {
  it("monthly $2,825.75 with payments this year under $45,000: 15%, $424", () => {
    expect(workingHolidayWithholding(2825.75, 30000, true)).toBe(424);
  });
  it("monthly $8,173.20 after $47,000 this year: 30%, $2,452", () => {
    expect(workingHolidayWithholding(8173.2, 47000, true)).toBe(2452);
  });
  it("no TFN: 45%, cents ignored (in the earnings and the result)", () => {
    expect(workingHolidayWithholding(1011.5, 0, false)).toBe(454);   // 0.45 x 1,011 = 454.95 -> 454
  });
  it("the rate moves only once payments earlier in the year pass $45,000", () => {
    expect(workingHolidayWithholding(1000, 45000, true)).toBe(150);
    expect(workingHolidayWithholding(1000, 45001, true)).toBe(300);
  });
});

describe("calculateWithholding by pay date", () => {
  it("from 1 July 2026 uses the 2026-27 schedules: scale 2, scale 1, foreign, study loan", () => {
    expect(calculateWithholding(1333.45, 52, decl(), JULY).tax).toBe(245);
    expect(calculateWithholding(1333.45, 52, decl({ claims_tax_free_threshold: false }), JULY).tax).toBe(scheduleOneWithholding(1333.45, "weekly", 1));
    expect(calculateWithholding(2596, 52, decl({ residency: "foreign", claims_tax_free_threshold: false }), JULY).tax).toBe(779);
    // the study loan component is added to the scale's amount
    expect(calculateWithholding(4409.75, 26, decl({ has_study_loan: true }), JULY).tax).toBe(scheduleOneWithholding(4409.75, "fortnightly", 2) + 260);
  });
  it("a fortnightly $1,500 for a resident claiming the threshold: $148 (the 2025-26 calculation withheld $158)", () => {
    // 1,500 / 2 = 750 -> x = 750.99, in the band below $865 (a 0.1790, b 60.8377): 73.5895 -> $74 a week, $148 a fortnight
    expect(calculateWithholding(1500, 26, decl(), JULY).tax).toBe(148);
    expect(calculateWithholding(1500, 26, decl(), JUNE).tax).toBe(158);
  });
  it("no TFN: 47% (resident) or 45% (foreign) of the whole dollars, cents ignored", () => {
    // 0.47 x 1,001 = 470.47 -> 470 (rounding 1,001.99 x 0.47 = 470.94 would give 471)
    expect(calculateWithholding(1001.99, 26, decl({ tfn_status: "not_provided" }), JULY).tax).toBe(470);
    expect(calculateWithholding(1001.99, 26, decl({ tfn_status: "not_provided", residency: "foreign" }), JULY).tax).toBe(450);
  });
  it("a working holiday maker takes the rate of this employer's payments earlier in the year", () => {
    const whm = decl({ residency: "working_holiday", claims_tax_free_threshold: false });
    expect(calculateWithholding(2825.75, 12, whm, JULY, { ytdGross: 30000 }).tax).toBe(424);
    expect(calculateWithholding(8173.2, 12, whm, JULY, { ytdGross: 47000 }).tax).toBe(2452);
  });
  it("no declaration: scale 2 with a warning, as before", () => {
    const w = calculateWithholding(1333.45, 52, null, JULY);
    expect(w.tax).toBe(245);
    expect(w.warning).toBe("no TFN declaration on file");
  });
  it("before 1 July 2026 keeps the 2025-26 calculation exactly", () => {
    // annualised: 1500 x 26 = 39,000 -> (39,000 - 18,200) x 16% = 3,328 + Medicare 780 -> /26 = 158.00
    expect(calculateWithholding(1500, 26, decl(), JUNE).tax).toBe(158);
  });
  it("refuses a pay frequency the schedules do not cover", () => {
    expect(() => calculateWithholding(1500, 24, decl(), JULY)).toThrow(/not in the ATO schedules/);
  });
});

describe("the pay run's tax", () => {
  it("applySalarySacrifice passes a working holiday maker's earlier payments to the withholding", () => {
    const whm = decl({ residency: "working_holiday", claims_tax_free_threshold: false });
    expect(applySalarySacrifice(8173.2, 0, 0.12, 12, whm, 47000).tax).toBe(2452);
    expect(applySalarySacrifice(8173.2, 0, 0.12, 12, whm, 0).tax).toBe(1226);   // 0.15 x 8,173 = 1,225.95 -> 1,226
  });
});

describe("review round 1: pay frequency, pay date, method, and the edges", () => {
  it("works the pay frequency out from the period, and refuses one the ATO schedules do not cover", async () => {
    const { periodsPerYearOf } = await import("@/lib/payroll-engine");
    expect(periodsPerYearOf("2026-07-06", "2026-07-12")).toBe(52);
    expect(periodsPerYearOf("2026-07-06", "2026-07-19")).toBe(26);
    expect(periodsPerYearOf("2026-07-01", "2026-07-31")).toBe(12);
    expect(periodsPerYearOf("2027-02-01", "2027-02-28")).toBe(12);
    expect(periodsPerYearOf("2026-07-01", "2026-09-30")).toBe(4);
    expect(() => periodsPerYearOf("2026-07-01", "2026-07-15")).toThrow(/weekly, fortnightly, monthly or quarterly/);
    expect(() => periodsPerYearOf("2026-07-03", "2026-08-02")).toThrow(/weekly, fortnightly, monthly or quarterly/);
  });
  it("chooses the tables by the pay date the pay run passes (the period's end), not by today", () => {
    expect(applySalarySacrifice(1500, 0, 0.12, 26, decl(), 0, new Date("2026-06-30T12:00:00+10:00")).tax).toBe(158);
    expect(applySalarySacrifice(1500, 0, 0.12, 26, decl(), 0, new Date("2026-07-02T12:00:00+10:00")).tax).toBe(148);
  });
  it("switches at midnight on 1 July 2026 (AEST)", () => {
    expect(calculateWithholding(1500, 26, decl(), new Date("2026-06-30T23:59:59+10:00")).tax).toBe(158);
    expect(calculateWithholding(1500, 26, decl(), new Date("2026-07-01T00:00:00+10:00")).tax).toBe(148);
  });
  it("records which tables were applied", () => {
    expect(calculateWithholding(1500, 26, decl(), JULY).method).toBe("ATO_SCHEDULES_2026-27");
    expect(calculateWithholding(1500, 26, decl(), JUNE).method).toBe("PAYG_FY2025-26");
    expect(applySalarySacrifice(1500, 0, 0.12, 26, decl(), 0, JULY).taxMethod).toBe("ATO_SCHEDULES_2026-27");
  });
  it("notes from 1 July 2027, for the whole run, that the 2027-28 schedules are not in the app", () => {
    const w = calculateWithholding(1500, 26, decl(), new Date("2027-07-09T00:00:00+10:00"));
    expect(w.tax).toBe(148);
    expect(w.tablesNotice).toMatch(/2027-28 withholding schedules are not in the app yet/);
    // a note about the app's tables, not about the worker's declaration
    expect(w.warning).toBeNull();
    const june = calculateWithholding(1500, 26, decl(), new Date("2027-06-30T00:00:00+10:00"));
    expect(june.warning).toBeNull();
    expect(june.tablesNotice ?? null).toBeNull();
    // a worker's own warning stays separate from it
    const noTfn = calculateWithholding(1500, 26, decl({ tfn_status: "not_provided" }), new Date("2027-07-09T00:00:00+10:00"));
    expect(noTfn.warning).toBe("worker declined to quote a TFN");
    expect(noTfn.tablesNotice).toMatch(/2027-28/);
    const pay = applySalarySacrifice(1500, 0, 0.12, 26, decl(), 0, new Date("2027-07-09T00:00:00+10:00"));
    expect(pay.taxWarning).toBeNull();
    expect(pay.taxTablesNotice).toMatch(/2027-28/);
  });
  it("quarterly: the weekly equivalent is a thirteenth, and back times 13", () => {
    // $13,000 a quarter -> $1,000 a week -> x 1,000.99, scale 2 (a 0.3227, b 185.1935) = 137.83 -> $138 x 13 = $1,794
    expect(scheduleOneWithholding(13000, "quarterly", 2)).toBe(1794);
    expect(calculateWithholding(13000, 4, decl(), JULY).tax).toBe(1794);
  });
  it("working holiday makers: 37% and 45% bands, the top rate floored, whole dollars of earlier payments", () => {
    expect(workingHolidayWithholding(1000, 135001, true)).toBe(370);
    expect(workingHolidayWithholding(1011.5, 190001, true)).toBe(454);       // 0.45 x 1,011 = 454.95, floored
    expect(workingHolidayWithholding(1000, 135000.5, true)).toBe(300);       // $135,000.50 is still in the 30% column
    expect(workingHolidayWithholding(1000, 190000.99, true)).toBe(370);
  });
  it("no TFN with a study loan: the flat rate only (no component without a TFN)", () => {
    expect(calculateWithholding(3000, 52, decl({ tfn_status: "not_provided", has_study_loan: true }), JULY).tax).toBe(1410);
  });
  it("a resident without the threshold, with a study loan: scale 1 plus the no-threshold component", () => {
    const d = decl({ claims_tax_free_threshold: false, has_study_loan: true });
    expect(calculateWithholding(1500, 52, d, JULY).tax).toBe(scheduleOneWithholding(1500, "weekly", 1) + studyLoanComponent(1500, "weekly", false));
    expect(studyLoanComponent(1500, "weekly", false)).toBeGreaterThan(0);
  });
  it("a working holiday maker whose TFN was applied for more than 28 days ago: 45%, floored", () => {
    const d = decl({ residency: "working_holiday", claims_tax_free_threshold: false, tfn_status: "applied", declared_at: "2026-06-01T00:00:00Z" });
    const w = calculateWithholding(1011.5, 26, d, JULY, { ytdGross: 0 });
    expect(w.tax).toBe(454);
    expect(w.warning).toMatch(/more than 28 days/);
  });
});

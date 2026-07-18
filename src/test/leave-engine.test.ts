import { describe, it, expect } from "vitest";
import {
  leaveKindForType,
  fteFactor,
  businessDaysBetween,
  leaveRequestHours,
  accruedHours,
  computeLeaveBalances,
  ENTITLEMENT_HOURS_PER_YEAR,
  STANDARD_DAY_HOURS,
} from "@/lib/leave-engine";

describe("leaveKindForType", () => {
  it("maps enum values to balance kinds", () => {
    expect(leaveKindForType("annual")).toBe("annual");
    expect(leaveKindForType("sick")).toBe("personal");
    expect(leaveKindForType("personal")).toBe("personal");
    expect(leaveKindForType("long_service")).toBe("long_service");
    expect(leaveKindForType("unpaid")).toBeNull();
  });
});

describe("fteFactor", () => {
  it("full-time 1, part-time 0.5, casual 0", () => {
    expect(fteFactor("full_time")).toBe(1);
    expect(fteFactor("part_time")).toBe(0.5);
    expect(fteFactor("casual")).toBe(0);
    expect(fteFactor(null)).toBe(1);
  });
});

describe("businessDaysBetween", () => {
  it("counts weekdays inclusively, excludes weekends", () => {
    // Mon 2026-07-13 .. Fri 2026-07-17 = 5 business days
    expect(businessDaysBetween("2026-07-13", "2026-07-17")).toBe(5);
    // includes the weekend → still 5
    expect(businessDaysBetween("2026-07-13", "2026-07-19")).toBe(5);
  });
  it("excludes supplied public holidays", () => {
    expect(businessDaysBetween("2026-07-13", "2026-07-17", ["2026-07-15"])).toBe(4);
  });
  it("returns 0 for reversed or invalid ranges", () => {
    expect(businessDaysBetween("2026-07-17", "2026-07-13")).toBe(0);
    expect(businessDaysBetween("bad", "2026-07-17")).toBe(0);
  });
});

describe("leaveRequestHours", () => {
  it("full-time 5-day week = 38h", () => {
    expect(leaveRequestHours("2026-07-13", "2026-07-17", 1)).toBeCloseTo(5 * STANDARD_DAY_HOURS);
  });
  it("part-time halves the hours", () => {
    expect(leaveRequestHours("2026-07-13", "2026-07-17", 0.5)).toBeCloseTo(5 * STANDARD_DAY_HOURS * 0.5);
  });
});

describe("accruedHours", () => {
  it("full-time accrues 4 weeks annual over one year", () => {
    const h = accruedHours("annual", "2025-07-19", "2026-07-19", 1);
    expect(h).toBeCloseTo(ENTITLEMENT_HOURS_PER_YEAR.annual, 0); // ~152
  });
  it("part-time accrues pro-rata", () => {
    const ft = accruedHours("annual", "2025-07-19", "2026-07-19", 1);
    const pt = accruedHours("annual", "2025-07-19", "2026-07-19", 0.5);
    expect(pt).toBeCloseTo(ft * 0.5, 1);
  });
  it("casual (fte 0) accrues nothing", () => {
    expect(accruedHours("annual", "2020-01-01", "2026-07-19", 0)).toBe(0);
  });
  it("nothing before hire date", () => {
    expect(accruedHours("annual", "2027-01-01", "2026-07-19", 1)).toBe(0);
  });
});

describe("computeLeaveBalances", () => {
  it("accrued minus approved-taken = balance", () => {
    const balances = computeLeaveBalances(
      { hireDate: "2024-07-19", employmentType: "full_time" }, // 2 years service
      [
        { type: "annual", start_date: "2026-01-05", end_date: "2026-01-09", status: "approved" }, // 5 days = 38h
        { type: "sick", start_date: "2026-03-02", end_date: "2026-03-03", status: "approved" },    // 2 days = 15.2h
        { type: "annual", start_date: "2026-04-06", end_date: "2026-04-10", status: "pending" },   // ignored (pending)
      ],
      "2026-07-19",
    );
    const annual = balances.find((b) => b.kind === "annual")!;
    const personal = balances.find((b) => b.kind === "personal")!;
    expect(annual.accruedHours).toBeCloseTo(ENTITLEMENT_HOURS_PER_YEAR.annual * 2, 0); // ~304
    expect(annual.takenHours).toBeCloseTo(5 * STANDARD_DAY_HOURS); // 38 (pending not counted)
    expect(annual.balanceHours).toBeCloseTo(annual.accruedHours - annual.takenHours, 1);
    expect(personal.takenHours).toBeCloseTo(2 * STANDARD_DAY_HOURS); // 15.2
  });
});

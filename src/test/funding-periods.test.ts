// Funding-period auto-split — the writer's side of the E1 claim gate.
//
// Pinned guarantees: a range is cut at every period boundary; days outside all
// periods form their own (warn-only) segments; quantity/hours/total apportion
// by days with largest remainder so every column reassembles the original
// exactly — no cent, hour or unit appears or vanishes in the split.
import { describe, expect, it } from "vitest";
import { apportionClaim, splitRangeByPeriods, type PeriodLike } from "@/lib/funding-periods";

const P1: PeriodLike = { id: "p1", period_start: "2026-07-01", period_end: "2026-09-30" };
const P2: PeriodLike = { id: "p2", period_start: "2026-10-01", period_end: "2026-12-31" };

describe("splitRangeByPeriods", () => {
  it("a range inside one period is one segment", () => {
    const segs = splitRangeByPeriods("2026-08-01", "2026-08-07", [P1, P2]);
    expect(segs).toEqual([{ from: "2026-08-01", to: "2026-08-07", periodId: "p1", days: 7 }]);
  });

  it("a range across a boundary cuts exactly at it", () => {
    const segs = splitRangeByPeriods("2026-09-28", "2026-10-04", [P1, P2]);
    expect(segs).toEqual([
      { from: "2026-09-28", to: "2026-09-30", periodId: "p1", days: 3 },
      { from: "2026-10-01", to: "2026-10-04", periodId: "p2", days: 4 },
    ]);
  });

  it("days before any period form a null-period segment", () => {
    const segs = splitRangeByPeriods("2026-06-29", "2026-07-02", [P1, P2]);
    expect(segs).toEqual([
      { from: "2026-06-29", to: "2026-06-30", periodId: null, days: 2 },
      { from: "2026-07-01", to: "2026-07-02", periodId: "p1", days: 2 },
    ]);
  });

  it("no periods at all → one null segment covering the range", () => {
    const segs = splitRangeByPeriods("2026-08-01", "2026-08-03", []);
    expect(segs).toEqual([{ from: "2026-08-01", to: "2026-08-03", periodId: null, days: 3 }]);
  });

  it("reversed dates are normalised", () => {
    const segs = splitRangeByPeriods("2026-08-07", "2026-08-01", [P1]);
    expect(segs[0].from).toBe("2026-08-01");
  });
});

describe("apportionClaim", () => {
  it("splits by days and reassembles every column exactly", () => {
    const segs = splitRangeByPeriods("2026-09-28", "2026-10-04", [P1, P2]); // 3 + 4 days
    const parts = apportionClaim(segs, { quantity: 21, hours: 21, total: 1545.18 });
    expect(parts).toHaveLength(2);
    expect(parts[0].quantity + parts[1].quantity).toBe(21);
    expect(parts[0].hours! + parts[1].hours!).toBe(21);
    expect(Math.round((parts[0].total + parts[1].total) * 100)).toBe(154518);
    expect(parts[0].quantity).toBe(9); // 21 × 3/7
    expect(parts[1].quantity).toBe(12);
  });

  it("cents that do not divide evenly go to the largest remainder", () => {
    const segs = splitRangeByPeriods("2026-09-30", "2026-10-01", [P1, P2]); // 1 + 1 day
    const parts = apportionClaim(segs, { quantity: 1, hours: null, total: 100.01 });
    const cents = parts.map((p) => Math.round(p.total * 100));
    expect(cents[0] + cents[1]).toBe(10001);
    expect(Math.abs(cents[0] - cents[1])).toBe(1);
    expect(parts[0].hours).toBeNull();
  });

  it("null-period days still receive their proportional share", () => {
    const segs = splitRangeByPeriods("2026-06-30", "2026-07-01", [P1]);
    const parts = apportionClaim(segs, { quantity: 2, hours: 2, total: 200 });
    expect(parts[0].periodId).toBeNull();
    expect(parts[0].total).toBe(100);
    expect(parts[1].periodId).toBe("p1");
  });
});

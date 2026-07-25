import { describe, it, expect } from "vitest";
import { quarterRef, recentQuarters, buildQfrCsv, type QfrSnapshot } from "@/lib/qfr";

describe("quarterRef", () => {
  it("builds calendar-quarter bounds + labels", () => {
    expect(quarterRef(2026, 0)).toMatchObject({ key: "2026-Q1", start: "2026-01-01", end: "2026-03-31", label: "Jan–Mar 2026" });
    expect(quarterRef(2026, 2)).toMatchObject({ key: "2026-Q3", start: "2026-07-01", end: "2026-09-30" });
    expect(quarterRef(2026, 3)).toMatchObject({ key: "2026-Q4", start: "2026-10-01", end: "2026-12-31" });
  });
  it("handles February leap vs non-leap end-of-quarter days", () => {
    expect(quarterRef(2024, 0).end).toBe("2024-03-31"); // Q1 ends in March regardless
    expect(quarterRef(2025, 1).end).toBe("2025-06-30"); // Q2 ends 30 Jun
  });
});

describe("recentQuarters", () => {
  it("returns the anchor quarter first, then walks backwards across a year boundary", () => {
    const qs = recentQuarters("2026-02-15", 5); // Feb → Q1 2026
    expect(qs[0].key).toBe("2026-Q1");
    expect(qs[1].key).toBe("2025-Q4");
    expect(qs[2].key).toBe("2025-Q3");
    expect(qs).toHaveLength(5);
  });
  it("anchors correctly mid-year", () => {
    expect(recentQuarters("2026-08-01", 1)[0].key).toBe("2026-Q3");
  });
});

describe("buildQfrCsv", () => {
  const snap: QfrSnapshot = {
    quarterLabel: "Jul–Sep 2026", periodStart: "2026-07-01", periodEnd: "2026-09-30",
    revenueTotal: 12000.5, expensesTotal: 4000, rnHours: 120.4, enHours: 60, pcwHours: 300.25,
    totalCareHours: 480.65, totalLabourCost: 30500, notes: [],
  };
  it("emits Field,Value with the net result computed", () => {
    const csv = buildQfrCsv(snap);
    const lines = csv.split("\n");
    expect(lines[0]).toBe("Field,Value");
    expect(csv).toContain("NetResult,8000.5");
    expect(csv).toContain("TotalRevenue,12000.5");
    expect(csv).toContain("RN_CareHours,120.4");
    expect(csv).toContain("TotalLabourCost,30500");
  });
  it("escapes a label/value containing a comma", () => {
    const csv = buildQfrCsv({ ...snap, quarterLabel: "Jul, Aug, Sep" });
    expect(csv).toContain('"Jul, Aug, Sep"');
  });
});

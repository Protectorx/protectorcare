import { describe, it, expect } from "vitest";
import {
  NOT_COMPUTABLE,
  NOT_COMPUTABLE_TITLE,
  NOT_COMPUTABLE_CLASS,
  toFiniteNumber,
  isComputable,
  safeRate,
  safePercent,
  safeAverage,
  safeSum,
  roundTo,
  formatMetric,
  formatPercent,
  formatRating,
  formatCurrency,
  metricDisplay,
} from "@/lib/metric-format";

// The contract: nothing in here may ever turn "no data" into a confident number.

describe("toFiniteNumber / isComputable", () => {
  it("accepts finite numbers and numeric strings (Postgres numerics arrive as strings)", () => {
    expect(toFiniteNumber(0)).toBe(0);
    expect(toFiniteNumber(-4.5)).toBe(-4.5);
    expect(toFiniteNumber("12.5")).toBe(12.5);
    expect(toFiniteNumber(" 7 ")).toBe(7);
  });
  it("rejects null, undefined, NaN, Infinity, empty and non-numeric strings, objects", () => {
    for (const bad of [null, undefined, NaN, Infinity, -Infinity, "", "   ", "abc", {}, [], true]) {
      expect(toFiniteNumber(bad)).toBeNull();
    }
  });
  it("isComputable is true only for finite numbers (zero included)", () => {
    expect(isComputable(0)).toBe(true);
    expect(isComputable(-1)).toBe(true);
    expect(isComputable(NaN)).toBe(false);
    expect(isComputable(Infinity)).toBe(false);
    expect(isComputable(null)).toBe(false);
    expect(isComputable(undefined)).toBe(false);
    expect(isComputable("5")).toBe(false);
  });
});

describe("safeRate / safePercent", () => {
  it("0/0 is not computable (never NaN)", () => {
    expect(safeRate(0, 0)).toBeNull();
    expect(safePercent(0, 0)).toBeNull();
  });
  it("n/0 is not computable (never Infinity)", () => {
    expect(safeRate(5, 0)).toBeNull();
    expect(safeRate(-5, 0)).toBeNull();
    expect(safePercent(7, 0)).toBeNull();
  });
  it("0/n is a real zero", () => {
    expect(safeRate(0, 5)).toBe(0);
    expect(safePercent(0, 5)).toBe(0);
  });
  it("null / undefined / NaN / Infinity on either side is not computable", () => {
    expect(safeRate(null, 5)).toBeNull();
    expect(safeRate(5, null)).toBeNull();
    expect(safeRate(undefined, 5)).toBeNull();
    expect(safeRate(5, undefined)).toBeNull();
    expect(safeRate(NaN, 5)).toBeNull();
    expect(safeRate(5, NaN)).toBeNull();
    expect(safeRate(Infinity, 5)).toBeNull();
    expect(safeRate(5, Infinity)).toBeNull();
  });
  it("negative values are computable (a negative margin is real)", () => {
    expect(safeRate(-5, 10)).toBe(-0.5);
    expect(safeRate(5, -10)).toBe(-0.5);
    expect(safePercent(-1, 4)).toBe(-25);
  });
  it("accepts numeric strings and rejects empty / non-numeric ones", () => {
    expect(safeRate("3", "4")).toBe(0.75);
    expect(safePercent("1", "4")).toBe(25);
    expect(safeRate("", 4)).toBeNull();
    expect(safeRate("abc", 4)).toBeNull();
  });
  it("computes the ordinary case", () => {
    expect(safeRate(1, 4)).toBe(0.25);
    expect(safePercent(3, 4)).toBe(75);
  });
});

describe("safeAverage / safeSum", () => {
  it("empty or missing sets are not computable", () => {
    expect(safeAverage([])).toBeNull();
    expect(safeAverage(null)).toBeNull();
    expect(safeAverage(undefined)).toBeNull();
    expect(safeSum([])).toBeNull();
    expect(safeSum(null)).toBeNull();
  });
  it("a set with no finite values is not computable (nulls are not zeros)", () => {
    expect(safeAverage([null, undefined, NaN, ""])).toBeNull();
    expect(safeSum([null, undefined])).toBeNull();
  });
  it("skips non-finite entries rather than counting them as 0", () => {
    expect(safeAverage([1, null, 3])).toBe(2);
    expect(safeAverage([2, NaN, 4, Infinity])).toBe(3);
    expect(safeSum([1, null, 2])).toBe(3);
  });
  it("computes the ordinary case, including a real zero", () => {
    expect(safeAverage([1, 2, 3])).toBe(2);
    expect(safeAverage(["4", "6"])).toBe(5);
    expect(safeAverage([-2, 2])).toBe(0);
    expect(safeSum([0])).toBe(0);
    expect(safeSum([1.5, 2.5])).toBe(4);
  });
});

describe("roundTo", () => {
  it("rounds on the decimal the human sees, not the binary approximation", () => {
    expect(roundTo(1.005, 2)).toBe(1.01); // (1.005).toFixed(2) === "1.00"
    expect(roundTo(2.675, 2)).toBe(2.68);
    expect(roundTo(2.5)).toBe(3);
    expect(roundTo(66.666, 1)).toBe(66.7);
  });
  it("handles negatives, zero and negative zero", () => {
    expect(roundTo(-12.34, 1)).toBe(-12.3);
    expect(Object.is(roundTo(-0.4), 0)).toBe(true);
    expect(roundTo(0, 2)).toBe(0);
  });
  it("passes non-finite values through unchanged", () => {
    expect(roundTo(NaN)).toBeNaN();
    expect(roundTo(Infinity)).toBe(Infinity);
  });
  it("handles exponent-notation doubles without producing NaN", () => {
    expect(roundTo(1e-7, 2)).toBe(0);
    expect(roundTo(1.5e21, 0)).toBe(1.5e21);
  });
});

describe("formatMetric", () => {
  it("renders the placeholder for anything not computable", () => {
    for (const bad of [null, undefined, NaN, Infinity, -Infinity, "", "abc"]) {
      expect(formatMetric(bad as never)).toBe(NOT_COMPUTABLE);
    }
    expect(formatMetric(null, { placeholder: "n/a" })).toBe("n/a");
  });
  it("zero is a real value", () => {
    expect(formatMetric(0)).toBe("0");
    expect(formatMetric(0, { decimals: 2, prefix: "$" })).toBe("$0.00");
  });
  it("applies unit, prefix, decimals and grouping", () => {
    expect(formatMetric(1234.5, { decimals: 1, unit: "h" })).toBe("1,234.5h");
    expect(formatMetric(1234.567)).toBe("1,234.57");
    expect(formatMetric(5)).toBe("5");
    expect(formatMetric(12, { decimals: 2, prefix: "$" })).toBe("$12.00");
    expect(formatMetric("42.1", { decimals: 0 })).toBe("42");
  });
  it("puts the minus sign before the prefix and never signs zero", () => {
    expect(formatMetric(-3.456, { decimals: 2, unit: "h" })).toBe("-3.46h");
    expect(formatMetric(-1234.5, { decimals: 2, prefix: "$" })).toBe("-$1,234.50");
    expect(formatMetric(12, { sign: true, unit: "pp" })).toBe("+12pp");
    expect(formatMetric(-12, { sign: true, unit: "pp" })).toBe("-12pp");
    expect(formatMetric(0, { sign: true })).toBe("0");
  });
  it("rounds decimal-correctly", () => {
    expect(formatMetric(1.005, { decimals: 2 })).toBe("1.01");
    expect(formatMetric(2.5, { decimals: 0 })).toBe("3");
  });
});

describe("formatPercent", () => {
  it("renders the placeholder for 0/0-style inputs instead of NaN%, Infinity% or 100%", () => {
    expect(formatPercent(safePercent(0, 0))).toBe(NOT_COMPUTABLE);
    expect(formatPercent(NaN)).toBe(NOT_COMPUTABLE);
    expect(formatPercent(Infinity)).toBe(NOT_COMPUTABLE);
    expect(formatPercent(null)).toBe(NOT_COMPUTABLE);
    expect(formatPercent(undefined)).toBe(NOT_COMPUTABLE);
  });
  it("formats 0-100 values with a whole-number default and optional decimals", () => {
    expect(formatPercent(0)).toBe("0%");
    expect(formatPercent(66.666)).toBe("67%");
    expect(formatPercent(66.666, { decimals: 1 })).toBe("66.7%");
    expect(formatPercent(100)).toBe("100%");
    expect(formatPercent("42")).toBe("42%");
    expect(formatPercent(2.5)).toBe("3%");
  });
  it("accepts a 0-1 ratio (recharts percent / safeRate) with ratio: true", () => {
    expect(formatPercent(0.5, { ratio: true })).toBe("50%");
    expect(formatPercent(safeRate(1, 3), { ratio: true, decimals: 1 })).toBe("33.3%");
    expect(formatPercent(NaN, { ratio: true })).toBe(NOT_COMPUTABLE);
  });
  it("handles negatives and signed deltas", () => {
    expect(formatPercent(-12.34, { decimals: 1 })).toBe("-12.3%");
    expect(formatPercent(4, { sign: true })).toBe("+4%");
  });
});

describe("formatRating", () => {
  it("never renders a rating for missing data", () => {
    expect(formatRating(null)).toBe(NOT_COMPUTABLE);
    expect(formatRating(NaN)).toBe(NOT_COMPUTABLE);
    expect(formatRating(safeAverage([]))).toBe(NOT_COMPUTABLE);
  });
  it("formats x/max with one decimal by default", () => {
    expect(formatRating(4.25)).toBe("4.3/5");
    expect(formatRating(5)).toBe("5.0/5");
    expect(formatRating(3, { decimals: 0, max: 10 })).toBe("3/10");
  });
});

describe("formatCurrency", () => {
  it("renders the placeholder for missing values and $0.00 for a real zero", () => {
    expect(formatCurrency(null)).toBe(NOT_COMPUTABLE);
    expect(formatCurrency(NaN)).toBe(NOT_COMPUTABLE);
    expect(formatCurrency(0)).toBe("$0.00");
  });
  it("formats en-AU AUD with grouping, decimals and negatives", () => {
    expect(formatCurrency(1234.5)).toBe("$1,234.50");
    expect(formatCurrency(1234.5, { decimals: 0 })).toBe("$1,235");
    expect(formatCurrency(-5)).toBe("-$5.00");
    expect(formatCurrency("19.999")).toBe("$20.00");
  });
});

describe("metricDisplay", () => {
  it("returns the muted, titled placeholder when not computable", () => {
    expect(metricDisplay(null)).toEqual({ text: NOT_COMPUTABLE, computable: false, title: NOT_COMPUTABLE_TITLE, className: NOT_COMPUTABLE_CLASS });
    expect(metricDisplay(NaN, undefined, "No shifts yet").title).toBe("No shifts yet");
  });
  it("returns the formatted text with no title or muted class when computable", () => {
    expect(metricDisplay(42, (n) => `${n}%`)).toEqual({ text: "42%", computable: true, title: undefined, className: "" });
    expect(metricDisplay(0).text).toBe("0");
  });
  it("uses semantic tokens only for the muted style (Modernist design system)", () => {
    expect(NOT_COMPUTABLE_CLASS).not.toMatch(/(gray|slate|zinc|neutral|stone|red|amber|green|blue)-\d{2,3}/);
  });
});

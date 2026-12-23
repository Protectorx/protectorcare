import { describe, expect, it } from "vitest";
import {
  BUDGET_PRESETS,
  defaultBudgetFor,
  formatCents,
  hoursAndMinutes,
  occurrences,
  summariseBudget,
  supportCostCents,
  toCents,
  totalUnits,
  whatBudgetBuys,
} from "@/lib/ndis-budget-calculator";
import { priceFor, type CatalogueItem } from "@/lib/ndis-price-catalogue";

// 01_011_0107_1_1, Assistance With Self-Care Activities - Standard - Weekday Daytime, 2026-27 price limits
const SELF_CARE_WEEKDAY: CatalogueItem = {
  itemNumber: "01_011_0107_1_1",
  itemName: "Assistance With Self-Care Activities - Standard - Weekday Daytime",
  registrationGroup: "0107",
  category: "1",
  unit: "H",
  quotable: false,
  national: 73.58,
  remote: 103.01,
  veryRemote: 110.37,
  effectiveFrom: "2026-07-01",
  version: "2026-27",
};

describe("occurrences", () => {
  it("counts a year as 52 weeks, 26 fortnights or 12 months", () => {
    expect(occurrences("weekly", 12)).toBe(52);
    expect(occurrences("fortnightly", 12)).toBe(26);
    expect(occurrences("monthly", 12)).toBe(12);
    expect(occurrences("weekly", 3)).toBe(13);
    expect(occurrences("fortnightly", 6)).toBe(13);
  });

  it("allows part-weeks for months that are not a quarter", () => {
    expect(occurrences("weekly", 1)).toBeCloseTo(4.3333, 4);
    expect(occurrences("weekly", 5)).toBeCloseTo(21.6667, 4);
  });

  it("is once for a one-off, and nothing for no months", () => {
    expect(occurrences("once", 12)).toBe(1);
    expect(occurrences("once", 0)).toBe(1);
    expect(occurrences("weekly", 0)).toBe(0);
    expect(occurrences("weekly", -3)).toBe(0);
    expect(occurrences("monthly", Number.NaN)).toBe(0);
  });
});

describe("supportCostCents", () => {
  it("is rate x units x times, in cents", () => {
    // 2 hours a week for a year at $73.58: 104 hours, $7,652.32
    expect(supportCostCents({ rate: 73.58, quantity: 2, frequency: "weekly", months: 12 })).toBe(765_232);
    // 1.5 hours a fortnight for 6 months at $193.99: 19.5 hours, $3,782.81 (3782.805 rounds up)
    expect(supportCostCents({ rate: 193.99, quantity: 1.5, frequency: "fortnightly", months: 6 })).toBe(378_281);
    // once: a single assessment of 3 hours
    expect(supportCostCents({ rate: 193.99, quantity: 3, frequency: "once", months: 12 })).toBe(58_197);
  });

  it("rounds once, at the end, not per week", () => {
    // weekly for 1 month at $73.58 x 1 h: 4.3333 weeks -> $318.85 (318.8466...), not 4 x or 5 x
    expect(supportCostCents({ rate: 73.58, quantity: 1, frequency: "weekly", months: 1 })).toBe(31_885);
  });

  it("is not thrown by floating point", () => {
    // 0.1 h x 3 times at $10.00 is $3.00 exactly
    expect(supportCostCents({ rate: 10, quantity: 0.1, frequency: "monthly", months: 3 })).toBe(300);
    expect(toCents(0.1 + 0.2)).toBe(30);
    expect(toCents(1.005)).toBe(101);
  });

  it("counts missing, zero or negative inputs as nothing", () => {
    expect(supportCostCents({ rate: 0, quantity: 2, frequency: "weekly", months: 12 })).toBe(0);
    expect(supportCostCents({ rate: 73.58, quantity: -1, frequency: "weekly", months: 12 })).toBe(0);
    expect(supportCostCents({ rate: Number.NaN, quantity: 2, frequency: "weekly", months: 12 })).toBe(0);
    expect(supportCostCents({ rate: 73.58, quantity: 2, frequency: "weekly", months: 0 })).toBe(0);
  });

  it("totals the units over the period", () => {
    expect(totalUnits({ quantity: 2, frequency: "weekly", months: 12 })).toBe(104);
    expect(totalUnits({ quantity: 1, frequency: "weekly", months: 5 })).toBe(21.6667);
  });
});

describe("region", () => {
  it("costs the same support at the region's price limit", () => {
    const cost = (region: "national" | "remote" | "very_remote") =>
      supportCostCents({ rate: priceFor(SELF_CARE_WEEKDAY, region)!, quantity: 2, frequency: "weekly", months: 12 });
    expect(cost("national")).toBe(765_232); // 104 h x $73.58
    expect(cost("remote")).toBe(1_071_304); // 104 h x $103.01
    expect(cost("very_remote")).toBe(1_147_848); // 104 h x $110.37
  });

  it("falls back to the national limit where a region has none, as claim validation does", () => {
    const nationalOnly = { ...SELF_CARE_WEEKDAY, remote: null, veryRemote: null };
    expect(priceFor(nationalOnly, "remote")).toBe(73.58);
    expect(priceFor(nationalOnly, "very_remote")).toBe(73.58);
  });

  it("has no price where the catalogue sets none", () => {
    const quotable = { ...SELF_CARE_WEEKDAY, national: null, remote: null, veryRemote: null, quotable: true };
    expect(priceFor(quotable, "national")).toBeNull();
    expect(priceFor(quotable, "very_remote")).toBeNull();
  });
});

describe("summariseBudget", () => {
  it("is within budget, with what is left", () => {
    const s = summariseBudget(10_000, [765_232]);
    expect(s).toEqual({ fundingCents: 1_000_000, costCents: 765_232, leftCents: 234_768, used: 0.765232, status: "within" });
  });

  it("is near the limit from 90% used, and at exactly 100%", () => {
    expect(summariseBudget(100, [9_000]).status).toBe("near");
    expect(summariseBudget(100, [8_999]).status).toBe("within");
    expect(summariseBudget(100, [10_000]).status).toBe("near");
    expect(summariseBudget(100, [10_000]).leftCents).toBe(0);
  });

  it("is over when the supports cost more than the funding, with a negative balance", () => {
    const s = summariseBudget(5_000, [765_232]);
    expect(s.status).toBe("over");
    expect(s.leftCents).toBe(-265_232);
    expect(s.used).toBeCloseTo(1.5305, 4);
  });

  it("adds several supports, and treats no funding as over once anything costs", () => {
    expect(summariseBudget(1_000, [30_000, 40_000, 20_000]).costCents).toBe(90_000);
    expect(summariseBudget(0, []).status).toBe("within");
    expect(summariseBudget(0, [1]).status).toBe("over");
    expect(summariseBudget(0, [1]).used).toBeNull();
  });
});

describe("whatBudgetBuys (reverse mode)", () => {
  it("gives the hours a budget pays for, rounded down so they never cost more", () => {
    const r = whatBudgetBuys({ budget: 10_000, rate: 73.58 });
    expect(r.units).toBe(135.9); // 135.906...
    expect(r.spentCents).toBe(999_952); // 135.9 x $73.58 = $9,999.52
    expect(r.leftCents).toBe(48);
    expect(r.sessions).toBeNull();
  });

  it("counts whole sessions and what is left after them", () => {
    // $5,000 of therapy at $193.99, 1-hour sessions: 25 sessions ($4,849.75), $150.25 left
    const r = whatBudgetBuys({ budget: 5_000, rate: 193.99, sessionLength: 1 });
    expect(r.sessions).toBe(25);
    expect(r.spentCents).toBe(484_975);
    expect(r.leftCents).toBe(15_025);
    // 1.5-hour sessions: 17 ($4,946.75)
    expect(whatBudgetBuys({ budget: 5_000, rate: 193.99, sessionLength: 1.5 }).sessions).toBe(17);
  });

  it("spreads them across the plan's weeks", () => {
    // $20,000 at $73.58 over 12 months: 271.81 h, 5.22 h a week; 3-hour shifts: 90 shifts, 1 a week
    const r = whatBudgetBuys({ budget: 20_000, rate: 73.58, sessionLength: 3, months: 12, frequency: "weekly" });
    expect(r.units).toBe(271.81);
    expect(r.unitsPerPeriod).toBe(5.22);
    expect(r.sessions).toBe(90);
    expect(r.sessionsPerPeriod).toBe(1);
    expect(r.periodsBetweenSessions).toBeNull();
  });

  it("says how far apart sessions are when there is less than one a week", () => {
    // $10,000 at $73.58 in 4-hour sessions: 33 sessions over 52 weeks, one about every 1.6 weeks
    const r = whatBudgetBuys({ budget: 10_000, rate: 73.58, sessionLength: 4, months: 12, frequency: "weekly" });
    expect(r.sessions).toBe(33);
    expect(r.spentCents).toBe(971_256);
    expect(r.leftCents).toBe(28_744);
    expect(r.sessionsPerPeriod).toBe(0);
    expect(r.periodsBetweenSessions).toBe(1.6);
    // monthly over 12 months: 33 sessions, 2 a month
    expect(whatBudgetBuys({ budget: 10_000, rate: 73.58, sessionLength: 4, months: 12, frequency: "monthly" })).toMatchObject({
      sessionsPerPeriod: 2,
      periodsBetweenSessions: null,
    });
  });

  it("buys more in national pricing than in remote areas", () => {
    const at = (region: "national" | "remote" | "very_remote") =>
      whatBudgetBuys({ budget: 10_000, rate: priceFor(SELF_CARE_WEEKDAY, region)! }).units;
    expect(at("national")).toBe(135.9);
    expect(at("remote")).toBe(97.07); // 10000 / 103.01 = 97.078...
    expect(at("very_remote")).toBe(90.6); // 10000 / 110.37 = 90.604...
  });

  it("never counts a session the budget does not fully cover", () => {
    // a budget one cent short of 3 sessions of 1.5 h at $73.58 ($110.37 each, $331.11 for 3)
    expect(whatBudgetBuys({ budget: 331.1, rate: 73.58, sessionLength: 1.5 })).toMatchObject({ sessions: 2, spentCents: 22_074, leftCents: 11_036 });
    expect(whatBudgetBuys({ budget: 331.11, rate: 73.58, sessionLength: 1.5 })).toMatchObject({ sessions: 3, spentCents: 33_111, leftCents: 0 });
    // large sessions too
    expect(whatBudgetBuys({ budget: 99_999.99, rate: 33_333.33, sessionLength: 1 })).toMatchObject({ sessions: 3, leftCents: 0 });
    expect(whatBudgetBuys({ budget: 99_999.98, rate: 33_333.33, sessionLength: 1 }).sessions).toBe(2);
  });

  it("buys exactly what divides evenly, and nothing at no rate", () => {
    expect(whatBudgetBuys({ budget: 100, rate: 25 }).units).toBe(4);
    expect(whatBudgetBuys({ budget: 100, rate: 25, sessionLength: 2 }).sessions).toBe(2);
    expect(whatBudgetBuys({ budget: 100, rate: 0 })).toMatchObject({ units: 0, spentCents: 0, leftCents: 10_000 });
    expect(whatBudgetBuys({ budget: -5, rate: 10 }).units).toBe(0);
  });
});

describe("defaultBudgetFor", () => {
  const budgets = [
    { id: "a", preset: "daily_living" },
    { id: "b", preset: "core" },
    { id: "c", preset: null },
  ];
  it("picks the budget that pays for the item's catalogue category", () => {
    expect(defaultBudgetFor(budgets, "1")?.id).toBe("b");
    expect(defaultBudgetFor(budgets, "4")?.id).toBe("b");
    expect(defaultBudgetFor(budgets, "15")?.id).toBe("a");
  });
  it("falls back to the first budget", () => {
    expect(defaultBudgetFor(budgets, "7")?.id).toBe("a");
    expect(defaultBudgetFor(budgets, null)?.id).toBe("a");
    expect(defaultBudgetFor([], "1")).toBeUndefined();
  });
  it("covers each of the catalogue's 15 categories once", () => {
    const all = BUDGET_PRESETS.flatMap((p) => p.categories).sort((a, b) => Number(a) - Number(b));
    expect(all).toEqual(Array.from({ length: 15 }, (_, i) => String(i + 1)));
  });
});

describe("formatting", () => {
  it("writes money and hours for people", () => {
    expect(formatCents(765_232)).toBe("$7,652.32");
    expect(formatCents(-265_232)).toBe("-$2,652.32");
    expect(hoursAndMinutes(135.9)).toBe("135 h 54 min");
    expect(hoursAndMinutes(2)).toBe("2 h");
    expect(hoursAndMinutes(0)).toBe("0 h");
  });
});

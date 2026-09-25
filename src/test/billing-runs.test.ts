import { describe, it, expect } from "vitest";
import { billingError, defaultPeriod, nextStatuses } from "@/lib/billing-runs";

describe("billing runs", () => {
  it("defaults to the last full week or month", () => {
    const wed = new Date(2026, 8, 23); // Wed 23 Sep 2026
    expect(defaultPeriod("week", wed)).toEqual({ from: "2026-09-14", to: "2026-09-20" });
    const mon = new Date(2026, 8, 21);
    expect(defaultPeriod("week", mon)).toEqual({ from: "2026-09-14", to: "2026-09-20" });
    expect(defaultPeriod("month", wed)).toEqual({ from: "2026-08-01", to: "2026-08-31" });
    expect(defaultPeriod("month", new Date(2026, 0, 5))).toEqual({ from: "2025-12-01", to: "2025-12-31" });
  });

  it("moves runs forward only", () => {
    expect(nextStatuses("queued")).toEqual(["sent", "cancelled"]);
    expect(nextStatuses("completed")).toEqual([]);
    expect(nextStatuses("cancelled")).toEqual([]);
  });

  it("maps errors", () => {
    expect(billingError("nothing_to_bill")).toMatch(/Nothing ready/);
    expect(billingError(undefined)).toBe("Something went wrong.");
  });
});

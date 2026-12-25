// S02: helpers for Home Care Package transitions, and the legacy HCP rate pick (services before 1 Nov 2025 only).
// Dates are local: run in an Australian time zone, where a UTC-based date is a day behind at local midnight.
process.env.TZ = "Australia/Sydney";
import { afterEach, describe, expect, it } from "vitest";
import { setOrgTimeZone } from "@/lib/org-date";
import {
  kindsFor, needsReference, validMovementAmount, isGrandfathered, grandfatheredRule, quarterStartOf, orgQuarterStart, hcpError,
} from "@/lib/sah-hcp";
import { pickHcpRate, SAH_START_DATE, type HcpPriceRow } from "@/lib/automations/agedcare-rate-resolver";

describe("HCP unspent funds movements", () => {
  it("offers each portion only the movements that apply to it", () => {
    expect(kindsFor("participant")).toEqual(["opening", "contribution_paid", "refunded", "adjustment"]);
    expect(kindsFor("provider_held_commonwealth")).toEqual(["opening", "drawdown", "returned", "adjustment"]);
    expect(kindsFor("commonwealth_held")).toEqual(["opening", "drawdown", "adjustment"]);
    expect(kindsFor("commonwealth_held")).not.toContain("received");
  });
  it("asks for a reference where the server does", () => {
    expect(needsReference("adjustment")).toBe(true);
    expect(needsReference("contribution_paid")).toBe(true);
    expect(needsReference("refunded")).toBe(true);
    expect(needsReference("returned")).toBe(true);
    expect(needsReference("opening")).toBe(false);
    expect(needsReference("drawdown")).toBe(false);
  });
  it("takes dollars and cents, positive except for an adjustment", () => {
    expect(validMovementAmount("opening", "1200")).toBe(true);
    expect(validMovementAmount("opening", "12.50")).toBe(true);
    expect(validMovementAmount("opening", "12.505")).toBe(false);
    expect(validMovementAmount("opening", "0")).toBe(true); // a nil balance is recorded as a nil opening
    expect(validMovementAmount("drawdown", "0")).toBe(false);
    expect(validMovementAmount("drawdown", "-5")).toBe(false);
    expect(validMovementAmount("adjustment", "-25")).toBe(true);
    expect(validMovementAmount("adjustment", "abc")).toBe(false);
    expect(validMovementAmount("refunded", " ")).toBe(false);
  });
});

describe("grandfathered HCP care recipients", () => {
  it("are those first approved on or before 12 Sep 2024", () => {
    expect(isGrandfathered("2024-09-12")).toBe(true);
    expect(isGrandfathered("2023-01-01")).toBe(true);
    expect(isGrandfathered("2024-09-13")).toBe(false);
    expect(isGrandfathered(null)).toBe(false);
  });
  it("say what they can be charged", () => {
    expect(grandfatheredRule("2024-09-13", true)).toMatch(/Not grandfathered/);
    expect(grandfatheredRule("2024-01-01", false)).toMatch(/no contributions, ever/);
    expect(grandfatheredRule("2024-01-01", true)).toMatch(/at most 25%/);
    expect(grandfatheredRule("2024-01-01", null)).toMatch(/say whether an income-tested care fee was paid/);
    expect(grandfatheredRule(null, null)).toMatch(/Enter the first approval date/);
  });
});

describe("quarters and errors", () => {
  it("finds the first day of the quarter", () => {
    expect(quarterStartOf("2026-11-17")).toBe("2026-10-01");
    expect(quarterStartOf("2026-03-31")).toBe("2026-01-01");
    expect(quarterStartOf("2026-07-01")).toBe("2026-07-01");
  });
  describe("the current quarter is the organisation's, not UTC's", () => {
    afterEach(() => setOrgTimeZone("UTC")); // the zone src/test/setup.ts sets for every suite
    it("is the quarter's first day in Sydney at 00:30 on 1 Oct, when UTC is still 30 Sep", () => {
      setOrgTimeZone("Australia/Sydney");
      expect(orgQuarterStart(new Date("2026-09-30T14:30:00Z"))).toBe("2026-10-01");
      expect(orgQuarterStart(new Date("2026-12-31T12:59:00Z"))).toBe("2026-10-01");
      expect(orgQuarterStart(new Date("2026-12-31T13:00:00Z"))).toBe("2027-01-01");
    });
    it("follows the organisation's zone: the same instant is still September in Perth", () => {
      setOrgTimeZone("Australia/Perth");
      expect(orgQuarterStart(new Date("2026-09-30T14:30:00Z"))).toBe("2026-07-01");
    });
  });
  it("explains the server's refusals in plain words", () => {
    expect(hcpError("not_transitioned: record the client's Home Care Package transition first")).toMatch(/transition first/);
    expect(hcpError("insufficient_balance: the participant portion holds 10")).toMatch(/does not hold enough/);
    expect(hcpError("opening_exists: ...")).toMatch(/adjustment instead/);
    expect(hcpError('new row violates check constraint "sah_hcpu_kind_portion_ck"')).toMatch(/does not apply to that portion/);
    expect(hcpError("No Support at Home budget loaded for HCP level 3 effective 2026-10-01")).toMatch(/Schedule of Subsidies/);
    expect(hcpError("grandfathered_rates_conflict: 1 recorded")).toMatch(/correct them first/);
    expect(hcpError(null)).toBe("Something went wrong");
  });
});

describe("legacy HCP rates", () => {
  const row = (over: Partial<HcpPriceRow> = {}): HcpPriceRow => ({
    service_code: "HCP-CLEAN", service_category: "domestic", government_subsidy_rate: 60, client_contribution: 5,
    effective_from: "2024-07-01", effective_to: null, is_active: true, review_status: "active", ...over,
  });
  it("price only services delivered before Support at Home began", () => {
    expect(SAH_START_DATE).toBe("2025-11-01");
    expect(pickHcpRate([row()], "2025-10-31", "HCP-CLEAN")).toBe(65);
    expect(pickHcpRate([row()], "2025-11-01", "HCP-CLEAN")).toBeNull();
    expect(pickHcpRate([row()], "2026-10-05", "HCP-CLEAN")).toBeNull();
  });
  it("price the service itself: by code, else category; never another service's rate", () => {
    const nursing = row({ service_code: "HCP-NURSE", service_category: "clinical", government_subsidy_rate: 110 });
    expect(pickHcpRate([nursing, row()], "2025-06-01", "hcp-clean")).toBe(65);
    expect(pickHcpRate([nursing, row()], "2025-06-01", "domestic")).toBe(65);
    expect(pickHcpRate([nursing], "2025-06-01", "HCP-CLEAN")).toBeNull();
    expect(pickHcpRate([row()], "2025-06-01", null)).toBeNull();
  });
  it("use only active, reviewed rows in force on the service date, the latest first", () => {
    expect(pickHcpRate([row({ is_active: false })], "2025-06-01", "HCP-CLEAN")).toBeNull();
    expect(pickHcpRate([row({ review_status: "pending_review" })], "2025-06-01", "HCP-CLEAN")).toBeNull();
    expect(pickHcpRate([row({ effective_from: "2025-07-01" })], "2025-06-01", "HCP-CLEAN")).toBeNull();
    expect(pickHcpRate([row({ effective_to: "2025-05-31" })], "2025-06-01", "HCP-CLEAN")).toBeNull();
    expect(pickHcpRate([
      row({ government_subsidy_rate: 50, effective_from: "2024-07-01", effective_to: "2025-06-30" }),
      row({ government_subsidy_rate: 70, effective_from: "2025-07-01" }),
    ], "2025-08-01", "HCP-CLEAN")).toBe(75);
    expect(pickHcpRate([row({ government_subsidy_rate: 0, client_contribution: 0 })], "2025-06-01", "HCP-CLEAN")).toBeNull();
  });
  it("fail closed on two different rates for the same service and date", () => {
    expect(pickHcpRate([row(), row({ government_subsidy_rate: 61 })], "2025-06-01", "HCP-CLEAN")).toBeNull();
    expect(pickHcpRate([row(), row()], "2025-06-01", "HCP-CLEAN")).toBe(65);
  });
});

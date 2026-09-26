import { describe, it, expect } from "vitest";
import { brandVars, dobLabel, onboardProblems, parseDob, type OnboardDraft } from "@/lib/worker-auth";

const base: OnboardDraft = { name: "Alice Johnson", dob: "14 Mar 1994", email: "alice@example.com", phone: "", bsb: "", acct: "", superFund: "", mobileOk: true };

describe("worker onboarding", () => {
  it("reads dates of birth the way people type them", () => {
    expect(parseDob("14 Mar 1994")).toBe("1994-03-14");
    expect(parseDob("14/03/1994")).toBe("1994-03-14");
    expect(parseDob("1994-03-14")).toBe("1994-03-14");
    expect(parseDob("31 Feb 1994")).toBeNull();
    expect(parseDob("soon")).toBeNull();
    expect(dobLabel("1994-03-14")).toBe("14 Mar 1994");
  });

  it("checks details and payroll before moving on", () => {
    expect(onboardProblems(2, base)).toEqual([]);
    expect(onboardProblems(2, { ...base, name: " ", email: "x", dob: "" })).toHaveLength(3);
    expect(onboardProblems(2, { ...base, phone: "0412 336 902" })).toEqual([]);
    expect(onboardProblems(2, { ...base, phone: "9876 5432" })).toHaveLength(1);
    expect(onboardProblems(3, base)).toEqual([]); // payroll can be added later
    expect(onboardProblems(3, { ...base, bsb: "062-000", acct: "1284 6082" })).toEqual([]);
    expect(onboardProblems(3, { ...base, bsb: "62", acct: "12" })).toHaveLength(2);
  });

  it("applies the provider colour only when there is one", () => {
    expect(brandVars(null)).toEqual({});
    expect((brandVars("#0a7c66") as Record<string, string>)["--color-accent"]).toBe("#0a7c66");
  });
});

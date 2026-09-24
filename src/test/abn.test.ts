import { describe, it, expect } from "vitest";
import { isValidAbn, normalizeAbn, formatAbn, describeAbnProblem, ABN_WEIGHTS } from "@/lib/abn";

/**
 * The PM/SC marketplace approved a provider with no ABN at all. An ABN is the only cheap offline
 * proof that a business exists before the umbrella starts paying it, so the checksum has to be real:
 * "eleven digits" would still wave 12345678901 through.
 *
 * The valid numbers below are public ABNs (the ATO's own documented example plus two listed
 * companies); the invalid ones are the failure shapes a form actually sees — a typo, a
 * transposition, a short paste, and a string that passes the raw modulus but could never have been
 * issued.
 */

// Public, real ABNs.
const ATO_EXAMPLE = "51824753556"; // the ATO's documented worked example
const TELSTRA = "53004085616";
const CBA = "33051775556";

describe("isValidAbn — the ATO modulus-89 checksum", () => {
  it("accepts known-valid ABNs", () => {
    expect(isValidAbn(ATO_EXAMPLE)).toBe(true);
    expect(isValidAbn(TELSTRA)).toBe(true);
    expect(isValidAbn(CBA)).toBe(true);
  });

  it("accepts the formats people actually paste", () => {
    expect(isValidAbn("51 824 753 556")).toBe(true);
    expect(isValidAbn("51-824-753-556")).toBe(true);
    expect(isValidAbn("  ABN 51824753556  ")).toBe(true);
  });

  it("rejects eleven digits that are not an ABN", () => {
    // The exact case the old 'any 11 digits' check let through.
    expect(isValidAbn("12345678901")).toBe(false);
    expect(isValidAbn("11111111111")).toBe(false);
    expect(isValidAbn("00000000000")).toBe(false);
  });

  it("catches a single mistyped digit", () => {
    expect(isValidAbn("51824753557")).toBe(false);
    expect(isValidAbn("51824753546")).toBe(false);
  });

  it("catches a transposition", () => {
    expect(isValidAbn("51824753565")).toBe(false); // last two digits swapped
    expect(isValidAbn("15824753556")).toBe(false); // first two digits swapped
  });

  it("rejects the wrong length", () => {
    expect(isValidAbn("5182475355")).toBe(false); // 10
    expect(isValidAbn("518247535561")).toBe(false); // 12
    expect(isValidAbn("")).toBe(false);
  });

  it("rejects a leading zero even when the raw modulus passes", () => {
    // 00000000019 satisfies the arithmetic but the ATO never issues an ABN starting with 0.
    expect(isValidAbn("00000000019")).toBe(false);
  });

  it("rejects non-strings and junk", () => {
    expect(isValidAbn(null)).toBe(false);
    expect(isValidAbn(undefined)).toBe(false);
    expect(isValidAbn("not an abn")).toBe(false);
    expect(isValidAbn({})).toBe(false);
  });

  it("accepts a number, not just a string", () => {
    expect(isValidAbn(51824753556)).toBe(true);
  });
});

describe("the arithmetic itself", () => {
  it("uses the published weights", () => {
    expect([...ABN_WEIGHTS]).toEqual([10, 1, 3, 5, 7, 9, 11, 13, 15, 17, 19]);
  });

  it("reproduces the ATO worked example (sum 534 = 89 x 6)", () => {
    const nums = ATO_EXAMPLE.split("").map(Number);
    nums[0] -= 1;
    const sum = nums.reduce((acc, n, i) => acc + n * ABN_WEIGHTS[i], 0);
    expect(sum).toBe(534);
    expect(sum % 89).toBe(0);
  });
});

describe("normalizeAbn / formatAbn", () => {
  it("strips everything that is not a digit", () => {
    expect(normalizeAbn("51 824 753 556")).toBe("51824753556");
    expect(normalizeAbn("ABN: 51-824-753-556")).toBe("51824753556");
    expect(normalizeAbn(null)).toBe("");
  });

  it("groups a valid ABN for display", () => {
    expect(formatAbn("51824753556")).toBe("51 824 753 556");
    expect(formatAbn("51 824 753 556")).toBe("51 824 753 556");
  });

  it("leaves something that isn't 11 digits alone", () => {
    expect(formatAbn("123")).toBe("123");
  });
});

describe("describeAbnProblem — the inline message", () => {
  it("says nothing when the ABN is good", () => {
    expect(describeAbnProblem(ATO_EXAMPLE)).toBeNull();
  });

  it("separates missing from wrong", () => {
    expect(describeAbnProblem("")).toMatch(/required/i);
    expect(describeAbnProblem("5182475355")).toMatch(/11 digits/i);
    expect(describeAbnProblem("12345678901")).toMatch(/checksum/i);
  });

  it("allows an intentionally blank optional field", () => {
    expect(describeAbnProblem("", { required: false })).toBeNull();
    // ...but still refuses a wrong one that was typed.
    expect(describeAbnProblem("12345678901", { required: false })).toMatch(/checksum/i);
  });
});

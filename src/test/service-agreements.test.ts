import { describe, it, expect } from "vitest";
import { agreementActions, agreementError, lineAmount, linesTotal } from "@/lib/service-agreements";

describe("service agreements", () => {
  it("prices lines like the database", () => {
    expect(lineAmount({ description: "x", hours: 50, unit_price: 70.23 })).toBe(3511.5);
    expect(lineAmount({ description: "x", hours: 50, unit_price: 70.23, amount: 100 })).toBe(100);
    expect(linesTotal([{ description: "a", amount: 7023 }, { description: "b", hours: 50, unit_price: 70.23 }])).toBe(10534.5);
  });

  it("offers the right actions per status", () => {
    expect(agreementActions({ status: "draft", open_variation_id: null })).toEqual({ edit: true, send: true, sign: true, vary: false, cancel: true });
    expect(agreementActions({ status: "signed", open_variation_id: null }).vary).toBe(true);
    expect(agreementActions({ status: "signed", open_variation_id: "v" }).vary).toBe(false);
    expect(agreementActions({ status: "superseded", open_variation_id: null })).toEqual({ edit: false, send: false, sign: false, vary: false, cancel: false });
  });

  it("maps errors", () => {
    expect(agreementError("variation_already_open")).toMatch(/already in progress/);
    expect(agreementError("")).toBe("Something went wrong.");
  });
});

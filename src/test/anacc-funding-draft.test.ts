import { describe, it, expect } from "vitest";
import {
  reseedWeightDraft,
  sameDraft,
  seedResidentClass,
  seedWeightDraft,
} from "@/lib/anacc-funding-draft";

describe("seedWeightDraft", () => {
  it("maps server rows to string drafts keyed by class", () => {
    expect(seedWeightDraft([
      { classification: 1, nwau_weight: 0.5 },
      { classification: 13, nwau_weight: "2.4" },
    ])).toEqual({ 1: "0.5", 13: "2.4" });
  });

  it("is empty for no rows", () => {
    expect(seedWeightDraft([])).toEqual({});
  });
});

describe("sameDraft", () => {
  it("is true for equal key sets and values", () => {
    expect(sameDraft({ 1: "0.5", 2: "1" }, { 2: "1", 1: "0.5" })).toBe(true);
    expect(sameDraft({}, {})).toBe(true);
  });

  it("is false when a value, or the key set, differs", () => {
    expect(sameDraft({ 1: "0.5" }, { 1: "0.6" })).toBe(false);
    expect(sameDraft({ 1: "0.5" }, { 1: "0.5", 2: "1" })).toBe(false);
    expect(sameDraft({ 1: "0.5", 2: "1" }, { 1: "0.5" })).toBe(false);
  });
});

describe("reseedWeightDraft — render-loop regression", () => {
  it("returns the SAME state object when the seed is unchanged, so React bails out", () => {
    const prev: Record<number, string> = {};
    // A fresh `[]` on every call mirrors a react-query `data = []` default while the
    // query is disabled (no current AN-ACC rate) — the state that hung the tab.
    const s1 = reseedWeightDraft(prev, []);
    const s2 = reseedWeightDraft(s1, []);
    expect(s1).toBe(prev);
    expect(s2).toBe(s1);
  });

  it("re-runs against identical server rows without allocating a new object", () => {
    const rows = () => [{ classification: 2, nwau_weight: 1 }];
    const s1 = reseedWeightDraft({}, rows());
    expect(s1).toEqual({ 2: "1" });
    expect(reseedWeightDraft(s1, rows())).toBe(s1);
  });

  it("replaces the draft when server truth changes (re-seed after save)", () => {
    const prev = { 2: "1" };
    const next = reseedWeightDraft(prev, [{ classification: 2, nwau_weight: 1.1 }]);
    expect(next).not.toBe(prev);
    expect(next).toEqual({ 2: "1.1" });
  });

  it("clears drafts when the server has no rows for the new rate", () => {
    const prev = { 2: "1" };
    expect(reseedWeightDraft(prev, [])).toEqual({});
  });
});

describe("seedResidentClass", () => {
  it("returns prev untouched when there is nothing to seed", () => {
    const prev = { a: "3" };
    expect(seedResidentClass(prev, [])).toBe(prev);
    expect(seedResidentClass(prev, [{ client_id: "a", an_acc_classification: 5 }])).toBe(prev);
    expect(seedResidentClass(prev, [{ client_id: "b", an_acc_classification: null }])).toBe(prev);
  });

  it("never overrides a pick already on screen", () => {
    const out = seedResidentClass({ a: "3" }, [
      { client_id: "a", an_acc_classification: 9 },
      { client_id: "b", an_acc_classification: 4 },
    ]);
    expect(out).toEqual({ a: "3", b: "4" });
  });

  it("adds persisted classes for residents without a pick, skipping nulls, first row wins", () => {
    const prev = {};
    const out = seedResidentClass(prev, [
      { client_id: "a", an_acc_classification: 7 },
      { client_id: "a", an_acc_classification: 8 },
      { client_id: "c", an_acc_classification: null },
    ]);
    expect(out).not.toBe(prev);
    expect(out).toEqual({ a: "7" });
  });
});

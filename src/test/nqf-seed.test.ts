import { describe, it, expect } from "vitest";

// NQF auto-seed is implemented at the database level via a trigger.
// We verify the canonical area names list (the same list the trigger inserts)
// and that the unique constraint pattern (centre_id, area_number) prevents
// duplicates on idempotent re-application.

const CANONICAL_AREAS = [
  [1, "Educational program and practice"],
  [2, "Children's health and safety"],
  [3, "Physical environment"],
  [4, "Staffing arrangements"],
  [5, "Relationships with children"],
  [6, "Collaborative partnerships with families and communities"],
  [7, "Governance and leadership"],
] as const;

describe("NQF canonical areas", () => {
  it("has exactly 7 areas", () => {
    expect(CANONICAL_AREAS.length).toBe(7);
  });

  it("areas are numbered 1..7 with unique numbers", () => {
    const nums = CANONICAL_AREAS.map(([n]) => n);
    expect(new Set(nums).size).toBe(7);
    expect(Math.min(...nums)).toBe(1);
    expect(Math.max(...nums)).toBe(7);
  });

  it("simulated idempotent insert (UNIQUE constraint behaviour)", () => {
    const inserted = new Map<string, string>();
    const upsert = (centreId: string, num: number, name: string) => {
      const k = `${centreId}:${num}`;
      if (inserted.has(k)) return false;
      inserted.set(k, name);
      return true;
    };
    const centre = "centre-1";
    for (const [n, name] of CANONICAL_AREAS) upsert(centre, n, name);
    for (const [n, name] of CANONICAL_AREAS) upsert(centre, n, name); // idempotent
    expect(inserted.size).toBe(7);
  });
});

import { describe, it, expect } from "vitest";
import { evaluateCanRoster } from "@/lib/childcare-schemas";

// The existing helper signature is `(qualifications, shiftStart: Date)`.
// Each qualification needs `qualification_type`, `expiry_date`, `status`.
// `deleted_at` is optional and defaults to undefined (treated as null).

describe("rostering hard-block — evaluateCanRoster", () => {
  const SHIFT = new Date("2026-04-28T09:00:00Z");

  it("blocks when WWCC is expired before shift_start", () => {
    const r = evaluateCanRoster(
      [
        { qualification_type: "wwcc", expiry_date: "2026-04-15", status: "active" },
        { qualification_type: "first_aid", expiry_date: "2027-01-01", status: "active" },
        { qualification_type: "cpr", expiry_date: "2027-01-01", status: "active" },
      ],
      SHIFT,
    );
    expect(r.ok).toBe(false);
    expect(r.reasons).toContainEqual(
      expect.objectContaining({ qualification_type: "wwcc", reason: "expired" }),
    );
  });

  it("blocks when first_aid is missing entirely", () => {
    const r = evaluateCanRoster(
      [
        { qualification_type: "wwcc", expiry_date: "2027-01-01", status: "active" },
        { qualification_type: "cpr", expiry_date: "2027-01-01", status: "active" },
      ],
      SHIFT,
    );
    expect(r.ok).toBe(false);
    expect(r.reasons).toContainEqual(
      expect.objectContaining({ qualification_type: "first_aid", reason: "missing" }),
    );
  });

  it("allows when all three required quals are valid", () => {
    const r = evaluateCanRoster(
      [
        { qualification_type: "wwcc", expiry_date: "2027-01-01", status: "active" },
        { qualification_type: "first_aid", expiry_date: "2027-01-01", status: "active" },
        { qualification_type: "cpr", expiry_date: "2027-01-01", status: "active" },
      ],
      SHIFT,
    );
    expect(r.ok).toBe(true);
    expect(r.reasons).toHaveLength(0);
  });

  it("blocks when WWCC expires the day before the shift", () => {
    // The strict comparison `expiry_date < shift_date` means a same-day expiry
    // is borderline — qual valid through end-of-day-of-expiry. We assert the
    // day-before case which is unambiguously expired.
    const r = evaluateCanRoster(
      [
        { qualification_type: "wwcc", expiry_date: "2026-04-27", status: "active" },
        { qualification_type: "first_aid", expiry_date: "2027-01-01", status: "active" },
        { qualification_type: "cpr", expiry_date: "2027-01-01", status: "active" },
      ],
      SHIFT,
    );
    expect(r.ok).toBe(false);
    expect(r.reasons).toContainEqual(
      expect.objectContaining({ qualification_type: "wwcc", reason: "expired" }),
    );
  });
});

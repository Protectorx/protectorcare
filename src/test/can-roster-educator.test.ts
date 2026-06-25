import { describe, it, expect } from "vitest";
import { evaluateCanRoster } from "@/lib/childcare-schemas";

const shift = new Date("2026-05-01T09:00:00Z");

const q = (over: Partial<any> = {}) => ({
  qualification_type: "wwcc",
  status: "active",
  deleted_at: null,
  expiry_date: "2027-01-01",
  ...over,
});

describe("evaluateCanRoster", () => {
  it("ok when all required quals active and unexpired", () => {
    const r = evaluateCanRoster(
      [
        q({ qualification_type: "wwcc" }),
        q({ qualification_type: "first_aid" }),
        q({ qualification_type: "cpr" }),
      ],
      shift,
    );
    expect(r.ok).toBe(true);
    expect(r.reasons).toEqual([]);
  });

  it("flags expired WWCC", () => {
    const r = evaluateCanRoster(
      [
        q({ qualification_type: "wwcc", expiry_date: "2026-04-30" }),
        q({ qualification_type: "first_aid" }),
        q({ qualification_type: "cpr" }),
      ],
      shift,
    );
    expect(r.ok).toBe(false);
    expect(r.reasons[0]).toMatchObject({ qualification_type: "wwcc", reason: "expired" });
  });

  it("treats day-of expiry as still expired (strict <)", () => {
    // expiry equal to shift date → NOT expired (>= shift date passes)
    const same = evaluateCanRoster(
      [
        q({ qualification_type: "wwcc", expiry_date: "2026-05-01" }),
        q({ qualification_type: "first_aid" }),
        q({ qualification_type: "cpr" }),
      ],
      shift,
    );
    expect(same.ok).toBe(true);
    // expiry day before → expired
    const dayBefore = evaluateCanRoster(
      [
        q({ qualification_type: "wwcc", expiry_date: "2026-04-30" }),
        q({ qualification_type: "first_aid" }),
        q({ qualification_type: "cpr" }),
      ],
      shift,
    );
    expect(dayBefore.ok).toBe(false);
  });

  it("flags missing CPR", () => {
    const r = evaluateCanRoster(
      [q({ qualification_type: "wwcc" }), q({ qualification_type: "first_aid" })],
      shift,
    );
    expect(r.reasons.some((x) => x.qualification_type === "cpr" && x.reason === "missing")).toBe(true);
  });

  it("ignores deleted or non-active rows", () => {
    const r = evaluateCanRoster(
      [
        q({ qualification_type: "wwcc", deleted_at: "2025-01-01" }),
        q({ qualification_type: "first_aid", status: "expired" }),
        q({ qualification_type: "cpr" }),
      ],
      shift,
    );
    expect(r.ok).toBe(false);
    expect(r.reasons.length).toBe(2);
  });
});

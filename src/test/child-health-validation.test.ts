import { describe, it, expect } from "vitest";
import { allergyEntrySchema, childHealthRecordSchema } from "@/lib/childcare-schemas";

const ENROL = "00000000-0000-0000-0000-000000000001";
const ATT = "00000000-0000-0000-0000-000000000002";

describe("allergyEntrySchema", () => {
  it("rejects anaphylaxis without action plan", () => {
    const r = allergyEntrySchema.safeParse({ allergen: "Peanut", severity: "anaphylaxis" });
    expect(r.success).toBe(false);
    if (!r.success) {
      expect(r.error.issues[0].path).toContain("action_plan_attachment_id");
    }
  });

  it("accepts anaphylaxis with action plan", () => {
    const r = allergyEntrySchema.safeParse({
      allergen: "Peanut", severity: "anaphylaxis", action_plan_attachment_id: ATT,
    });
    expect(r.success).toBe(true);
  });
});

describe("childHealthRecordSchema", () => {
  const base = {
    enrolment_id: ENROL,
    allergies: [],
    medical_conditions: [],
    immunisation_status: "up_to_date" as const,
  };

  it("rejects bad medicare numbers", () => {
    const r = childHealthRecordSchema.safeParse({ ...base, medicare_number: "abc1234" });
    expect(r.success).toBe(false);
  });

  it("accepts valid 10/11 digit medicare", () => {
    expect(childHealthRecordSchema.safeParse({ ...base, medicare_number: "1234567890" }).success).toBe(true);
    expect(childHealthRecordSchema.safeParse({ ...base, medicare_number: "12345678901" }).success).toBe(true);
  });

  it("rejects next_due before last_verified", () => {
    const r = childHealthRecordSchema.safeParse({
      ...base,
      immunisation_last_verified: "2026-06-01",
      immunisation_next_due: "2026-01-01",
    });
    expect(r.success).toBe(false);
  });

  it("accepts next_due >= last_verified", () => {
    const r = childHealthRecordSchema.safeParse({
      ...base,
      immunisation_last_verified: "2026-01-01",
      immunisation_next_due: "2027-01-01",
    });
    expect(r.success).toBe(true);
  });
});

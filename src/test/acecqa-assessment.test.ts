import { describe, it, expect } from "vitest";
import { acecqaAssessmentSchema } from "@/lib/childcare-schemas";

const CENTRE = "00000000-0000-0000-0000-000000000010";

describe("acecqaAssessmentSchema", () => {
  it("rejects partial area ratings", () => {
    const r = acecqaAssessmentSchema.safeParse({
      centre_id: CENTRE, assessed_at: "2026-04-01", overall_rating: "meeting",
      area_ratings: { "1": "meeting", "2": "exceeding" },
    });
    expect(r.success).toBe(false);
  });

  it("accepts complete payload", () => {
    const r = acecqaAssessmentSchema.safeParse({
      centre_id: CENTRE, assessed_at: "2026-04-01", overall_rating: "meeting",
      area_ratings: {
        "1": "meeting", "2": "exceeding", "3": "meeting", "4": "meeting",
        "5": "exceeding", "6": "meeting", "7": "meeting",
      },
    });
    expect(r.success).toBe(true);
  });
});

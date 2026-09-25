import { describe, expect, it } from "vitest";
import { isValidNdisNumber, normalizeNdisNumber } from "@/lib/ndis-number";
import { clientFormSchema } from "@/lib/validation/client-schema";

describe("NDIS participant number", () => {
  it("accepts 9 digits starting 43, however it's typed", () => {
    expect(normalizeNdisNumber("431234567")).toBe("431234567");
    expect(normalizeNdisNumber("43 123 4567")).toBe("431234567");
    expect(normalizeNdisNumber(" 431-234-567 ")).toBe("431234567");
  });
  it("rejects the wrong length, prefix or characters", () => {
    for (const v of ["4312345678", "43123456", "531234567", "43123456X", "", null, undefined]) {
      expect(isValidNdisNumber(v)).toBe(false);
    }
  });
  it("the client form accepts a spaced number and stores it normalised", () => {
    const r = clientFormSchema.safeParse({ name: "Pat Participant", ndis_number: "43 123 4567" });
    expect(r.success).toBe(true);
    if (r.success) expect(r.data.ndis_number).toBe("431234567");
  });
});

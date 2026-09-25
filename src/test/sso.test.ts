import { describe, expect, it } from "vitest";
import { emailDomain } from "@/lib/sso";

describe("SSO email domain", () => {
  it("extracts the work domain", () => {
    expect(emailDomain(" Alice@Harbour.com.au ")).toBe("harbour.com.au");
    expect(emailDomain("nope")).toBeNull();
    expect(emailDomain("a@b")).toBeNull();
  });
});

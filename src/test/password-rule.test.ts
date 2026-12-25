// @vitest-environment node
// Board task Q01: the password hint and check on sign-up, password reset and Settings match the server's rule
// (backend/src/account.rs password_problem): 10 or more characters, a lower-case letter, an upper-case letter and a
// number, at most 72 bytes. Before, the forms said 8 characters, one upper-case letter and one number, and the server
// then refused a 9-character password that met the hint.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { passwordProblem, passwordSchema, PASSWORD_RULE } from "@/lib/password-schema";

const src = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

describe("the password rule", () => {
  it("accepts what the server accepts", () => {
    for (const ok of ["Longpassw1", "Abcdefghi9", "Ünïcødé-Pw1x"]) expect(passwordProblem(ok), ok).toBeNull();
    expect(passwordSchema.safeParse("A".repeat(35) + "b".repeat(35) + "12").success).toBe(true); // 72 bytes
  });

  it("refuses what the server refuses, saying why", () => {
    expect(passwordProblem("Shortpw12")).toMatch(/at least 10 characters/); // the QA case: 9 characters
    expect(passwordProblem("LONGPASSW1")).toMatch(/lower-case/);
    expect(passwordProblem("longpassw1")).toMatch(/upper-case/);
    expect(passwordProblem("Longpassword")).toMatch(/number/);
    expect(passwordProblem("A".repeat(35) + "b".repeat(35) + "123")).toMatch(/at most 72/); // 73 bytes
    expect(passwordProblem("Pässwörd1é")).toBeNull(); // 10 characters, more bytes: characters count, as on the server
    // characters, not UTF-16 units: 9 characters (two outside the Basic Multilingual Plane, 11 units) are too few,
    // and 10 such characters are enough, as the server counts them (chars().count())
    expect(passwordProblem("Abcdef1" + "\u{20000}\u{20000}")).toMatch(/at least 10 characters/);
    expect(passwordProblem("Abcdef1" + "\u{20000}\u{20000}\u{20000}")).toBeNull();
    expect(passwordProblem("Longpassw1\u0000")).toMatch(/null character/); // the server refuses NUL too
  });

  it("is what the forms show and check", () => {
    expect(PASSWORD_RULE).toContain("10 characters");
    for (const page of ["src/pages/Signup.tsx", "src/pages/ResetPassword.tsx"]) {
      const s = src(page);
      expect(s, page).toContain("{PASSWORD_RULE}");
      expect(s, page).toContain("placeholder={PASSWORD_PLACEHOLDER}");
      expect(s, page).not.toMatch(/8 characters/);
    }
    const settings = src("src/pages/Settings.tsx");
    expect(settings).toContain("passwordProblem(newPassword)");
    expect(settings).not.toMatch(/at least 8 characters/);
  });

  it("is what the sign-up function checks", () => {
    const s = src("supabase/functions/public-signup/index.ts");
    expect(s).toContain("Array.from(password).length < 10");
    expect(s).toContain("!/[a-z]/.test(password)");
    expect(s).toContain("new TextEncoder().encode(password).length > 72");
    expect(s).toContain('password.includes("\\u0000")');
    expect(s).not.toMatch(/password\.length < 8/);
  });
});

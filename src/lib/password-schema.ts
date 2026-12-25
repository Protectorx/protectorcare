import { z } from "zod";

// The password rule, the same as the server's (backend/src/account.rs password_problem, and the auth settings it
// mirrors): at least 10 characters with a lower-case letter, an upper-case letter and a number, and at most 72
// bytes (bcrypt reads no further). Every form that sets a password uses this, so the hint and the check never
// promise less than the server accepts. The messages are written out (not built from the numbers) so the platform
// docs can quote them from this file (docs/platform/_example.md).
export const PASSWORD_MIN_CHARS = 10;
export const PASSWORD_MAX_BYTES = 72;
export const PASSWORD_RULE = "At least 10 characters, with a lower-case letter, an upper-case letter and a number.";
export const PASSWORD_PLACEHOLDER = "At least 10 characters";

const chars = (s: string) => Array.from(s).length;
const bytes = (s: string) => new TextEncoder().encode(s).length;

export const passwordSchema = z
  .string()
  .refine((s) => chars(s) >= PASSWORD_MIN_CHARS, "Password must be at least 10 characters")
  .refine((s) => /[a-z]/.test(s), "Password must contain at least one lower-case letter")
  .refine((s) => /[A-Z]/.test(s), "Password must contain at least one upper-case letter")
  .refine((s) => /[0-9]/.test(s), "Password must contain at least one number")
  .refine((s) => bytes(s) <= PASSWORD_MAX_BYTES, "Password is too long. Use at most 72 characters.")
  .refine((s) => !s.includes("\u0000"), "Password must not contain a null character");

/** The first thing wrong with a new password, or null when it meets the rule. */
export function passwordProblem(password: string): string | null {
  const r = passwordSchema.safeParse(password);
  return r.success ? null : r.error.issues[0]?.message ?? "Password does not meet the rule";
}

import { z } from "zod";

// Matches the prod Supabase Auth password policy (ISO 27001 A.5.17): at least 12 characters with
// lowercase, uppercase, a digit and a symbol. Symbols are the set Supabase Auth counts as symbols.
// Keep in step with supabase/config.toml [auth] and supabase/functions/public-signup.
export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 72; // bcrypt ignores bytes past 72
export const PASSWORD_SYMBOL_RE = /[!@#$%^&*()_+\-=[\]{};'\\:"|<>?,./`~]/;
export const PASSWORD_RULE_TEXT =
  "At least 12 characters, with an uppercase letter, a lowercase letter, a number and a symbol.";

export const passwordSchema = z
  .string()
  .min(PASSWORD_MIN_LENGTH, `Password must be at least ${PASSWORD_MIN_LENGTH} characters`)
  .max(PASSWORD_MAX_LENGTH, `Password must be at most ${PASSWORD_MAX_LENGTH} characters`)
  .regex(/[a-z]/, "Password must contain at least one lowercase letter")
  .regex(/[A-Z]/, "Password must contain at least one uppercase letter")
  .regex(/[0-9]/, "Password must contain at least one number")
  .regex(PASSWORD_SYMBOL_RE, "Password must contain at least one symbol, such as ! @ # $ %");

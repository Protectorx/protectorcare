// Pure module — no Deno or browser APIs — shared by the web app (src/lib/abn.ts re-exports it) and the
// edge functions (atomic-onboard).

/**
 * Australian Business Number — the official modulus-89 check.
 *
 * WHY THIS EXISTS. PM/SC provider records were being approved with an empty or made-up ABN, so the
 * umbrella had no way to tell a real business from a typed-in string before money started moving to
 * it. "Eleven digits" is not enough: it accepts 12345678901. The ATO publishes a weighted checksum
 * that catches a single-digit typo and a transposition, and it is the only cheap check available
 * offline (an ABR lookup needs a key and a network round-trip).
 *
 * THE ALGORITHM (ATO, "Format of the ABN"):
 *   1. Subtract 1 from the FIRST digit.
 *   2. Multiply each of the 11 digits by its positional weight.
 *   3. The sum is divisible by 89.
 *
 * Worked example — 51 824 753 556:
 *   digits after step 1: 4 1 8 2 4 7 5 3 5 5 6
 *   weights:            10 1 3 5 7 9 11 13 15 17 19
 *   sum = 40+1+24+10+28+63+55+39+75+85+114 = 534 = 89 x 6  ✓
 *
 * A note on leading zeros: the ATO does not issue an ABN beginning with 0, and a few such strings
 * satisfy the raw modulus (00000000019 is one). They are rejected here — a checksum that accepts a
 * number the registrar cannot have issued is not doing its job.
 */

/** Positional weights, first digit first. */
export const ABN_WEIGHTS = [10, 1, 3, 5, 7, 9, 11, 13, 15, 17, 19] as const;

/** Digits only. People paste "51 824 753 556", "51-824-753-556" and "ABN 51824753556". */
export function normalizeAbn(raw: unknown): string {
  if (raw === null || raw === undefined) return "";
  return String(raw).replace(/[^0-9]/g, "");
}

/** True only for an 11-digit number that the ATO could actually have issued. */
export function isValidAbn(raw: unknown): boolean {
  const digits = normalizeAbn(raw);
  if (digits.length !== 11) return false;
  // Never issued with a leading zero, and step 1 would take that digit negative.
  if (digits[0] === "0") return false;
  const nums = digits.split("").map((d) => Number(d));
  nums[0] -= 1;
  const sum = nums.reduce((acc, n, i) => acc + n * ABN_WEIGHTS[i], 0);
  return sum % 89 === 0;
}

/** "51824753556" → "51 824 753 556". Returns the input untouched when it isn't 11 digits. */
export function formatAbn(raw: unknown): string {
  const digits = normalizeAbn(raw);
  if (digits.length !== 11) return typeof raw === "string" ? raw : "";
  return `${digits.slice(0, 2)} ${digits.slice(2, 5)} ${digits.slice(5, 8)} ${digits.slice(8, 11)}`;
}

/**
 * The inline message for a form field, or null when the value is fine. Separates "you left it out"
 * from "those digits are not an ABN", because the two need different actions from the operator.
 */
export function describeAbnProblem(raw: unknown, opts: { required?: boolean } = {}): string | null {
  const digits = normalizeAbn(raw);
  if (!digits) return opts.required === false ? null : "ABN is required — 11 digits from the business register.";
  if (digits.length !== 11) return `An ABN is 11 digits — this has ${digits.length}.`;
  if (!isValidAbn(digits)) return "That ABN fails the ATO checksum — check for a mistyped or swapped digit.";
  return null;
}

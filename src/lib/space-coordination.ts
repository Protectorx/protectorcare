// BR-1 space coordinator care-plan editor helpers.

/** Only the fields that changed — an empty string clears a text field, numbers stay numbers. */
export function changedFields<T extends Record<string, unknown>>(before: T, after: Partial<T>): Partial<T> {
  const out: Partial<T> = {};
  for (const k of Object.keys(after) as (keyof T)[]) {
    const a = after[k];
    if (a === undefined) continue;
    if (String(a ?? "") !== String(before[k] ?? "")) out[k] = a;
  }
  return out;
}

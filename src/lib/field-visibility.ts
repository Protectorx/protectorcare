/**
 * Role-scoped field visibility (spec §8.3) — the CLIENT-SIDE half.
 *
 * Read this before trusting it: the UI is not the enforcement point and must never be treated as one.
 * `atsi_status`, `country_of_birth` and `means_test_class` are revoked from the `authenticated`
 * Postgres role at the COLUMN level, so no query a browser can make will return them — a support
 * worker's direct `select atsi_status from clients` fails with insufficient_privilege, and `select *`
 * fails too. They come back only from `client_record_for_caller()`, which checks the caller's
 * application role.
 *
 * What this module is for is explaining the outcome: rendering "3 fields hidden by your role"
 * instead of silently showing less, and not offering an input the write would reject.
 *
 * RESTRICTED_CLIENT_FIELDS must stay in step with the column revoke in
 * 20260816120000_phase3_field_visibility.sql. `src/test/field-visibility.test.ts` parses the
 * migration and fails if they diverge — because a field listed here but NOT revoked is the exact
 * failure mode this design exists to avoid: hidden in the UI, served by the API.
 */

/** Columns actually withheld from `authenticated` at the database level. */
export const RESTRICTED_CLIENT_FIELDS = [
  "atsi_status",
  "country_of_birth",
  "means_test_class",
] as const;

/**
 * Fields that carry a visibility RULE but are deliberately NOT revoked.
 *
 * cultural_considerations is the only one: a worker who cannot read "prefers a female worker;
 * observes Ramadan" cannot deliver culturally safe care, so support workers are granted it by the
 * rule. It is listed as a rule so the reason is recorded and an operator can narrow it per tenant.
 */
export const RULED_BUT_VISIBLE_CLIENT_FIELDS = ["cultural_considerations"] as const;

export type RestrictedClientField = (typeof RESTRICTED_CLIENT_FIELDS)[number];

export interface ClientRecordForCaller {
  id: string;
  name: string;
  preferred_name?: string | null;
  date_of_birth?: string | null;
  gender?: string | null;
  segment?: string | null;
  status?: string | null;
  primary_language?: string | null;
  requires_interpreter?: boolean | null;
  support_coordination_level?: number | null;
  /** Present only when the caller's role permits it — ABSENT, not null, when withheld. */
  cultural_considerations?: string | null;
  atsi_status?: string | null;
  country_of_birth?: string | null;
  means_test_class?: string | null;
  /** Which fields the server withheld from this caller. */
  _withheld: string[];
}

const LABELS: Record<string, string> = {
  atsi_status: "Aboriginal and/or Torres Strait Islander status",
  country_of_birth: "Country of birth",
  means_test_class: "Means-test class",
  cultural_considerations: "Cultural considerations",
};

export const fieldLabel = (f: string): string => LABELS[f] ?? f;

/**
 * Was this field withheld, as opposed to simply not recorded?
 *
 * The server OMITS restricted keys rather than nulling them, which is what makes the distinction
 * possible — a null means "nobody has filled this in", an absent key means "you may not see it".
 * Collapsing the two would tell a manager a field is empty when it is actually populated.
 */
export function isWithheld(record: Pick<ClientRecordForCaller, "_withheld">, field: string): boolean {
  return (record._withheld ?? []).includes(field);
}

/** "Aboriginal and/or Torres Strait Islander status and 2 other fields are hidden by your role." */
export function describeWithheld(withheld: string[] | null | undefined): string | null {
  const list = withheld ?? [];
  if (list.length === 0) return null;
  if (list.length === 1) return `${fieldLabel(list[0])} is hidden by your role.`;
  const [first, ...rest] = list;
  return `${fieldLabel(first)} and ${rest.length} other field${rest.length === 1 ? "" : "s"} are hidden by your role.`;
}

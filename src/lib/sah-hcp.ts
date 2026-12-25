// S02: Support at Home for people who were on a Home Care Package. Pure helpers for the HCP transition panel and the
// budgets page; every figure is worked out on the server (sah_hcp_overview, sah_hcp_exit_obligations), these only
// label, check input and explain errors.

import { orgToday } from "@/lib/org-date";

export type HcpPortion = "commonwealth_held" | "provider_held_commonwealth" | "participant";
export type HcpKind = "opening" | "drawdown" | "contribution_paid" | "returned" | "refunded" | "adjustment" | "received";

/** First approval on or before this date: grandfathered contribution arrangements (program manual 9.4.1). */
export const GRANDFATHERED_BY = "2024-09-12";
/** Support at Home began, and HCP recipients transitioned, on this date. */
export const TRANSITION_DATE = "2025-11-01";

export const PORTION_LABEL: Record<HcpPortion, string> = {
  commonwealth_held: "Commonwealth portion held by Services Australia (home care account)",
  provider_held_commonwealth: "Commonwealth portion held by us",
  participant: "Participant portion held by us",
};

export const KIND_LABEL: Record<HcpKind, string> = {
  opening: "Opening balance",
  drawdown: "Drawn down for services",
  contribution_paid: "Paid the participant's contributions",
  returned: "Returned to Services Australia",
  received: "Received from us into the home care account",
  refunded: "Refunded to the participant",
  adjustment: "Adjustment",
};

/** The movements staff can record for a portion (received is written by the server with a return). */
export function kindsFor(portion: HcpPortion): HcpKind[] {
  switch (portion) {
    case "participant":
      return ["opening", "contribution_paid", "refunded", "adjustment"];
    case "provider_held_commonwealth":
      return ["opening", "drawdown", "returned", "adjustment"];
    default:
      return ["opening", "drawdown", "adjustment"];
  }
}

/** Kinds whose movement must say what it is (a statement, a notice, a payment). */
export function needsReference(kind: HcpKind): boolean {
  return kind === "adjustment" || kind === "contribution_paid" || kind === "refunded" || kind === "returned";
}

/**
 * Whether an amount typed for a movement is acceptable: dollars and cents, not zero; positive except for an
 * adjustment (which can go either way).
 */
export function validMovementAmount(kind: HcpKind, raw: string): boolean {
  const s = raw.trim();
  if (!/^-?\d+(\.\d{1,2})?$/.test(s)) return false;
  const n = Number(s);
  if (!Number.isFinite(n)) return false;
  if (n === 0) return kind === "opening";
  return kind === "adjustment" ? true : n > 0;
}

/** Grandfathered by the first approval date (the server decides the same way). */
export function isGrandfathered(firstApproval: string | null | undefined): boolean {
  return !!firstApproval && firstApproval <= GRANDFATHERED_BY;
}

/** What a grandfathered person can be charged, in words, for the panel. */
export function grandfatheredRule(firstApproval: string | null | undefined, paidFee: boolean | null | undefined): string {
  if (!firstApproval) {
    return "Enter the first approval date: approved on or before 12 September 2024 means grandfathered contributions.";
  }
  if (!isGrandfathered(firstApproval)) {
    return "Not grandfathered: the ongoing Support at Home contribution rates apply (from Services Australia's notice).";
  }
  if (paidFee === false) return "Grandfathered and paid no income-tested care fee under the package: no contributions, ever.";
  if (paidFee === true) {
    return "Grandfathered: independence and everyday-living contributions of at most 25%, as Services Australia notifies them.";
  }
  return "Grandfathered: say whether an income-tested care fee was paid under the package (none paid: no contributions).";
}

/**
 * The first day of the organisation's current calendar quarter (YYYY-MM-DD), from the organisation's own date. This is
 * the key Support at Home buckets are stored under. Not toISOString() on local midnight: that is UTC, so in Australia
 * it gave the day before the quarter (the server now reads that as the quarter and refuses any other day).
 */
export function orgQuarterStart(now: Date = new Date()): string {
  return quarterStartOf(orgToday(now));
}

/** The first day of the calendar quarter of an ISO date. */
export function quarterStartOf(iso: string): string {
  const [y, m] = iso.split("-").map(Number);
  const qm = Math.floor((m - 1) / 3) * 3 + 1;
  return `${y}-${String(qm).padStart(2, "0")}-01`;
}

/** Plain words for the server's refusals. */
export function hcpError(message: string | undefined | null): string {
  const m = String(message ?? "");
  if (m.includes("not_transitioned")) return "Record the client's Home Care Package transition first.";
  if (m.includes("not_aged_care")) return "Only an aged-care client can have a Home Care Package transition.";
  if (m.includes("hcp_level_invalid")) return "The HCP level is 1, 2, 3 or 4.";
  if (m.includes("sah_hcpt_dates_ck")) return "The transition date is 1 November 2025 or later, and the first approval is on or before it.";
  if (m.includes("grandfathered_rates_conflict")) return "Recorded contribution rates are above what a grandfathered person can pay: correct them first.";
  if (m.includes("grandfathered_basis_in_use")) return "Rates are recorded with the grandfathered basis: change them first, or keep a first approval on or before 12 September 2024.";
  if (m.includes("opening_exists")) return "That portion already has an opening balance: record an adjustment instead.";
  if (m.includes("no_opening")) return "Record that portion's opening balance first (it can be nil).";
  if (m.includes("before_opening")) return "That date is before the portion's opening balance.";
  if (m.includes("claim_quarter_required")) return "Choose the quarter whose claims the draw-down paid.";
  if (m.includes("no_provider_held_portion")) return "Someone first approved after 1 September 2021 has no Commonwealth portion held by the provider.";
  if (m.includes("has_movements")) return "Unspent funds are recorded for this client: correct them with adjustments instead of removing the transition.";
  if (m.includes("hcp_quarters_provisioned")) return "Quarters were provisioned from the HCP level, so the transition stays.";
  if (m.includes("insufficient_balance")) return "That portion does not hold enough for this movement.";
  if (m.includes("reference_required")) return "Say what this movement is (a statement, a Services Australia notice, a payment).";
  if (m.includes("positive figure")) return "Enter the amount as a positive figure; the kind of movement says which way it goes.";
  if (m.includes("amount_invalid")) return "Enter an amount in dollars and cents (only an opening balance can be nil).";
  if (m.includes("sah_hcpu_kind_portion_ck")) return "That movement does not apply to that portion.";
  if (m.includes("before_transition")) return "The client transitioned after that quarter.";
  if (m.includes("No Support at Home budget loaded for HCP level")) return "No budget is loaded for that HCP level and quarter: the platform administrator loads it from the Schedule of Subsidies and Supplements for Support at Home.";
  if (m.includes("first day of a calendar quarter")) return "Choose the first day of a quarter.";
  if (m.includes("platform admin only")) return "Platform admin only: these are national figures shared by every organisation.";
  if (m.includes("read_only")) return "Your access is read-only.";
  if (m.includes("not authorised") || m.includes("not in your organisation")) return "Only managers and administrators of this organisation can do this.";
  return m || "Something went wrong";
}

// Where a shift's support happens, for NDIS pricing (20261223232400_shift_service_location.sql).
//
// A claim made from a shift is priced (national / remote / very remote) at the shift's service
// location when it has one, else at the participant's address. The shift form pre-fills the
// participant's address; a shift left there stores nothing (blank = the participant's address),
// so only a support delivered somewhere else is recorded, priced there and audited.

import type { NdisRegion } from "@/lib/ndis-remoteness";

export interface ServiceLocationInput {
  postcode: string;
  locality: string;
  reason: string;
}

export interface ParticipantAddress {
  zip_code?: string | null;
  city?: string | null;
}

export interface ServiceLocationPatch {
  service_postcode: string | null;
  service_locality: string | null;
  service_location_reason: string | null;
}

/** What the database returns from ndis_shift_location_check. */
export interface ShiftLocationCheck {
  region?: NdisRegion;
  derived_region?: NdisRegion;
  home_region: NdisRegion | null;
  reason_required: boolean;
  ambiguous?: boolean;
  lookup_basis?: string;
}

export const MIN_REASON_LENGTH = 10;

const tidy = (s: string | null | undefined) => (s ?? "").trim();

/** The form's starting values: the participant's address. */
export function defaultServiceLocation(home: ParticipantAddress | null | undefined): ServiceLocationInput {
  const raw = tidy(home?.zip_code);
  const postcode = /^\d{4}$/.test(raw) ? raw : "";
  return { postcode, locality: postcode ? tidy(home?.city) : "", reason: "" };
}

/** The participant's own address, compared the way a person would read it (case and spaces ignored). */
export function isParticipantAddress(v: ServiceLocationInput, home: ParticipantAddress | null | undefined): boolean {
  const postcode = tidy(v.postcode);
  if (!postcode) return true;
  return postcode === tidy(home?.zip_code) && tidy(v.locality).toLowerCase() === tidy(home?.city).toLowerCase();
}

/** The columns to write. A blank location, or the participant's own address, is stored as nothing. */
export function serviceLocationPatch(v: ServiceLocationInput, home: ParticipantAddress | null | undefined): ServiceLocationPatch {
  if (isParticipantAddress(v, home)) {
    return { service_postcode: null, service_locality: null, service_location_reason: null };
  }
  return {
    service_postcode: tidy(v.postcode),
    service_locality: tidy(v.locality) || null,
    service_location_reason: tidy(v.reason) || null,
  };
}

export const MAX_REASON_LENGTH = 500;
export const MAX_LOCALITY_LENGTH = 100;

/** Where the price-region check for the typed place stands. */
export type LocationCheckState = "ok" | "loading" | "error";

/**
 * Why the form can't be saved yet, or null. The database applies the same rules on save. Until the
 * check has said no reason is needed (still running, or it failed), a reason is asked for anyway:
 * the database would refuse a place priced above home without one, and the form must not let that
 * through just because the answer hasn't arrived.
 */
export function serviceLocationProblem(
  v: ServiceLocationInput,
  home: ParticipantAddress | null | undefined,
  check: ShiftLocationCheck | null | undefined,
  state: LocationCheckState = "ok",
): string | null {
  const postcode = tidy(v.postcode);
  if (postcode && !/^\d{4}$/.test(postcode)) return "The service postcode must be four digits.";
  if (isParticipantAddress(v, home)) return null;
  if (tidy(v.reason).length >= MIN_REASON_LENGTH) return null;
  if (state === "loading") return "Checking the price region for this place...";
  if (state === "error") {
    return `Couldn't check the price region for this place. Say why the support happens there (at least ${MIN_REASON_LENGTH} characters) to save anyway.`;
  }
  if (check?.reason_required) {
    return `This place prices the shift higher than the participant's address. Say why the support happens there (at least ${MIN_REASON_LENGTH} characters).`;
  }
  return null;
}

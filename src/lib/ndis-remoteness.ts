// NDIS price regions (national / remote / very remote) and where a support is priced.
//
// The authoritative decision is made in the database, on every claim row, by
// tg_enforce_claim_gates() (supabase/migrations/20261220100000_ndis_pricing_region.sql): it stamps
// `pricing_region` and `pricing_region_detail` and reads the cap for that region. This module holds
// the pure rules the screens need to agree with it: the region a rating maps to, which claims are
// priced at the provider's location, and the price for a region.
//
// Rules (NDIS Pricing Schedule 2026-27, Part 1 "Geographic location"; PAPL 2025-26 v1.1 pp.30-32):
// - MMM 1-5 national, MMM 6 remote (price limits ~40% higher), MMM 7 very remote (~50% higher),
//   with the NDIA's isolated towns reclassified (e.g. Broken Hill 2880: MMM 3, priced as remote).
// - The location is where the support takes place. Telehealth, non-face-to-face supports and
//   NDIA-requested reports are priced where the person delivering them is.
// - An item with no remote amount gets no loading: the national amount applies.

export type NdisRegion = "national" | "remote" | "very_remote";
export const NDIS_REGIONS: readonly NdisRegion[] = ["national", "remote", "very_remote"] as const;

export const REGION_LABEL: Record<NdisRegion, string> = {
  national: "National",
  remote: "Remote (MMM 6)",
  very_remote: "Very remote (MMM 7)",
};

export type DeliveryMode = "in_person" | "telehealth" | "non_face_to_face";
export const DELIVERY_MODES: readonly DeliveryMode[] = ["in_person", "telehealth", "non_face_to_face"] as const;

/** Claim types priced at the provider's location (telehealth, non-face-to-face, NDIA-requested report). */
export const PROVIDER_LOCATED_CLAIM_TYPES = ["THLT", "NF2F", "REPW"] as const;

export type PricingLocationKind = "provider_location" | "service_address" | "participant_address";

/** Mirror of public.ndis_pricing_location_kind(): which place a claim is priced at. */
export function pricingLocationKind(
  claimType: string | null | undefined,
  deliveryMode: string | null | undefined,
  servicePostcode: string | null | undefined,
): PricingLocationKind {
  const type = String(claimType ?? "").trim().toUpperCase();
  if ((PROVIDER_LOCATED_CLAIM_TYPES as readonly string[]).includes(type)
      || deliveryMode === "telehealth" || deliveryMode === "non_face_to_face") {
    return "provider_location";
  }
  if (String(servicePostcode ?? "").trim() !== "") return "service_address";
  return "participant_address";
}

/** Mirror of public.ndis_region_for_mmm(): the region for an (NDIS-adjusted) MMM rating. */
export function regionForNdisMmm(mmm: number | null | undefined): NdisRegion | null {
  if (mmm == null || !Number.isInteger(mmm)) return null;
  if (mmm >= 1 && mmm <= 5) return "national";
  if (mmm === 6) return "remote";
  if (mmm === 7) return "very_remote";
  return null;
}

/** A stored region value, or undefined when it is missing or not one of the three. */
export function parseRegion(value: unknown): NdisRegion | undefined {
  return (NDIS_REGIONS as readonly unknown[]).includes(value) ? (value as NdisRegion) : undefined;
}

export interface RegionalPrices {
  price_national: number | string | null;
  price_remote?: number | string | null;
  price_very_remote?: number | string | null;
}

/**
 * The price (cap) for a region. A remote or very remote amount that is missing, zero or not a
 * number means the item is not eligible for the loading, so the national amount applies. Returns
 * null when there is no usable national amount either (e.g. a quotable item).
 */
export function priceForRegion(row: RegionalPrices | null | undefined, region: NdisRegion): number | null {
  if (!row) return null;
  const usable = (v: unknown): number | null => {
    if (v == null || v === "") return null;
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : null;
  };
  const national = usable(row.price_national);
  if (region === "remote") return usable(row.price_remote) ?? national;
  if (region === "very_remote") return usable(row.price_very_remote) ?? national;
  return national;
}

/**
 * The unit price to pre-fill when the item or region changes: the item's price for the region, but
 * only when the current value is blank or is one of the item's own published prices (so it was
 * pre-filled). A price the user typed is never replaced. Returns null when nothing should change.
 */
export function repriceForRegion(
  item: RegionalPrices | null | undefined,
  region: NdisRegion,
  current: string,
): string | null {
  const target = priceForRegion(item, region);
  if (target == null) return null;
  const value = Number(current);
  const prefilled = current.trim() === "" || NDIS_REGIONS.some((r) => priceForRegion(item, r) === value);
  return prefilled && value !== target ? String(target) : null;
}

/**
 * The postcode at the end of a free-text Australian address, written after the state
 * ("1 Oxide St, Broken Hill NSW 2880"). Anything else is not trusted: a street or lot number
 * ("4825 Bruce Highway, Gin Gin QLD") would otherwise be read as a remote postcode.
 */
export function parseAuPostcode(address: string | null | undefined): string | null {
  const m = /\b(?:NSW|VIC|QLD|SA|WA|TAS|NT|ACT)\b[\s,.]*([0-9]{4})\s*$/i.exec(String(address ?? "").trim());
  return m ? m[1] : null;
}

/** What the database recorded about how a claim's region was decided (ndis_pricing_region_for()). */
export interface PricingRegionDetail {
  region: NdisRegion;
  derived_region: NdisRegion;
  override: boolean;
  ndis_mmm: number | null;
  ambiguous: boolean;
  lookup_basis: string;
  classification: string | null;
  location_kind: PricingLocationKind;
  location_source: string | null;
  postcode: string | null;
  locality: string | null;
  on_date: string;
  /** The participant's own region (preview, and claims with a typed location). */
  home_region?: NdisRegion | null;
}

const REGION_RANK: Record<NdisRegion, number> = { national: 1, remote: 2, very_remote: 3 };

/**
 * Does saving this claim need a reason? An override always does; so does a location typed on the
 * claim that prices it above the participant's own address (the claim trigger enforces both).
 */
export function regionReasonRequired(d: PricingRegionDetail | null | undefined, override: NdisRegion | null | undefined): boolean {
  if (override) return true;
  if (!d || d.location_source !== "claim") return false;
  return REGION_RANK[d.derived_region] > REGION_RANK[d.home_region ?? "national"];
}

const LOCATION_WORDS: Record<string, string> = {
  participant: "the participant's address",
  claim: "the location entered on the claim",
  shift: "the service location on the shift",
  worker_site: "the worker's site",
  shift_site: "the shift's site",
  participant_site: "the participant's servicing site",
  only_site: "the organisation's site",
  provider: "the provider's site",
};

/** One line for the screen: what region applies and why, and what to check when it is uncertain. */
export function describePricingRegion(d: PricingRegionDetail | null | undefined): { text: string; warning: string | null } {
  if (!d) return { text: "Price region not worked out yet.", warning: null };
  const place = [d.locality, d.postcode].filter(Boolean).join(" ");
  const from = LOCATION_WORDS[d.location_source ?? ""] ?? "the recorded location";
  const region = REGION_LABEL[d.region] ?? d.region;
  if (d.override) {
    return {
      text: `${region} — recorded override (derived: ${REGION_LABEL[d.derived_region] ?? d.derived_region}).`,
      warning: null,
    };
  }
  const text = place ? `${region} — from ${from} (${place}).` : `${region} — ${from} has no postcode.`;
  switch (d.lookup_basis) {
    case "no_postcode":
      return { text, warning: `No postcode for ${from}, so the national cap applies. Add the address to price a remote support correctly.` };
    case "invalid_postcode":
    case "unknown_postcode":
      return { text, warning: `Postcode ${d.postcode ?? ""} is not an Australian postal area, so the national cap applies.` };
    case "postcode_locality_unmatched":
      return { text, warning: `"${d.locality ?? ""}" is not an ABS locality in postcode ${d.postcode ?? ""}, so the postcode as a whole was used. Check the suburb's spelling.` };
    case "no_classification_for_date":
      return { text, warning: "Supports delivered before 24 November 2025 used MMM 2019, which is not loaded: the national cap applies. Record an override if the place was remote." };
    default:
      return d.ambiguous
        ? { text, warning: "This place spans more than one price region, so the lowest applies. Add the suburb, check the address in the Health Workforce Locator, or record an override." }
        : { text, warning: null };
  }
}

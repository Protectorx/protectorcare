// The NDIS price cap for a provider's registration (ndis_price_limit / ndis_claim_price_limit_preview,
// 20261223100000_ndis_unregistered_price_limits.sql). From 1 Jan 2027 a provider not registered with the
// NDIS Commission for a support's registration group is capped at lower amounts for some supports, and
// some items may be claimed only by a registered provider. The database decides the cap on every
// claim; these helpers only explain it and steer a pre-filled price.

export interface PriceLimit {
  cap: number | null;
  registered_cap: number | null;
  basis: "not_differentiated" | "registered" | "unregistered" | "registered_only";
  registration_group: string | null;
}

/** NDIS support item numbers, including the suffixed forms (e.g. 01_801_0138_1_1_ADL). */
export const SUPPORT_ITEM_RE = /^\d{2}_\d{3}_\d{4}_\d_\d(_[A-Z]+)?$/;

/** The first row of an RPC that returns a table (PostgREST gives an array). */
export function firstLimit(rows: PriceLimit[] | PriceLimit | null | undefined): PriceLimit | null {
  return (Array.isArray(rows) ? rows[0] : rows) ?? null;
}

const aud = (n: number | null | undefined) =>
  n == null ? "—" : Number(n).toLocaleString("en-AU", { style: "currency", currency: "AUD" });

/** A sentence for a cap that is lower, or absent, because of registration; null otherwise. */
export function registrationLimitNote(limit: PriceLimit | null | undefined): string | null {
  if (!limit) return null;
  if (limit.basis === "registered_only") {
    return `Only a provider registered with the NDIS Commission for registration group ${limit.registration_group} can claim this support, and this organisation is not recorded as registered for it.`;
  }
  if (limit.basis === "unregistered" && limit.cap != null) {
    return `Capped at ${aud(limit.cap)} (registered ${aud(limit.registered_cap)}): this organisation is not recorded as registered for registration group ${limit.registration_group} on that date.`;
  }
  return null;
}

/**
 * The price to pre-fill once the registration cap is known: when the form still holds one of the item's
 * published (registered) prices and the cap for this provider is lower, the cap. A price the user typed
 * themselves is left alone, as is a price already at or below the cap. null = no change.
 */
export function prefillForLimit(
  limit: PriceLimit | null | undefined, current: string, published: Array<number | null | undefined>,
): string | null {
  if (!limit || limit.basis !== "unregistered" || limit.cap == null) return null;
  const price = Number(current);
  if (current.trim() === "" || !Number.isFinite(price)) return null;
  if (!published.some((p) => p != null && Math.abs(Number(p) - price) < 0.005)) return null;
  return price > limit.cap ? String(limit.cap) : null;
}

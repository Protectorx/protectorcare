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
export const SUPPORT_ITEM_RE = /^\d{2}_[0-9A-Z]{3,9}_\d{4}_\d_\d(_[A-Z]+)?$/;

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

const same = (a: number, b: number) => Math.abs(a - b) < 0.005;

/**
 * The price to pre-fill once the registration cap is known. It only ever moves a price this screen put
 * there: one of the item's published (registered) prices, or the cap it pre-filled last time
 * (`previousPrefill`, e.g. before the region changed). A price the user typed is left alone.
 * - unregistered: a published price above the cap goes down to the cap; an earlier pre-filled cap
 *   follows the new cap.
 * - registered / not differentiated: an earlier pre-filled cap goes back to the registered cap.
 * null = no change.
 */
export function prefillForLimit(
  limit: PriceLimit | null | undefined, current: string, published: Array<number | null | undefined>,
  previousPrefill?: string | null,
): string | null {
  if (!limit) return null;
  const price = Number(current);
  if (current.trim() === "" || !Number.isFinite(price)) return null;
  const ours = previousPrefill != null && previousPrefill.trim() !== "" && same(Number(previousPrefill), price);
  const isPublished = published.some((p) => p != null && same(Number(p), price));
  if (!ours && !isPublished) return null;
  if (limit.basis === "unregistered" && limit.cap != null) {
    if (same(price, limit.cap)) return null;
    return ours || price > limit.cap ? String(limit.cap) : null;
  }
  if (ours && limit.basis !== "registered_only" && limit.registered_cap != null && !same(price, limit.registered_cap)) {
    return String(limit.registered_cap);
  }
  return null;
}

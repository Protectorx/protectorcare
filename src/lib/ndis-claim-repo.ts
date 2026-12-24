// Data access for the NDIS bulk claim flow: load the current-effective price
// guide, the provider profile (RegistrationNumber + ABN), and log every claim
// state transition to ndis_claim_events. Keeps NDISClaimsManager thin.
import { orgToday } from "@/lib/org-date";
import { supabase } from "@/integrations/supabase/client";
import { dbUntyped, dbRpc } from "@/integrations/supabase/db";
import type { PriceGuideMap } from "@/lib/ndis-bulk-claim";
import type { PricingRegionDetail, NdisRegion } from "@/lib/ndis-remoteness";
import { normalizeAbn } from "@/lib/abn";
import { normalizeRegistrationNumber } from "@/lib/ndis-bulk-claim";

/** Load the CURRENT-EFFECTIVE NDIS price guide into a PriceGuideMap keyed by
 *  support_item_number. Caps come from here (versioned, effective-dated) — never
 *  hardcoded. */
export async function loadCurrentPriceGuide(): Promise<PriceGuideMap> {
  const today = orgToday();
  const { data, error } = await dbUntyped
    .from("ndis_price_guide")
    .select("support_item_number, unit, price_national, price_remote, price_very_remote, effective_from, effective_to")
    .lte("effective_from", today)
    .or(`effective_to.is.null,effective_to.gte.${today}`);
  if (error) throw error;
  const map: PriceGuideMap = new Map();
  for (const r of (data ?? []) as any[]) {
    // If multiple effective rows exist for an item, keep the latest-starting one.
    const existing = map.get(r.support_item_number);
    if (!existing) {
      map.set(r.support_item_number, {
        priceNational: Number(r.price_national),
        priceRemote: r.price_remote == null ? null : Number(r.price_remote),
        priceVeryRemote: r.price_very_remote == null ? null : Number(r.price_very_remote),
        unit: r.unit ?? "",
      });
    }
  }
  return map;
}

export interface ProviderProfile {
  registrationNumber: string;
  abn: string;
}

/**
 * Provider NDIS RegistrationNumber + ABN for the bulk file (same on every row): the organisation's own NDIS
 * registration (tenant_registrations, program 'ndis', set under Admin, Registration), only once it is registered
 * and verified, and its ABN (tenants.abn, set under Settings, Company). The API's /v1/provider reads the same
 * two (backend/src/functions/public_api.rs). The number goes out as digits only, as the NDIA asks.
 *
 * This used to read compliance_business_profiles by tenant_id. That table belongs to the compliance-pack
 * purchase, is keyed by email and has no tenant_id, so the lookup always failed and every bulk file went out
 * with a blank RegistrationNumber and ABN. A failed read now throws, so the file is never built from it.
 */
export async function loadProviderProfile(tenantId: string): Promise<ProviderProfile> {
  const [reg, org] = await Promise.all([
    dbUntyped.from("tenant_registrations")
      .select("registration_number")
      .eq("tenant_id", tenantId)
      .eq("program", "ndis")
      .eq("status", "registered")
      .not("verified_at", "is", null)
      .maybeSingle(),
    dbUntyped.from("tenants")
      .select("abn")
      .eq("id", tenantId)
      .maybeSingle(),
  ]);
  if (reg.error) throw new Error(`Couldn't read your organisation's NDIS registration: ${reg.error.message}`);
  if (org.error) throw new Error(`Couldn't read your organisation's ABN: ${org.error.message}`);
  const registration = reg.data as { registration_number?: string | null } | null;
  const tenant = org.data as { abn?: string | null } | null;
  return {
    registrationNumber: normalizeRegistrationNumber(registration?.registration_number),
    abn: normalizeAbn(tenant?.abn),
  };
}

export interface ClaimEvent {
  claimId?: string | null;
  claimReference?: string | null;
  fromStatus?: string | null;
  toStatus: string;
  eventType: "created" | "validated" | "exported" | "submitted" | "payment_outcome";
  detail?: Record<string, unknown>;
}

/** Append a claim state-transition to the audit/reconciliation log. Best-effort;
 *  a logging failure must not fail the claim operation. */
export async function logClaimEvent(tenantId: string, userId: string | null, ev: ClaimEvent): Promise<void> {
  try {
    await dbUntyped.from("ndis_claim_events").insert({
      tenant_id: tenantId,
      claim_id: ev.claimId ?? null,
      claim_reference: ev.claimReference ?? null,
      from_status: ev.fromStatus ?? null,
      to_status: ev.toStatus,
      event_type: ev.eventType,
      detail: ev.detail ?? null,
      created_by: userId,
    });
  } catch (e) {
    console.warn("[ndis] logClaimEvent failed", e);
  }
}

/** Deterministic claim reference when one isn't set yet (unique per tenant via
 *  the DB index). */
export function deriveClaimReference(claimId: string): string {
  return `CLM-${claimId.slice(0, 8).toUpperCase()}`;
}

export interface PricingPreviewArgs {
  clientId: string;
  /** Delivery date (YYYY-MM-DD): the MMM release and isolated-town list in force that day apply. */
  on: string;
  claimType?: string | null;
  deliveryMode?: string | null;
  servicePostcode?: string | null;
  serviceLocality?: string | null;
  override?: NdisRegion | null;
}

/** The price region a new claim would get: the same rules the claim trigger applies on save
 *  (ndis_claim_pricing_preview), run as the signed-in user. */
export async function previewClaimPricingRegion(a: PricingPreviewArgs): Promise<PricingRegionDetail | null> {
  const { data, error } = await dbRpc<PricingRegionDetail>("ndis_claim_pricing_preview", {
    _client_id: a.clientId,
    _on: a.on,
    _claim_type: a.claimType || null,
    _delivery_mode: a.deliveryMode || null,
    _service_postcode: a.servicePostcode || null,
    _service_locality: a.serviceLocality || null,
    _override: a.override || null,
  });
  if (error) throw new Error(error.message);
  return data ?? null;
}

export interface RemotenessLookup {
  region: NdisRegion;
  ndis_mmm: number | null;
  ambiguous: boolean;
  basis: string;
  classification: string | null;
}

/** NDIS price region of a place on a date (ndis_remoteness): isolated town, else the locality's
 *  MMM 2023 rating in that postcode, else the postcode's; a place spanning regions gets the lowest. */
export async function lookupNdisRemoteness(postcode: string | null, locality: string | null, on: string): Promise<RemotenessLookup> {
  const { data, error } = await dbRpc<RemotenessLookup[]>("ndis_remoteness", {
    _postcode: postcode, _locality: locality, _on: on,
  });
  if (error) throw new Error(error.message);
  const row = Array.isArray(data) ? data[0] : (data as unknown as RemotenessLookup | null);
  if (!row) throw new Error("The remoteness lookup returned nothing.");
  return row;
}

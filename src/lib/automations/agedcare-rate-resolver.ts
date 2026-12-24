import { orgToday } from "@/lib/org-date";
import { dbUntyped } from "@/integrations/supabase/db";

// Single source of truth for the aged-care hourly rate used by the finance + service-record
// automations. Support at Home (SaH) is the CURRENT program (replaced HCP on 2025-11-01), so we
// resolve SaH first and fall back to the legacy HCP table. FAIL-CLOSED: returns null when neither
// has a loaded rate — callers must skip loudly, never fabricate an amount.
//
// SaH matching: the shift's service_type is matched (case-insensitive) against a loaded
// sah_price_guide row's service_code OR service_category. If the operator hasn't loaded a SaH row
// for that service, it won't resolve — that's intended (load the official caps via the Price Guide
// tab). Matching is done in JS over the (small) active rate set to avoid any query-injection surface.

export interface AgedCareRate {
  ratePerHour: number;
  source: "sah_price_guide" | "hcp_price_guide";
  label: string;
}

export async function resolveAgedCareRate(opts: {
  tenantId: string;
  serviceType?: string | null;
  hcpLevel?: string | number | null;
}): Promise<AgedCareRate | null> {
  const today = orgToday();

  // 1) Support at Home (current program) — match the shift's service_type to a loaded SaH service.
  if (opts.serviceType) {
    const st = String(opts.serviceType).trim().toLowerCase();
    if (st) {
      const { data: sahRows } = await dbUntyped.from("sah_price_guide")
        .select("service_code, service_name, service_category, price_cap, effective_from, effective_to, is_active")
        .eq("tenant_id", opts.tenantId)
        .eq("is_active", true);
      const match = ((sahRows ?? []) as any[])
        .filter((r) =>
          r.effective_from <= today && (!r.effective_to || r.effective_to >= today)
          && (String(r.service_code).toLowerCase() === st || String(r.service_category).toLowerCase() === st))
        .sort((a, b) => (String(b.effective_from) > String(a.effective_from) ? 1 : -1))[0];
      if (match && Number(match.price_cap) > 0) {
        return { ratePerHour: Number(match.price_cap), source: "sah_price_guide", label: `SaH ${match.service_name}` };
      }
    }
  }

  // 2) Legacy HCP fallback (by care-plan level).
  if (opts.hcpLevel) {
    const { data: hcp } = await dbUntyped.from("hcp_price_guide")
      .select("government_subsidy_rate, client_contribution")
      .eq("hcp_level", opts.hcpLevel)
      .maybeSingle();
    if (hcp) {
      const rate = Number((hcp as any).government_subsidy_rate) + Number((hcp as any).client_contribution || 0);
      if (rate > 0) return { ratePerHour: rate, source: "hcp_price_guide", label: `HCP L${opts.hcpLevel}` };
    }
  }

  return null;
}

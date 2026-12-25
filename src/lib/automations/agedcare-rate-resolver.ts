import { orgToday } from "@/lib/org-date";
import { dbUntyped } from "@/integrations/supabase/db";

// Single source of truth for the aged-care hourly rate used by the finance + service-record
// automations. Support at Home (SaH) is the CURRENT program (replaced HCP on 2025-11-01), so we
// resolve SaH for services from 1 Nov 2025 and the legacy HCP table only for services before then, both at the
// service date. FAIL-CLOSED: returns null when neither has a loaded rate — callers must skip loudly, never
// fabricate an amount.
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

/** Support at Home replaced Home Care Packages for services delivered from this date. */
export const SAH_START_DATE = "2025-11-01";

export interface HcpPriceRow {
  service_code?: string | null;
  service_category?: string | null;
  government_subsidy_rate: number | string | null;
  client_contribution: number | string | null;
  effective_from: string | null;
  effective_to: string | null;
  is_active: boolean | null;
  review_status: string | null;
}

/**
 * The legacy HCP rate for a service on a date, or null. Home Care Package rates price only services delivered before
 * Support at Home began (1 Nov 2025): a transitioned HCP care recipient's later services are Support at Home services.
 * Only active, reviewed rows in force on the service date for that service (by service code, else category) count,
 * the latest first. Fail-closed: no service, no match, or two different rates on the latest date give null.
 */
export function pickHcpRate(rows: HcpPriceRow[], serviceDate: string, serviceType?: string | null): number | null {
  if (!serviceDate || serviceDate >= SAH_START_DATE) return null;
  const st = String(serviceType ?? "").trim().toLowerCase();
  if (!st) return null;
  const inForce = rows.filter((r) =>
    r.is_active !== false
    && (r.review_status ?? "active") === "active"
    && (!r.effective_from || r.effective_from <= serviceDate)
    && (!r.effective_to || r.effective_to >= serviceDate));
  const byCode = inForce.filter((r) => String(r.service_code ?? "").trim().toLowerCase() === st);
  const matches = byCode.length > 0 ? byCode : inForce.filter((r) => String(r.service_category ?? "").trim().toLowerCase() === st);
  if (matches.length === 0) return null;
  const latest = matches.reduce((d, r) => (String(r.effective_from ?? "") > d ? String(r.effective_from ?? "") : d), "");
  const rates = new Set(matches
    .filter((r) => String(r.effective_from ?? "") === latest)
    .map((r) => Number(r.government_subsidy_rate) + Number(r.client_contribution || 0)));
  if (rates.size !== 1) return null;
  const [rate] = [...rates];
  return Number.isFinite(rate) && rate > 0 ? rate : null;
}

export async function resolveAgedCareRate(opts: {
  tenantId: string;
  serviceType?: string | null;
  hcpLevel?: string | number | null;
  /** The date the service was delivered (YYYY-MM-DD). Rates are those in force that day; defaults to today. */
  serviceDate?: string | null;
}): Promise<AgedCareRate | null> {
  const day = opts.serviceDate || orgToday();

  // 1) Support at Home (current program) — match the shift's service_type to a loaded SaH service in force that day.
  if (opts.serviceType && day >= SAH_START_DATE) {
    const st = String(opts.serviceType).trim().toLowerCase();
    if (st) {
      const { data: sahRows, error } = await dbUntyped.from("sah_price_guide")
        .select("service_code, service_name, service_category, price_cap, effective_from, effective_to, is_active")
        .eq("tenant_id", opts.tenantId)
        .eq("is_active", true);
      if (error) {
        console.error("[agedcare-rate-resolver] Support at Home price guide not readable:", error.message);
        return null;
      }
      const match = ((sahRows ?? []) as any[])
        .filter((r) =>
          r.effective_from <= day && (!r.effective_to || r.effective_to >= day)
          && (String(r.service_code).toLowerCase() === st || String(r.service_category).toLowerCase() === st))
        .sort((a, b) => (String(b.effective_from) > String(a.effective_from) ? 1 : -1))[0];
      if (match && Number(match.price_cap) > 0) {
        return { ratePerHour: Number(match.price_cap), source: "sah_price_guide", label: `SaH ${match.service_name}` };
      }
    }
  }

  // 2) Legacy HCP rates (by care-plan level), only for services delivered before Support at Home began.
  if (opts.hcpLevel && day < SAH_START_DATE) {
    const { data: hcp, error } = await dbUntyped.from("hcp_price_guide")
      .select("service_code, service_category, government_subsidy_rate, client_contribution, effective_from, effective_to, is_active, review_status")
      .eq("tenant_id", opts.tenantId)
      .eq("hcp_level", opts.hcpLevel);
    if (error) {
      console.error("[agedcare-rate-resolver] HCP price guide not readable:", error.message);
      return null;
    }
    const rate = pickHcpRate((hcp ?? []) as HcpPriceRow[], day, opts.serviceType);
    if (rate) return { ratePerHour: rate, source: "hcp_price_guide", label: `HCP L${opts.hcpLevel}` };
  }

  return null;
}

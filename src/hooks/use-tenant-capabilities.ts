import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";

export type CareSegment = "ndis" | "aged_care";
export type CareCapability =
  | "care.ndis"
  | "care.aged_care"
  | "care.aged_care_residential";

export interface TenantCapabilities {
  ndis: boolean;
  agedCare: boolean;
  /**
   * RESIDENTIAL aged care. A sub-capability of `agedCare`, never a segment of its own:
   * a residential provider is still an aged-care provider, but only a residential one
   * carries 24/7 on-site RN coverage, AN-ACC funding, care minutes and the Quality
   * Indicators (Star Ratings). A Support at Home (in-home) provider carries none of them.
   * Always false unless care.aged_care is also on.
   */
  residentialAgedCare: boolean;
  /** Ordered: ndis, aged_care */
  availableSegments: CareSegment[];
  hasMultiple: boolean;
  isLoading: boolean;
}

const CAPABILITY_TO_SEGMENT: Record<CareCapability, CareSegment> = {
  "care.ndis": "ndis",
  "care.aged_care": "aged_care",
  // Residential is a MODE of aged care, not a separate segment.
  "care.aged_care_residential": "aged_care",
};

export const SEGMENT_TO_CAPABILITY: Record<CareSegment, CareCapability> = {
  ndis: "care.ndis",
  aged_care: "care.aged_care",
};

export const SEGMENT_LABELS: Record<CareSegment, string> = {
  ndis: "NDIS",
  aged_care: "Aged Care",
};

export function useTenantCapabilities(): TenantCapabilities {
  const { tenant } = useAuth();
  const { data, isLoading } = useQuery({
    queryKey: ["tenant_capabilities", tenant?.id],
    queryFn: async () => {
      if (!tenant?.id) return [];
      const { data, error } = await supabase
        .from("tenant_capabilities")
        .select("capability, enabled")
        .eq("tenant_id", tenant.id);
      // A failed read is not "no care segments": throw so it is reported, never shown as empty.
      if (error) throw error;
      return (data ?? []) as unknown as { capability: string; enabled: boolean }[];
    },
    enabled: !!tenant?.id,
    staleTime: 60_000,
  });

  const map = new Map((data ?? []).map((r) => [r.capability, r.enabled]));
  const ndis = map.get("care.ndis") ?? false;
  const agedCare = map.get("care.aged_care") ?? false;
  // Fails CLOSED and is subordinate to aged care: a tenant that somehow holds the
  // residential row without care.aged_care does not get the residential surfaces.
  const residentialAgedCare = agedCare && (map.get("care.aged_care_residential") ?? false);

  const availableSegments: CareSegment[] = [];
  if (ndis) availableSegments.push("ndis");
  if (agedCare) availableSegments.push("aged_care");

  return {
    ndis,
    agedCare,
    residentialAgedCare,
    availableSegments,
    hasMultiple: availableSegments.length >= 2,
    isLoading,
  };
}

export { CAPABILITY_TO_SEGMENT };

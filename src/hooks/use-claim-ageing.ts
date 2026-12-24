// NDIS supports delivered but not yet claimed (public.ndis_claim_ageing), and the organisation's own claim
// window setting. Shared by Billing Ops, the dashboard card and NDIS Claims.
import { useQuery } from "@tanstack/react-query";
import { dbUntyped } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { sortByUrgency, type AgeingRow } from "@/lib/claim-deadline";

/** Enough for any one organisation's backlog; the panel says so when it is reached. */
export const AGEING_ROW_LIMIT = 2000;

export function useClaimAgeing() {
  const { tenant } = useAuth();
  return useQuery({
    queryKey: ["ndis-claim-ageing", tenant?.id],
    meta: { errorInline: true },
    queryFn: async (): Promise<AgeingRow[]> => {
      const { data, error } = await dbUntyped
        .from("ndis_claim_ageing")
        .select("*")
        .eq("tenant_id", tenant!.id)
        // The work order, so a cut-off at the limit drops the rows with the most time left, never the last days.
        .order("work_order", { ascending: true })
        .order("days_left", { ascending: true })
        .order("delivered_on", { ascending: true })
        .limit(AGEING_ROW_LIMIT);
      if (error) throw error;
      return sortByUrgency((data ?? []) as AgeingRow[]);
    },
    enabled: !!tenant?.id,
    staleTime: 60_000,
  });
}

/** claim_gate_config.claim_window_days: 0 = the statutory window only. Same key and columns as
 *  ClaimGateSettings, so the two share one cache entry and a saved change shows everywhere. */
export function useOrgClaimWindowDays(): number {
  const { tenant } = useAuth();
  const { data } = useQuery({
    queryKey: ["claim-gate-config", tenant?.id],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("claim_gate_config")
        .select("price_cap_mode, claim_window_days, require_attendance")
        .eq("tenant_id", tenant!.id).maybeSingle();
      if (error) throw error;
      return data ?? null;
    },
    enabled: !!tenant,
  });
  const days = Number((data as { claim_window_days?: number } | null)?.claim_window_days ?? 0);
  return Number.isFinite(days) && days > 0 ? days : 0;
}

import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import type { SubscriptionPlanRow } from "@/lib/plan-schemas";
import { dbUntyped } from "@/integrations/supabase/db";

/**
 * Public read of subscription_plans. RLS allows anon, so this works for
 * unauthenticated visitors on the /pricing page.
 */
export function useSubscriptionPlans() {
  return useQuery({
    queryKey: ["subscription_plans"],
    queryFn: async (): Promise<SubscriptionPlanRow[]> => {
      const { data, error } = await dbUntyped
        .from("subscription_plans")
        .select("*")
        .order("display_order", { ascending: true });
      if (error) throw error;
      return (data ?? []).map((r: any) => ({
        ...r,
        features: Array.isArray(r.features) ? r.features : [],
      })) as SubscriptionPlanRow[];
    },
    staleTime: 5 * 60_000,
  });
}

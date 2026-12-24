// The organisation's workers' register check findings, for the roster (Q22). Office staff and readers can read
// register_checks (row-level security); anyone else gets none, and the roster shows nothing extra.
import { useQuery } from "@tanstack/react-query";
import { dbUntyped } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { findingsByWorker, type RegisterFinding } from "@/lib/register-findings";

const PAGE = 1000;

export function useRegisterFindings(): Map<string, RegisterFinding[]> {
  const { tenantId } = useAuth();
  const q = useQuery({
    queryKey: ["register_checks", "findings", tenantId],
    enabled: !!tenantId,
    staleTime: 60_000,
    queryFn: async () => {
      const all: Parameters<typeof findingsByWorker>[0] = [];
      for (let from = 0; ; from += PAGE) {
        const { data, error } = await dbUntyped.from("register_checks")
          .select("id, employee_id, supersedes, checked_on, recorded_at, result, action_types, register, banning_order_in_force")
          .eq("subject_kind", "worker").order("checked_on", { ascending: false }).order("id").range(from, from + PAGE - 1);
        if (error) throw new Error(error.message);
        const rows = (data ?? []) as Parameters<typeof findingsByWorker>[0];
        all.push(...rows);
        if (rows.length < PAGE) break;
      }
      return findingsByWorker(all);
    },
  });
  return q.data ?? new Map();
}

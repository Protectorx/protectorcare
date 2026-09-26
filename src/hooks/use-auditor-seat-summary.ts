import { useQuery } from "@tanstack/react-query";
import { dbRpc } from "@/integrations/supabase/db";

export type AuditorSeatSummary = { active_seats: number; module_enabled: boolean };

export function useAuditorSeatSummary(enabled = true) {
  return useQuery({
    queryKey: ["auditor_seat_summary"],
    queryFn: async () => {
      const { data, error } = await dbRpc<AuditorSeatSummary[]>("auditor_seat_summary");
      if (error) throw new Error(error.message);
      return (Array.isArray(data) ? data[0] : null) ?? { active_seats: 0, module_enabled: false };
    },
    enabled,
  });
}

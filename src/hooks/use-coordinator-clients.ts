import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { dbUntyped } from "@/integrations/supabase/db";

/**
 * Returns filtered client IDs based on user role + selected program segment.
 * - Admin/manager: all clients for selected segment
 * - Coordinator: only clients from coordinator_assignments matching user + program
 * - Worker: only clients with assigned shifts
 */
export function useCoordinatorClients(segment: "ndis" | "aged_care") {
  const { tenantId, user, roles } = useAuth();

  const isAdmin = roles.includes("platform_admin") || roles.includes("company_admin") || roles.includes("manager");

  const { data: assignedClientIds, isLoading } = useQuery({
    queryKey: ["coordinator_assignments", user?.id, segment, tenantId],
    queryFn: async () => {
      if (isAdmin) return null; // null = no filter (show all)

      // Check coordinator assignments
      const { data: assignments, error } = await dbUntyped.from("coordinator_assignments")
        .select("client_id")
        .eq("user_id", user!.id)
        .eq("program_type", segment)
        .eq("is_active", true);
      if (error) throw error;

      if (assignments && assignments.length > 0) {
        return assignments.map((a: any) => a.client_id as string);
      }

      // Fallback for workers: only clients with assigned shifts
      const { data: workerShifts, error: error2 } = await supabase
        .from("client_shifts")
        .select("client_id")
        .eq("employee_id", user!.id);
      if (error2) throw error2;

      if (workerShifts && workerShifts.length > 0) {
        return [...new Set(workerShifts.map(s => s.client_id))];
      }

      return []; // No access
    },
    enabled: !!user?.id && !!tenantId,
  });

  return {
    /** null = show all (admin), [] = no access, string[] = filtered IDs */
    clientIds: isAdmin ? null : (assignedClientIds ?? []),
    isLoading,
    isAdmin,
  };
}

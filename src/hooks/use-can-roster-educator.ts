import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useTenantCapabilities } from "./use-tenant-capabilities";
import { dbUntyped } from "@/integrations/supabase/db";

export interface RosterCheckResult {
  ok: boolean;
  reasons: Array<{
    qualification_type: string;
    reason: "missing" | "expired";
    expiry_date?: string;
  }>;
}

/**
 * Calls the SQL helper `can_roster_educator(_employee_id, _shift_start)` to
 * decide whether an educator may be rostered for a given shift.
 *
 * IMPORTANT — fail-open behaviour:
 * If the RPC errors (network blip, role misconfig, transient DB issue), we
 * deliberately return `{ ok: true, reasons: [] }` and `console.warn` instead of
 * blocking the shift. Rationale: an outage in the compliance system grinding
 * all rostering to a halt is a worse operational outcome than the regulatory
 * risk of allowing a single shift through during a transient error. The override
 * audit trail and the daily compliance cron act as defence in depth.
 */
export function useCanRosterEducator(opts: {
  employeeId: string;
  shiftStart: string; // ISO datetime
  enabled?: boolean;
}) {
  const { childcare } = useTenantCapabilities();

  return useQuery({
    // Skip the check entirely when childcare capability is off — preserves
    // existing NDIS/aged-care behaviour for tenants that don't need it.
    queryKey: ["can-roster-educator", opts.employeeId, opts.shiftStart, childcare],
    queryFn: async (): Promise<RosterCheckResult> => {
      if (!childcare) return { ok: true, reasons: [] };
      if (!opts.employeeId || !opts.shiftStart) return { ok: true, reasons: [] };

      const { data, error } = await dbUntyped.rpc("can_roster_educator", {
        _employee_id: opts.employeeId,
        _shift_start: opts.shiftStart,
      });

      if (error) {
        // Fail open — see rationale in the file header.
        console.warn("can_roster_educator RPC failed:", error);
        return { ok: true, reasons: [] };
      }

      return (data as RosterCheckResult) ?? { ok: true, reasons: [] };
    },
    enabled: opts.enabled !== false && !!opts.employeeId && !!opts.shiftStart,
    staleTime: 30_000, // re-check every 30s while form is open
  });
}

// Sick calls waiting for cover (shift_sick_calls, work board P06). A worker who can't work a rostered shift reports
// it (worker app or portal) or the office records it; the shift is released and a manager approves who it is
// offered to. The dialogs are in components/schedule/SickCallDialogs.
import { useQuery } from "@tanstack/react-query";
import { dbUntyped } from "@/integrations/supabase/db";
import type { AbsenceKind } from "@/lib/worker-allocation-engine";

export interface OpenSickCall {
  id: string;
  shift_id: string;
  employee_id: string | null;
  kind: AbsenceKind;
  reason: string | null;
  status: "awaiting_approval" | "offered";
  reported_via: "worker_app" | "worker_portal" | "office";
  reported_at: string;
  offered_employee_ids: string[];
  employees?: { full_name: string | null } | null;
}

/** Query keys a sick call changes. */
export const SICK_CALL_QUERY_KEYS = ["shift_sick_calls", "shift_alerts", "client_shifts", "shift-offers-monitor", "open-shifts"] as const;

/** The organisation's sick calls still waiting for cover. Pass null to skip the read (for example, read-only viewers). */
export function useOpenSickCalls(tenantId: string | null | undefined) {
  return useQuery({
    queryKey: ["shift_sick_calls", tenantId, "open"],
    enabled: !!tenantId,
    queryFn: async (): Promise<OpenSickCall[]> => {
      const { data, error } = await dbUntyped.from("shift_sick_calls")
        .select("id, shift_id, employee_id, kind, reason, status, reported_via, reported_at, offered_employee_ids, employees:employee_id(full_name)")
        .eq("tenant_id", tenantId)
        .in("status", ["awaiting_approval", "offered"])
        .order("reported_at", { ascending: false })
        .limit(500);
      if (error) throw error;
      return (data ?? []) as OpenSickCall[];
    },
  });
}

/** One line on who called in and how. */
export function sickCallLine(c: Pick<OpenSickCall, "kind" | "reason" | "reported_via" | "employees">): string {
  const who = c.employees?.full_name ?? "The worker";
  const what = c.kind === "sick" ? "called in sick" : "can't work this shift";
  const via = c.reported_via === "office" ? "recorded by the office" : "from the worker app";
  return `${who} ${what} (${via})${c.reason ? `: ${c.reason}` : ""}.`;
}

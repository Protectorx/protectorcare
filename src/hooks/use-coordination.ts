import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/contexts/AuthContext";
import { dbRpc } from "@/integrations/supabase/db";
import type {
  AssignmentRow, CaseloadRow, ClientOverview, CoordinationAccess, CoordinatorCandidate, TimelineItem,
} from "@/lib/coordination";

async function rpc<T>(fn: string, args?: Record<string, unknown>): Promise<T> {
  const { data, error } = await dbRpc<T>(fn, args);
  if (error) throw error;
  return data as T;
}

/** Does the signed-in user coordinate anyone? Drives the sidebar entry and the landing route. */
export function useCoordinationAccess() {
  const { user, tenant } = useAuth();
  return useQuery({
    queryKey: ["coordination-access", user?.id, tenant?.id],
    enabled: !!user && !!tenant,
    staleTime: 60_000,
    meta: { errorInline: true },
    queryFn: () => rpc<CoordinationAccess>("my_coordination_access"),
  });
}

export function useCaseload() {
  const { user, tenant } = useAuth();
  return useQuery({
    queryKey: ["coordinator-caseload", user?.id, tenant?.id],
    enabled: !!user && !!tenant,
    meta: { errorInline: true },
    queryFn: async () => (await rpc<CaseloadRow[]>("coordinator_caseload")) ?? [],
  });
}

export function useClientOverview(clientId: string | null) {
  return useQuery({
    queryKey: ["coordinator-client-overview", clientId],
    enabled: !!clientId,
    meta: { errorInline: true },
    queryFn: () => rpc<ClientOverview>("coordinator_client_overview", { _client_id: clientId }),
  });
}

export function useClientTimeline(clientId: string | null, limit = 100) {
  return useQuery({
    queryKey: ["coordinator-client-timeline", clientId, limit],
    enabled: !!clientId,
    meta: { errorInline: true },
    queryFn: async () => (await rpc<TimelineItem[]>("coordinator_client_timeline", { _client_id: clientId, _limit: limit })) ?? [],
  });
}

// ── manager side ─────────────────────────────────────────────────────────────────────────────

export function useCoordinatorCandidates(enabled = true) {
  const { tenant } = useAuth();
  return useQuery({
    queryKey: ["coordinator-candidates", tenant?.id],
    enabled: enabled && !!tenant,
    meta: { errorInline: true },
    queryFn: async () => (await rpc<CoordinatorCandidate[]>("coordinator_candidates")) ?? [],
  });
}

export function useAssignmentList(clientId: string | null, includeEnded: boolean, enabled = true) {
  const { tenant } = useAuth();
  return useQuery({
    queryKey: ["coordinator-assignments", tenant?.id, clientId, includeEnded],
    enabled: enabled && !!tenant,
    meta: { errorInline: true },
    queryFn: async () =>
      (await rpc<AssignmentRow[]>("coordinator_assignment_list", { _client_id: clientId, _include_ended: includeEnded })) ?? [],
  });
}

function useInvalidateCoordination() {
  const qc = useQueryClient();
  return () => {
    for (const key of ["coordinator-assignments", "coordinator-candidates", "coordinator-caseload", "coordination-access", "coordinator_assignments"]) {
      void qc.invalidateQueries({ queryKey: [key] });
    }
  };
}

export interface AssignInput { clientId: string; userId: string; startDate: string; endDate: string | null; notes: string | null }

export function useAssignCoordinator() {
  const invalidate = useInvalidateCoordination();
  return useMutation({
    mutationFn: (v: AssignInput) => rpc<{ id: string; status: string }>("assign_coordinator", {
      _client_id: v.clientId, _user_id: v.userId, _start_date: v.startDate, _end_date: v.endDate, _notes: v.notes,
    }),
    onSuccess: invalidate,
  });
}

export function useAssignCoordinatorBulk() {
  const invalidate = useInvalidateCoordination();
  return useMutation({
    mutationFn: (v: Omit<AssignInput, "clientId"> & { clientIds: string[] }) =>
      rpc<{ assigned: Array<{ client_id: string; id: string }>; skipped: Array<{ client_id: string; reason: string }> }>(
        "assign_coordinator_bulk",
        { _client_ids: v.clientIds, _user_id: v.userId, _start_date: v.startDate, _end_date: v.endDate, _notes: v.notes },
      ),
    onSuccess: invalidate,
  });
}

export function useUpdateAssignment() {
  const invalidate = useInvalidateCoordination();
  return useMutation({
    mutationFn: (v: { id: string; startDate: string; endDate: string | null; notes: string | null }) =>
      rpc<{ id: string; status: string }>("update_coordinator_assignment", {
        _assignment_id: v.id, _start_date: v.startDate, _end_date: v.endDate, _notes: v.notes,
      }),
    onSuccess: invalidate,
  });
}

export function useEndAssignment() {
  const invalidate = useInvalidateCoordination();
  return useMutation({
    mutationFn: (v: { id: string; reason: string | null }) =>
      rpc<{ id: string; status: string }>("end_coordinator_assignment", { _assignment_id: v.id, _reason: v.reason }),
    onSuccess: invalidate,
  });
}

export function useSetDesignation() {
  const invalidate = useInvalidateCoordination();
  return useMutation({
    mutationFn: (v: { userId: string; designated: boolean }) =>
      rpc<{ user_id: string; designated: boolean }>("set_coordinator_designation", { _user_id: v.userId, _designated: v.designated }),
    onSuccess: invalidate,
  });
}

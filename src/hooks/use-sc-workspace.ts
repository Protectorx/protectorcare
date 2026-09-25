// Support Coordinator workspace data. Every call is a SECURITY DEFINER RPC gated on an active
// membership of the SC firm (and, for participant reads, an active 'sc' engagement).
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { dbRpc } from "@/integrations/supabase/db";
import { scError, type Delivery, type Instrument, type ScGoal, type ScRequest, type ScStage } from "@/lib/sc-workspace";

async function rpc<T>(fn: string, args?: Record<string, unknown>): Promise<T> {
  const { data, error } = await dbRpc<T>(fn, args);
  if (error) throw new Error(error.message);
  return data as T;
}

export function useScRequests(enabled = true) {
  return useQuery({ queryKey: ["sc_requests"], enabled, queryFn: async () => (await rpc<ScRequest[]>("get_sc_requests")) ?? [] });
}

function useInvalidate() {
  const qc = useQueryClient();
  return () => {
    for (const k of ["sc_requests", "entity_participants", "sc_instruments"]) qc.invalidateQueries({ queryKey: [k] });
  };
}

export function useDecideScRequest() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (v: { id: string; accept: boolean; notes?: string }) =>
      rpc<{ status: string; engaged?: boolean }>("decide_sc_request", { _request_id: v.id, _accept: v.accept, _notes: v.notes ?? null }),
    onSuccess: (r) => {
      invalidate();
      toast.success(r.status === "declined" ? "Declined — the reason is recorded with the request" : r.engaged ? "Accepted — the participant is now on your caseload and the onboarding board" : "Accepted — added to the onboarding board");
    },
    onError: (e) => toast.error(scError(e)),
  });
}

export function useMoveScOnboarding() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (v: { id: string; stage: ScStage }) => rpc<void>("move_sc_onboarding", { _request_id: v.id, _stage: v.stage }),
    onSuccess: invalidate,
    onError: (e) => toast.error(scError(e)),
  });
}

export type LogRequestInput = {
  entityId: string; source: "ndia_rfs" | "mac_referral" | "self_referral"; name: string; reference?: string;
  planStart?: string; planEnd?: string; region?: string; details?: string;
};

export function useLogScRequest() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (v: LogRequestInput) => rpc<string>("log_sc_request", {
      _entity_id: v.entityId, _source: v.source, _participant_name: v.name, _reference: v.reference || null,
      _plan_start: v.planStart || null, _plan_end: v.planEnd || null, _region: v.region || null, _details: v.details || null,
    }),
    onSuccess: () => { invalidate(); toast.success("Request logged in your inbox"); },
    onError: (e) => toast.error(scError(e)),
  });
}

export function useReferToSc() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { participantId: string; entityId: string; details?: string }) =>
      rpc<string>("refer_participant_to_sc", { _participant_id: v.participantId, _entity_id: v.entityId, _details: v.details || null }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["pe_engagements"] }); toast.success("Referral sent — the coordinator accepts or declines it"); },
    onError: (e) => toast.error(scError(e)),
  });
}

export function useParticipantGoals(participantId: string | null) {
  return useQuery({
    queryKey: ["sc_goals", participantId],
    enabled: !!participantId,
    queryFn: async () => (await rpc<ScGoal[]>("get_entity_participant_goals", { _participant_id: participantId })) ?? [],
  });
}

export function useLogGoalNote(participantId: string | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { goalId: string; content: string }) =>
      rpc<string>("log_sc_goal_note", { _participant_id: participantId, _goal_id: v.goalId, _content: v.content }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["sc_goals", participantId] });
      qc.invalidateQueries({ queryKey: ["participant_care_log", participantId] });
      toast.success("Progress note linked to the goal");
    },
    onError: (e) => toast.error(scError(e)),
  });
}

export function useParticipantDelivery(participantId: string | null, from: string, to: string) {
  return useQuery({
    queryKey: ["sc_delivery", participantId, from, to],
    enabled: !!participantId,
    queryFn: async () => (await rpc<Delivery[]>("get_entity_participant_delivery", { _participant_id: participantId, _from: from, _to: to }))?.[0] ?? null,
  });
}

export function useEntityInstruments(enabled = true) {
  return useQuery({ queryKey: ["sc_instruments"], enabled, queryFn: async () => (await rpc<Instrument[]>("get_entity_instruments")) ?? [] });
}

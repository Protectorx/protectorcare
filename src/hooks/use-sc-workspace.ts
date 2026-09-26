// Support Coordinator workspace data. Every call is a SECURITY DEFINER RPC gated on an active
// membership of the SC firm (and, for participant reads, an active 'sc' engagement).
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { dbRpc } from "@/integrations/supabase/db";
import { releaseToast, scError, type Delivery, type FundingRoute, type Instrument, type ScGoal, type ScRequest, type ScStage } from "@/lib/sc-workspace";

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
      rpc<{ status: string; engaged?: boolean; notified?: boolean }>("decide_sc_request", { _request_id: v.id, _accept: v.accept, _notes: v.notes ?? null }),
    onSuccess: (r) => {
      invalidate();
      toast.success(r.status === "declined"
        ? (r.notified ? "Declined — the referring provider is notified with your reason" : "Declined — the reason is recorded with the request")
        : "Accepted — added to the onboarding board");
    },
    onError: (e) => toast.error(scError(e)),
  });
}

export function useMoveScOnboarding() {
  const invalidate = useInvalidate();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { id: string; stage: ScStage }) => rpc<void>("move_sc_onboarding", { _request_id: v.id, _stage: v.stage }),
    onMutate: async (v) => {
      // The card lands in its new column straight away; the server confirms or the list refetches.
      await qc.cancelQueries({ queryKey: ["sc_requests"] });
      const prev = qc.getQueryData<ScRequest[]>(["sc_requests"]);
      qc.setQueryData<ScRequest[]>(["sc_requests"], (rows) => rows?.map((r) => (r.id === v.id ? { ...r, stage: v.stage } : r)));
      return { prev };
    },
    onSuccess: invalidate,
    onError: (e, _v, ctx) => { if (ctx?.prev) qc.setQueryData(["sc_requests"], ctx.prev); toast.error(scError(e)); },
  });
}

export type LogRequestInput = {
  entityId: string; source: "ndia_rfs" | "mac_referral" | "self_referral"; name: string; reference?: string;
  planStart?: string; planEnd?: string; region?: string; details?: string;
  number?: string; core?: string; cb?: string; funding?: string; consent?: "" | "yes" | "no";
};

const amount = (v?: string) => (v && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : null);

export function logRequestArgs(v: LogRequestInput) {
  return {
    _entity_id: v.entityId, _source: v.source, _participant_name: v.name, _reference: v.reference || null,
    _plan_start: v.planStart || null, _plan_end: v.planEnd || null, _region: v.region || null, _details: v.details || null,
    _participant_number: v.number || null, _core_budget: amount(v.core), _cb_budget: amount(v.cb), _funding_type: v.funding || null,
    _consent_to_share: v.consent === "yes" ? true : v.consent === "no" ? false : null,
  };
}

export function useLogScRequest() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (v: LogRequestInput) => rpc<string>("log_sc_request", logRequestArgs(v)),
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

// ── design pass 2: onboarding, profile, notes, directory, instruments, approvals ─────────────────
export type OnboardInput = { entityId: string; name: string; number?: string; funding?: string; planStart?: string; planEnd?: string; details?: string };

export function useOnboardClient() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (v: OnboardInput) => rpc<string>("sc_onboard_client", {
      _entity_id: v.entityId, _participant_name: v.name, _participant_number: v.number || null, _funding_type: v.funding || null,
      _plan_start: v.planStart || null, _plan_end: v.planEnd || null, _details: v.details || null,
    }),
    onSuccess: () => { invalidate(); toast.success("Onboarding started — the client is on your Onboarding board"); },
    onError: (e) => toast.error(scError(e)),
  });
}

export function useImportScRequests() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: async (rows: LogRequestInput[]) => {
      let done = 0;
      for (const r of rows) { await rpc<string>("log_sc_request", logRequestArgs(r)); done++; }
      return done;
    },
    onSuccess: (n) => { invalidate(); toast.success(`Import complete — ${n} request${n === 1 ? "" : "s"} added to your RFS inbox`); },
    onError: (e) => { invalidate(); toast.error(scError(e)); },
  });
}

export type ScProfile = {
  participant_id: string; name: string; segment: string | null; number_label: string; number: string | null;
  plan_start: string | null; plan_end: string | null; plan_status: string | null; hcp_level: number | null;
  management: FundingRoute | null; plan_manager: string | null;
  primary_contact: { name: string; relationship: string | null; nominee: string | null; consent_scope?: string[] | null } | null;
  supports: Array<{ label: string; hours: number | null }>; provider: string | null; regular_worker: string | null;
  consents: Array<{ label: string; active: boolean }>; language: string | null;
};

export function useScProfile(participantId: string | null) {
  return useQuery({
    queryKey: ["sc_profile", participantId],
    enabled: !!participantId,
    queryFn: async () => (await rpc<ScProfile | null>("get_sc_participant_profile", { _participant_id: participantId })) ?? null,
  });
}

export type ScDocument = { document_id: string; file_name: string | null; document_type: string | null; status: string | null; created_at: string };
export function useScDocuments(participantId: string | null) {
  return useQuery({
    queryKey: ["sc_documents", participantId],
    enabled: !!participantId,
    queryFn: async () => (await rpc<ScDocument[]>("get_sc_participant_documents", { _participant_id: participantId })) ?? [],
  });
}

export function useSetGoalProgress(participantId: string | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { goalId: string; status: string | null; pct: number | null }) =>
      rpc<void>("set_sc_goal_progress", { _participant_id: participantId, _goal_id: v.goalId, _status: v.status, _progress_pct: v.pct }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["sc_goals", participantId] }); toast.success("Goal progress saved"); },
    onError: (e) => toast.error(scError(e)),
  });
}

export type ScCaseNote = { note_id: string; content: string; created_at: string; author_name: string | null; goal_id: string | null; goal_text: string | null; billable: boolean; minutes: number | null };
export function useScCaseNotes(participantId: string | null) {
  return useQuery({
    queryKey: ["sc_case_notes", participantId],
    enabled: !!participantId,
    queryFn: async () => (await rpc<ScCaseNote[]>("get_sc_case_notes", { _participant_id: participantId })) ?? [],
  });
}

export function useScNoteMonth() {
  return useQuery({
    queryKey: ["sc_case_note_month"],
    queryFn: async () => (await rpc<Array<{ billable_minutes: number; non_billable_minutes: number }>>("get_sc_case_note_month"))?.[0] ?? { billable_minutes: 0, non_billable_minutes: 0 },
  });
}

export function useAddCaseNote(participantId: string | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { content: string; minutes: number; billable: boolean; goalId: string | null }) =>
      rpc<{ note_id: string; billing_entry_id: string | null; minutes: number }>("add_sc_case_note", {
        _participant_id: participantId, _content: v.content, _minutes: v.minutes, _billable: v.billable, _goal_id: v.goalId,
      }),
    onSuccess: (r, v) => {
      for (const k of ["sc_case_notes", "sc_goals"]) qc.invalidateQueries({ queryKey: [k, participantId] });
      qc.invalidateQueries({ queryKey: ["sc_case_note_month"] });
      qc.invalidateQueries({ queryKey: ["my_coordination_billing"] });
      toast.success(v.billable
        ? `Note saved — ${Math.round(r.minutes / 6) / 10} h billable to support coordination${r.billing_entry_id ? " (draft for the provider to approve)" : ""}`
        : "Note saved");
    },
    onError: (e) => toast.error(scError(e)),
  });
}

export type DirectoryProvider = {
  provider_id: string; entity_name: string; affiliated: boolean; registration_status: string | null; email: string | null;
  phone: string | null; address: string | null; on_platform: boolean; referred_participants: string[];
};
export function useProviderDirectory() {
  return useQuery({ queryKey: ["sc_provider_directory"], queryFn: async () => (await rpc<DirectoryProvider[]>("get_sc_provider_directory")) ?? [] });
}

export function useSendProviderReferral() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { participantId: string; providerId: string; summary: string }) =>
      rpc<{ notified: number }>("send_sc_provider_referral", { _participant_id: v.participantId, _provider_id: v.providerId, _summary: v.summary }),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ["sc_provider_directory"] });
      toast.success(r.notified > 0
        ? "Referral sent with consented participant summary"
        : "Referral recorded — this provider isn’t on the platform yet, so contact them directly with the details shown");
    },
    onError: (e) => toast.error(scError(e)),
  });
}

export function useRequestInstrument() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { participantId: string; kind: "agreement" | "consent" }) =>
      rpc<{ notified: number }>("sc_request_instrument", { _participant_id: v.participantId, _kind: v.kind }),
    onSuccess: (r, v) => {
      qc.invalidateQueries({ queryKey: ["sc_instruments"] });
      toast.success(r.notified > 0
        ? `${v.kind === "agreement" ? "Chase" : "Request"} sent — the participant’s provider is notified`
        : "Recorded — the participant’s provider has no manager on the platform to notify");
    },
    onError: (e) => toast.error(scError(e)),
  });
}

export type ShiftReview = {
  shift_id: string; participant_id: string; participant_name: string; shift_date: string; start_time: string; end_time: string;
  service: string; worker_name: string | null; route: FundingRoute; reviewed_at: string | null; reviewed_by_name: string | null;
};
export function useShiftReviews(enabled = true) {
  return useQuery({ queryKey: ["sc_shift_reviews"], enabled, queryFn: async () => (await rpc<ShiftReview[]>("get_sc_shift_reviews")) ?? [] });
}

export function useReleaseShift() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (shiftId: string) => rpc<{ route: FundingRoute; notified: number; plan_manager_notified?: number }>("sc_release_shift", { _shift_id: shiftId }),
    onSuccess: (r) => { qc.invalidateQueries({ queryKey: ["sc_shift_reviews"] }); toast.success(releaseToast(r)); },
    onError: (e) => toast.error(scError(e)),
  });
}

export type ScPortalRequest = {
  id: string; participant_id: string; participant_name: string; requester_role: "client" | "family"; request_type: string;
  message: string | null; payload: Record<string, unknown> | null; status: string; created_at: string; reviewed_at: string | null; review_notes: string | null;
};
export function useScPortalRequests(enabled = true) {
  return useQuery({ queryKey: ["sc_portal_requests"], enabled, queryFn: async () => (await rpc<ScPortalRequest[]>("get_sc_portal_requests")) ?? [] });
}

export function useDecidePortalRequest() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { id: string; approve: boolean; notes?: string }) =>
      rpc<{ status: string }>("sc_decide_portal_request", { _request_id: v.id, _approve: v.approve, _notes: v.notes ?? null }),
    onSuccess: (_r, v) => {
      qc.invalidateQueries({ queryKey: ["sc_portal_requests"] });
      toast.success(v.approve ? "Approved — the provider is notified to match a suitable worker" : "Declined — the requester sees your reason");
    },
    onError: (e) => toast.error(scError(e)),
  });
}

// Plan Manager workspace data — client side of supabase/migrations/20260926120000_pm_workspace.sql.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { dbRpc, dbUntyped } from "@/integrations/supabase/db";
import { pmWorkspaceError, safeFileName, type OnboardingDraft, type PmOnboardingRequest, type ValidationLine } from "@/lib/pm-workspace";

async function rpc<T>(name: string, args?: Record<string, unknown>): Promise<T> {
  const { data, error } = await dbRpc<T>(name, args);
  if (error) throw new Error(error.message);
  return data as T;
}

export function usePmValidation(entityId: string | null) {
  return useQuery({
    queryKey: ["pm_validation", entityId],
    enabled: !!entityId,
    queryFn: async () => (await rpc<ValidationLine[]>("get_pm_validation", { _entity_id: entityId })) ?? [],
  });
}

const COLS = "id, entity_id, tenant_id, participant_name, email, phone, date_of_birth, plan_start, plan_end, plan_file_path, notes, status, client_id, decision_notes, decided_at, created_at";

/** RLS scopes this: firm members see their firm's requests, provider managers see those sent to them. */
export function usePmOnboardingRequests(scope: { entityId?: string | null; tenantId?: string | null }) {
  const key = scope.entityId ?? scope.tenantId ?? null;
  return useQuery({
    queryKey: ["pm_onboarding", key],
    enabled: !!key,
    queryFn: async () => {
      let q = dbUntyped.from("pm_onboarding_requests").select(COLS).order("created_at", { ascending: false }).limit(200);
      q = scope.entityId ? q.eq("entity_id", scope.entityId) : q.eq("tenant_id", scope.tenantId);
      const { data, error } = await q;
      if (error) throw new Error(error.message);
      return (data ?? []) as PmOnboardingRequest[];
    },
  });
}

export function useSubmitPmOnboarding(entityId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ draft, file }: { draft: OnboardingDraft; file: File | null }) => {
      // The request id keys the storage folder ({entity}/{request}/file), so the file goes up first.
      const requestId = crypto.randomUUID();
      let path: string | null = null;
      if (file) {
        path = `${entityId}/${requestId}/${safeFileName(file.name)}`;
        const { error } = await supabase.storage.from("pm-onboarding").upload(path, file, { upsert: false, contentType: file.type || undefined });
        if (error) throw new Error(error.message);
      }
      return rpc<string>("submit_pm_onboarding", {
        _entity_id: entityId, _participant_name: draft.name.trim(), _email: draft.email || null, _phone: draft.phone || null,
        _date_of_birth: draft.dob || null, _plan_start: draft.planStart || null, _plan_end: draft.planEnd || null,
        _plan_file_path: path, _notes: draft.notes || null, _request_id: requestId,
      });
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["pm_onboarding"] }); toast.success("Sent to the provider — you’ll be notified when they confirm"); },
    onError: (e) => toast.error(pmWorkspaceError(e)),
  });
}

export function useWithdrawPmOnboarding() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => rpc<void>("withdraw_pm_onboarding", { _request_id: id }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["pm_onboarding"] }); toast.success("Request withdrawn"); },
    onError: (e) => toast.error(pmWorkspaceError(e)),
  });
}

export function useDecidePmOnboarding() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { id: string; confirm: boolean; clientId?: string | null; notes?: string }) =>
      rpc<string | null>("decide_pm_onboarding", { _request_id: v.id, _confirm: v.confirm, _client_id: v.clientId ?? null, _notes: v.notes ?? null }),
    onSuccess: (_d, v) => {
      qc.invalidateQueries({ queryKey: ["pm_onboarding"] });
      qc.invalidateQueries({ queryKey: ["portal-users"] });
      toast.success(v.confirm ? "Client onboarded and linked to the plan manager — load the plan budgets from the client record" : "Declined — the plan manager has been told why");
    },
    onError: (e) => toast.error(pmWorkspaceError(e)),
  });
}

/** Short-lived link to the attached plan document. */
export async function openPlanFile(path: string) {
  const { data, error } = await supabase.storage.from("pm-onboarding").createSignedUrl(path, 300);
  if (error || !data?.signedUrl) { toast.error("Couldn’t open the plan file"); return; }
  window.open(data.signedUrl, "_blank", "noopener");
}

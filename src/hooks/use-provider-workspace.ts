// Provider workspace data (Desktop design → Provider Operations). Every call is a tenant-scoped,
// staff-gated RPC from 20260928120000_provider_workspace.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { dbRpc } from "@/integrations/supabase/db";
import { issueReasonText } from "@/lib/billing-week";
import { useAuth } from "@/contexts/AuthContext";
import type { ComplianceRow, IntakeChain, IntakeStage, PipelineRow, ProviderBadgeKey } from "@/lib/provider-workspace";

const ERRORS: Record<string, string> = {
  not_authorised: "Only managers can do this.",
  read_only: "Your access is read-only.",
  not_found: "That record is no longer available.",
  invalid_stage: "Pick a pipeline column.",
  invalid_action: "Unknown action.",
};
export const providerError = (m?: string) => ERRORS[(m ?? "").trim()] ?? (m || "Something went wrong.");

async function rpc<T>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await dbRpc<T>(fn, args);
  if (error) throw new Error(providerError(error.message));
  return data as T;
}

export function useProviderNavCounts(enabled: boolean) {
  const { tenantId } = useAuth();
  return useQuery({
    queryKey: ["provider_nav_counts", tenantId],
    enabled: enabled && !!tenantId,
    staleTime: 60_000,
    queryFn: () => rpc<Partial<Record<ProviderBadgeKey, number>>>("provider_nav_counts"),
  });
}

export function useIntakePipeline() {
  const { tenantId } = useAuth();
  return useQuery({
    queryKey: ["provider_intake_pipeline", tenantId],
    enabled: !!tenantId,
    queryFn: async () => (await rpc<PipelineRow[]>("provider_intake_pipeline")) ?? [],
  });
}

export function useMoveIntakeStage() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ clientId, stage }: { clientId: string; stage: IntakeStage; label: string }) =>
      rpc("move_intake_stage", { _client_id: clientId, _stage: stage }),
    onSuccess: (_d, v) => { toast.success(`Moved to ${v.label}`); qc.invalidateQueries({ queryKey: ["provider_intake_pipeline"] }); },
    onError: (e: Error) => toast.error(e.message),
  });
}

export function useIntakeChain(carePlanId: string | null) {
  return useQuery({
    queryKey: ["care_plan_intake_chain", carePlanId],
    enabled: !!carePlanId,
    queryFn: () => rpc<IntakeChain | null>("care_plan_intake_chain", { _care_plan_id: carePlanId }),
  });
}

export function useComplianceRegister() {
  const { tenantId } = useAuth();
  return useQuery({
    queryKey: ["provider_compliance_register", tenantId],
    enabled: !!tenantId,
    queryFn: async () => (await rpc<ComplianceRow[]>("provider_compliance_register")) ?? [],
  });
}

export function useChaseCompliance() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (r: { source: ComplianceRow["source"]; itemId: string; action: "chase" | "escalate" }) =>
      rpc<{ worker: string | null; worker_notified: boolean; admins_notified: number }>("chase_compliance_item", { _source: r.source, _item_id: r.itemId, _action: r.action }),
    onSuccess: (d, v) => {
      if (v.action === "escalate") {
        toast.success(d.admins_notified ? `Escalated — ${d.admins_notified} admin${d.admins_notified === 1 ? "" : "s"} notified` : "Escalation recorded — no other admin to notify");
      } else if (d.worker_notified) {
        toast.success(`Reminder sent to ${d.worker ?? "the worker"} in the app`);
      } else {
        toast.warning(`${d.worker ?? "The worker"} has no app login yet — reminder recorded; contact them directly.`);
      }
      qc.invalidateQueries({ queryKey: ["provider_compliance_register"] });
      qc.invalidateQueries({ queryKey: ["provider_nav_counts"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });
}

export function useApproveShiftInvoices() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (ids: string[]) => rpc<{ approved: number; still_open?: number; not_issued?: number; problems?: { reason?: string; error?: string | null }[] }>("approve_shift_invoices", { _ids: ids }),
    onSuccess: (d) => {
      if (d.approved) toast.success(`${d.approved} invoice${d.approved === 1 ? "" : "s"} approved — ready for the next billing run`);
      if (d.still_open) toast.info(`${d.still_open} weekly invoice${d.still_open === 1 ? " is" : "s are"} still collecting shifts — issued after the week closes.`);
      if (d.not_issued) {
        toast.error(`${d.not_issued} weekly invoice${d.not_issued === 1 ? "" : "s"} could not be issued`, {
          description: (d.problems ?? []).map((p) => issueReasonText(p.reason, p.error)).join("; ") || undefined,
          duration: 12000,
        });
      }
      if (!d.approved && !d.still_open && !d.not_issued) toast.info("Nothing left to approve.");
      qc.invalidateQueries({ queryKey: ["provider_shift_invoices"] });
      qc.invalidateQueries({ queryKey: ["weekly_invoice_drafts"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });
}

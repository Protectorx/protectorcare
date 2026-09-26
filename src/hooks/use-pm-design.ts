// Plan Manager — client side of supabase/migrations/20260928110000_pm_design.sql (claims board,
// risk review, batch re-export, remittance exceptions, coordinator alert, sidebar badges).
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { dbRpc } from "@/integrations/supabase/db";
import { downloadCsv } from "@/lib/csv";
import { generateBulkCsv } from "@/lib/ndis-bulk-claim";
import { toBulkRows, type PmExportRow } from "@/lib/pm-ndia";
import type { BoardInvoice } from "@/lib/pm-claims-board";
import type { RiskFlag } from "@/lib/pm-risk";
import type { EntitySectionId } from "@/lib/entity-sections";
import { pmClaimError } from "@/hooks/use-pm-ndia";

async function rpc<T>(name: string, args?: Record<string, unknown>): Promise<T> {
  const { data, error } = await dbRpc<T>(name, args);
  if (error) throw new Error(error.message);
  return data as T;
}

const ERRORS: Array<[RegExp, string]> = [
  [/not_flagged/, "This invoice is no longer flagged — refresh the list."],
  [/nothing_awaiting/, "Every line in this batch already has an NDIA result — there is nothing to re-send."],
  [/batch_not_found/, "That batch isn’t in your firm’s records."],
  [/no_coordinator/, "This participant has no support coordinator on the platform to alert."],
  [/not_rejected/, "Only rejected lines can be raised with the coordinator."],
  [/reason_required/, "Say what you found — it is kept on the record."],
];
export const pmDesignError = (e: unknown) => {
  const msg = e instanceof Error ? e.message : String(e);
  for (const [re, text] of ERRORS) if (re.test(msg)) return text;
  return pmClaimError(e);
};

/** Sidebar counts: invoices to process, invoices failing validation, open risk flags (score ≥ 50). */
export function usePmBadges(entityId: string | null) {
  return useQuery({
    queryKey: ["pm_badges", entityId],
    enabled: !!entityId,
    refetchInterval: 60_000,
    queryFn: async () => {
      const b = (await rpc<{ invoices?: number; validation?: number; risk?: number }>("get_pm_workspace_badges", { _entity_id: entityId })) ?? {};
      const out: Partial<Record<EntitySectionId, string>> = {};
      if (b.invoices) out.invoices = String(b.invoices);
      if (b.validation) out.validation = String(b.validation);
      if (b.risk) out.risk = String(b.risk);
      return out;
    },
  });
}

export function usePmClaimsBoard(entityId: string | null) {
  return useQuery({
    queryKey: ["pm_claims_board", entityId],
    enabled: !!entityId,
    queryFn: async () => (await rpc<BoardInvoice[]>("get_pm_claims_board", { _entity_id: entityId })) ?? [],
  });
}

export function usePmRiskFlags(entityId: string | null) {
  return useQuery({
    queryKey: ["pm_risk_flags", entityId],
    enabled: !!entityId,
    queryFn: async () => (await rpc<RiskFlag[]>("get_pm_risk_flags", { _entity_id: entityId })) ?? [],
  });
}

export function useDecideRiskFlag(entityId: string | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { invoiceId: string; outcome: "held" | "cleared"; note?: string }) =>
      rpc<string>("pm_decide_risk_flag", { _entity_id: entityId, _invoice_id: v.invoiceId, _outcome: v.outcome, _note: v.note ?? null }),
    onSuccess: (res, v) => {
      for (const k of ["pm_risk_flags", "pm_badges", "pm_claims_board", "pm_invoice_queue"]) qc.invalidateQueries({ queryKey: [k] });
      toast.success(
        v.outcome === "cleared" ? "Flag cleared — noted in the audit log"
          : res === "held_notified" ? "Held — the invoice is queried with the manifest and the provider has been notified"
          : "Held — the invoice is queried with the manifest. This provider isn’t on the platform: send them the query yourself.",
      );
    },
    onError: (e) => toast.error(pmDesignError(e)),
  });
}

/** Re-download an exported batch's file (lines still awaiting the NDIA) to upload again in myplace. */
export function useReexportBatch(entityId: string | null) {
  return useMutation({
    mutationFn: async (batchNumber: string) => {
      const rows = await rpc<PmExportRow[]>("pm_reexport_ndia_batch", { _entity_id: entityId, _batch_number: batchNumber });
      if (!rows?.length) throw new Error("nothing_awaiting");
      downloadCsv(`${batchNumber}-retry.csv`, generateBulkCsv(toBulkRows(rows)));
      return rows.length;
    },
    onSuccess: (n, batch) => toast.success(`${batch}: ${n} line${n === 1 ? "" : "s"} downloaded again — upload the file in the myplace provider portal`),
    onError: (e) => toast.error(pmDesignError(e)),
  });
}

export interface RemittanceException {
  id: string; claim_reference: string | null; status: string | null; amount: number | null; reject_code: string | null;
  reject_reason: string | null; imported_at: string; resolved_at: string | null; resolution: string | null;
}

export function useRemittanceExceptions(entityId: string | null) {
  return useQuery({
    queryKey: ["pm_remit_exceptions", entityId],
    enabled: !!entityId,
    queryFn: async () => (await rpc<RemittanceException[]>("get_pm_remittance_exceptions", { _entity_id: entityId })) ?? [],
  });
}

export function useResolveRemittanceException() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { id: string; resolution: string }) => rpc<void>("pm_resolve_remittance_exception", { _id: v.id, _resolution: v.resolution }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["pm_remit_exceptions"] }); toast.success("Resolved — your note is kept with the remittance line"); },
    onError: (e) => toast.error(pmDesignError(e)),
  });
}

export function useAlertCoordinator() {
  return useMutation({
    mutationFn: (claimId: string) => rpc<number>("pm_alert_coordinator", { _claim_id: claimId }),
    onSuccess: () => toast.success("Coordinator alerted — they can raise a budget reallocation or plan review"),
    onError: (e) => toast.error(pmDesignError(e)),
  });
}

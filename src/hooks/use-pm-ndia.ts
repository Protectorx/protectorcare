// Plan-manager NDIA claiming — client side of supabase/migrations/20260925110000_pm_ndia_claiming.sql.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { dbRpc } from "@/integrations/supabase/db";
import { downloadCsv } from "@/lib/csv";
import { generateBulkCsv, parsePaymentOutcomes } from "@/lib/ndis-bulk-claim";
import { outcomesPayload, parseCsv, toBulkRows, type PmExportRow, type PmNdiaClaim } from "@/lib/pm-ndia";
import { SUPPORT_ITEM_RE, firstLimit, type PriceLimit } from "@/lib/ndis-price-limit";

export type { PriceLimit };

export interface PmPayee { invoice_id: string; via_prtcas_subcontractor: boolean; payee_name: string | null; must_bill_via_prtcas: boolean }
export interface PmReview {
  review_id: string; invoice_id: string; invoice_number: string | null; invoice_total: number | null;
  participant_name: string | null; provider_name: string | null; provider_affiliated: boolean; decision: string; created_at: string;
}
export interface ClaimLineInput {
  support_item_number: string;
  delivered_from: string;
  delivered_to: string;
  hours: number | null;
  quantity: number | null;
  unit_price: number;
  geography: "national" | "remote" | "very_remote";
  gst_code: "P1" | "P2" | "P5";
  /** The invoicing provider is registered with the NDIS Commission for this support's registration
   *  group. From 1 Jan 2027 a provider that is not is capped at lower amounts for some supports; the
   *  server treats a line that does not say as not registered. */
  provider_registered: boolean;
}

async function rpc<T>(name: string, args?: Record<string, unknown>): Promise<T> {
  const { data, error } = await dbRpc<T>(name, args);
  if (error) throw new Error(error.message);
  return data as T;
}

const ERRORS: Array<[RegExp, string]> = [
  [/^not_authorised$/, "Only your firm’s owners and admins can claim."],
  [/^invoice_not_approved$/, "Approve the invoice before claiming it."],
  [/^participant_not_engaged$/, "This participant isn’t currently engaged with your firm for plan management."],
  [/^already_claimed$/, "This invoice already has a live claim."],
  [/^over_price_cap:([^:]+):(.+)$/, "Line for $1 is over the NDIS price limit ($$$2)."],
  [/^over_unregistered_price_cap:([^:]+):(.+)$/, "Line for $1 is over the price limit for a provider not registered for this support ($$$2). If the provider is registered with the NDIS Commission for it, mark the line as registered."],
  [/^registered_provider_only:(.+)$/, "Only a provider registered with the NDIS Commission for this support can claim $1."],
  [/^provider_recorded_unregistered:(.+)$/, "This provider is recorded as not registered with the NDIS Commission, so $1 can’t be claimed at the registered price. Update the provider’s record first if that has changed."],
  [/^claims_exceed_invoice:([^:]+):(.+)$/, "Lines total $$$1, more than the invoice ($$$2)."],
  [/^unknown_support_item:(.+)$/, "$1 isn’t in the NDIS support catalogue for that date."],
  [/^quantity_or_hours$/, "Each line needs either hours or a quantity, not both."],
  [/^registration_number_missing$/, "Add your firm’s NDIS registration number under Organisation before exporting."],
  [/^participant_ndis_number_missing$/, "A participant on these lines has no NDIS number on record."],
  [/^claims_not_exportable$/, "Some lines are no longer drafts — refresh and try again."],
  [/^not_cancellable$/, "Only drafts and rejected lines can be closed."],
  [/^subcontractor_must_bill_via_prtcas$/, "This provider is a PRTCAS subcontractor — it must bill through PRTCAS, so this invoice can’t be approved, paid or claimed. Send it back."],
];
export const pmClaimError = (e: unknown) => {
  const msg = e instanceof Error ? e.message : String(e);
  for (const [re, text] of ERRORS) if (re.test(msg)) return msg.replace(re, text);
  return msg;
};

export function usePmNdiaClaims(entityId: string | null) {
  return useQuery({
    queryKey: ["pm_ndia_claims", entityId],
    enabled: !!entityId,
    queryFn: async () => (await rpc<PmNdiaClaim[]>("get_pm_ndia_claims", { _entity_id: entityId })) ?? [],
  });
}

export function usePmPayees(entityId: string | null) {
  return useQuery({
    queryKey: ["pm_payees", entityId],
    enabled: !!entityId,
    queryFn: async () => (await rpc<PmPayee[]>("get_pm_invoice_payees", { _entity_id: entityId })) ?? [],
  });
}

export function usePmReviews() {
  return useQuery({
    queryKey: ["pm_invoice_queue"],
    queryFn: async () => (await rpc<PmReview[]>("get_pm_invoice_queue")) ?? [],
  });
}

/** The cap in force for an item on a date and region, for a provider that is or is not registered for
 *  the item's registration group (ndis_price_limit) — advisory; the server enforces. */
export function usePriceCap(item: string, date: string, geography: string, providerRegistered: boolean) {
  const ok = SUPPORT_ITEM_RE.test(item.trim()) && /^\d{4}-\d{2}-\d{2}$/.test(date);
  return useQuery({
    queryKey: ["ndis_price_limit", item.trim(), date, geography, providerRegistered],
    enabled: ok,
    staleTime: 60 * 60 * 1000,
    queryFn: async () => {
      const rows = await rpc<PriceLimit[] | PriceLimit | null>("ndis_price_limit", {
        _item_number: item.trim(), _geography: geography, _service_date: date, _provider_registered: providerRegistered,
      });
      return firstLimit(rows);
    },
  });
}

function useInvalidateClaims() {
  const qc = useQueryClient();
  return () => { for (const k of ["pm_ndia_claims", "pm_claims_board", "pm_badges", "pm_remit_exceptions"]) qc.invalidateQueries({ queryKey: [k] }); };
}

export function useDraftClaims() {
  const done = useInvalidateClaims();
  return useMutation({
    mutationFn: ({ invoiceId, lines }: { invoiceId: string; lines: ClaimLineInput[] }) =>
      rpc<number>("pm_draft_ndia_claims", { _invoice_id: invoiceId, _lines: lines }),
    onSuccess: (n) => { done(); toast.success(`${n} claim line${n === 1 ? "" : "s"} drafted`); },
    onError: (e) => toast.error(pmClaimError(e)),
  });
}

/** Export drafts: the server batches them and returns the bulk-file rows; the CSV is built and
 *  downloaded here for upload in the myplace provider portal. */
export function useExportClaims(entityId: string | null) {
  const done = useInvalidateClaims();
  return useMutation({
    mutationFn: async (claimIds: string[]) => {
      const rows = await rpc<PmExportRow[]>("pm_export_ndia_claims", { _entity_id: entityId, _claim_ids: claimIds });
      if (!rows?.length) throw new Error("Nothing was exported");
      downloadCsv(`${rows[0].batch_number}.csv`, generateBulkCsv(toBulkRows(rows)));
      return rows[0].batch_number;
    },
    onSuccess: (batch) => { done(); toast.success(`${batch} exported — upload the file in the myplace provider portal, then import the results here`); },
    onError: (e) => toast.error(pmClaimError(e)),
  });
}

export function useImportOutcomes(entityId: string | null) {
  const done = useInvalidateClaims();
  return useMutation({
    mutationFn: async (file: File) => {
      const outcomes = parsePaymentOutcomes(parseCsv(await file.text()));
      if (outcomes.length === 0) throw new Error("No claim references found in that file");
      return rpc<{ matched: number; unmatched: string[]; already_recorded?: string[] }>("pm_record_ndia_outcomes", { _entity_id: entityId, _outcomes: outcomesPayload(outcomes) });
    },
    onSuccess: (r) => {
      done();
      const miss = r.unmatched?.length ?? 0;
      const seen = r.already_recorded?.length ?? 0;
      toast.success(`${r.matched} line${r.matched === 1 ? "" : "s"} updated`
        + (seen ? ` · ${seen} already recorded` : "")
        + (miss ? ` · ${miss} reference${miss === 1 ? "" : "s"} not matched (${r.unmatched.slice(0, 3).join(", ")}${miss > 3 ? "…" : ""}) — listed under Remittance to investigate` : ""));
    },
    onError: (e) => toast.error(pmClaimError(e)),
  });
}

export function useCancelClaim() {
  const done = useInvalidateClaims();
  return useMutation({
    mutationFn: ({ claimId, reason }: { claimId: string; reason: string }) => rpc<void>("pm_cancel_ndia_claim", { _claim_id: claimId, _reason: reason }),
    onSuccess: () => { done(); toast.success("Line closed"); },
    onError: (e) => toast.error(pmClaimError(e)),
  });
}

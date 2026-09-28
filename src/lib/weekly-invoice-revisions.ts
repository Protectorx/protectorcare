// Weekly invoice disputes (migration 20260929090100_weekly_invoice_dispute_reissue).
//
// Flow: an issued weekly invoice (status "approved") is DISPUTED -> "Revert to draft" puts it back in
// draft under its own number (it no longer collects new shifts) -> its lines are corrected -> it is
// RE-ISSUED as <original number>-01, -02, ... Every step is recorded in invoice_revisions.
// All writes go through SECURITY DEFINER RPCs; each throws the database error so the UI shows it.
import { dbRpc, dbUntyped } from "@/integrations/supabase/db";

export type ReopenResult = {
  reopened: boolean;
  invoice_id: string;
  invoice_number: string;
  next_number: string;
  locked_claims: number;
  message: string | null;
};

export type ClaimNotChanged = {
  claim_id: string;
  shift_id: string | null;
  status: string | null;
  claim_reference: string | null;
  claim_total: number | null;
  line_total: number | null;
};

export type ReissueResult = {
  reissued: boolean;
  invoice_id: string;
  invoice_number: string;
  number_before: string;
  revision: number;
  total_before: number;
  total: number;
  lines: number;
  claim_route: string | null;
  ndis_claims_updated: number;
  ndis_claims_created: number;
  ndis_claims_removed: number;
  ndis_claim_errors: number;
  claims_not_changed: ClaimNotChanged[];
  pm_review_id: string | null;
  pm_review_error: string | null;
  warnings: string[];
};

export type InvoiceRevision = {
  id: string;
  event: "disputed" | "reopened" | "line_corrected" | "line_removed" | "reissued";
  revision: number;
  number_before: string | null;
  number_after: string | null;
  total_before: number | null;
  total_after: number | null;
  reason: string | null;
  details: Record<string, unknown>;
  actor: string | null;
  created_at: string;
};

async function call<T>(fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await dbRpc<T>(fn, args);
  if (error) throw new Error(error.message);
  if (data == null) throw new Error(`${fn} returned no result`);
  return data;
}

export const disputeWeeklyInvoice = (invoiceId: string, reason: string) =>
  call<{ disputed: boolean; invoice_number: string }>("dispute_weekly_invoice", { _invoice_id: invoiceId, _reason: reason });

export const reopenWeeklyInvoice = (invoiceId: string, reason: string) =>
  call<ReopenResult>("reopen_weekly_invoice", { _invoice_id: invoiceId, _reason: reason });

export const correctWeeklyInvoiceLine = (lineId: string, quantity: number, unitPrice: number, reason: string) =>
  call<{ corrected: boolean; line_total_before: number; line_total_after: number; invoice_total: number }>(
    "correct_weekly_invoice_line", { _line_id: lineId, _quantity: quantity, _unit_price: unitPrice, _reason: reason });

export const removeWeeklyInvoiceLine = (lineId: string, reason: string) =>
  call<{ removed: boolean; invoice_total: number }>("remove_weekly_invoice_line", { _line_id: lineId, _reason: reason });

export const reissueWeeklyInvoice = (invoiceId: string, reason: string) =>
  call<ReissueResult>("reissue_weekly_invoice", { _invoice_id: invoiceId, _reason: reason });

/** The invoice's revision history, oldest first. Throws on error (never an empty list on failure). */
export async function fetchInvoiceRevisions(invoiceId: string): Promise<InvoiceRevision[]> {
  const { data, error } = await dbUntyped
    .from("invoice_revisions")
    .select("id, event, revision, number_before, number_after, total_before, total_after, reason, details, actor, created_at")
    .eq("invoice_id", invoiceId)
    .order("created_at", { ascending: true });
  if (error) throw new Error(error.message);
  return (data ?? []) as InvoiceRevision[];
}

export const REVISION_EVENT_LABEL: Record<InvoiceRevision["event"], string> = {
  disputed: "Disputed",
  reopened: "Reverted to draft",
  line_corrected: "Line corrected",
  line_removed: "Line removed",
  reissued: "Re-issued",
};

/**
 * One-line outcome of a re-issue for a toast, plus the things that need a person's attention
 * (submitted claims left unchanged, PM queue failure, accounting system copy). Nothing is hidden.
 */
export function summariseReissue(r: ReissueResult, fmt: (n: number) => string): { title: string; attention: string[] } {
  const parts: string[] = [];
  if (r.ndis_claims_updated) parts.push(`${r.ndis_claims_updated} draft claim(s) updated`);
  if (r.ndis_claims_created) parts.push(`${r.ndis_claims_created} drafted`);
  if (r.ndis_claims_removed) parts.push(`${r.ndis_claims_removed} removed`);
  const title = `Re-issued as ${r.invoice_number} (was ${r.number_before}): ${fmt(r.total_before)} → ${fmt(r.total)}`
    + (parts.length ? `. NDIS: ${parts.join(", ")}.` : ".");
  const attention = [...(r.warnings ?? [])];
  if (r.ndis_claim_errors > 0) attention.push(`${r.ndis_claim_errors} NDIS claim(s) could not be updated — see the shift alerts.`);
  return { title, attention };
}

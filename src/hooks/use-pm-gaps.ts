// Plan manager — client side of supabase/migrations/20260930010000_pm_gaps.sql: line-item intake entry,
// invoice lines for claim drafting, plan funds, coordinator alerts already sent, the email intake address,
// statement sends and remittance advice.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { dbRpc } from "@/integrations/supabase/db";
import { describeSaveError } from "@/lib/form-feedback";
import type { CoordinatorRelease, InvoiceFunds, InvoiceLine } from "@/lib/pm-intake-lines";

async function rpc<T>(name: string, args?: Record<string, unknown>): Promise<T> {
  const { data, error } = await dbRpc<T>(name, args);
  if (error) throw new Error(error.message);
  return data as T;
}

/**
 * E2E #22 + owner decision 2026-10-21: a provider's invoice numbers are its own, so they are checked PER
 * PROVIDER within the firm (same ABN — or, with no ABN, the same provider name — plus the same number).
 * Another provider using the same number is not a duplicate.
 */
export const DUPLICATE_INVOICE =
  "This provider has already sent an invoice with this number (same ABN, or the same provider name when there’s no ABN), and it has already been received or entered. A re-sent invoice can’t be paid twice, so nothing was entered.";

/**
 * Only a database still without 20261019110200_pm_invoice_numbers_per_provider.sql answers this way: it
 * keeps every invoice number unique across the whole workspace. Said as it is, never as raw constraint text.
 */
export const WORKSPACE_NUMBER_IN_USE =
  "Another invoice in this workspace already uses this invoice number, so nothing was entered. If it’s a copy of an invoice you already have, reject it.";

const ERRORS: Array<[RegExp, string]> = [
  [/^not_authorised$/, "Only your firm’s owners and admins can do this."],
  [/^already_entered$/, "This invoice has already been entered."],
  [/^intake_rejected$/, "This invoice was rejected at intake."],
  [/^not_engaged$/, "This participant hasn’t engaged your firm for plan management."],
  [/^provider_required$/, "Enter who is being paid."],
  [/^invoice_number_required$/, "Enter the provider’s invoice number — the duplicate check needs it."],
  [/^invoice_date_required$/, "Enter the invoice date."],
  [/^due_before_invoice$/, "The due date is before the invoice date."],
  [/^invalid_abn$/, "An ABN has 11 digits."],
  [/^invalid_amount$/, "Check the total and GST — the total must be more than zero and at least the GST."],
  [/^lines_required$/, "Enter at least one line."],
  [/^too_many_lines$/, "An invoice can have at most 100 lines here."],
  [/^invalid_line$/, "Every line needs a quantity above zero and a unit price."],
  [/^line_date_required$/, "Every line needs its service date."],
  [/^line_in_future$/, "A line’s service date is in the future."],
  [/^lines_do_not_match_total$/, "The lines don’t add up to the invoice before GST."],
  [/^duplicate_invoice$|invoices_pm_intake_provider_number_uq/, DUPLICATE_INVOICE],
  [/pm_invoice_intake_dedupe_idx/, "This provider invoice (same ABN and invoice number) is already in your intake — a re-sent invoice can’t be entered or paid twice."],
  [/invoices_tenant_number_live_uq/, WORKSPACE_NUMBER_IN_USE],
  [/^no_email_on_file$/, "There’s no email address on file for this participant. Ask the provider to add it to their record."],
  [/^email_suppressed$/, "Email to this participant’s address has bounced or been unsubscribed, so nothing was sent."],
  [/^period_in_future$/, "The statement period can’t end in the future."],
  [/^recently_sent$/, "This statement was emailed to the participant in the last 10 minutes — check “Sent to” before sending it again."],
  [/^invalid_period$/, "The statement period isn’t valid."],
  [/^not_paid$/, "This invoice hasn’t been paid in a payment run yet."],
  [/^read_only$/, "Your access is read-only."],
];
export const pmGapError = (e: unknown) => {
  const msg = e instanceof Error ? e.message : String(e);
  for (const [re, t] of ERRORS) if (re.test(msg)) return t;
  // Sentences written for people pass through; raw database text (constraint names, RLS) never does (E2E #22).
  return describeSaveError(e, { fallback: "Something went wrong — please try again." });
};

export interface EnterInvoiceInput {
  intakeId: string; participantId: string; providerName: string; providerAbn: string; invoiceNumber: string;
  invoiceDate: string; dueDate: string; total: number; tax: number;
  lines: Array<{ description: string | null; support_item_number: string | null; service_date: string; quantity: number; unit_price: number }>;
}

export function useEnterIntakeInvoice(entityId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: EnterInvoiceInput) => rpc<{ queued_for_review: boolean; lines: number; problem_lines: number }>("pm_enter_intake_invoice", {
      _intake_id: v.intakeId, _participant_id: v.participantId, _provider_name: v.providerName, _provider_abn: v.providerAbn || null,
      _invoice_number: v.invoiceNumber, _invoice_date: v.invoiceDate, _due_date: v.dueDate || null, _total: v.total, _tax_amount: v.tax, _lines: v.lines,
    }),
    onSuccess: (res) => {
      for (const k of ["pm_intake_queue", "pm_invoice_queue", "pm_claims_board", "pm_board_intake", "pm_badges", "pm_validation", "pm_invoice_funds"]) qc.invalidateQueries({ queryKey: [k] });
      void entityId;
      // Never imply it reached the board when it didn't.
      if (!res?.queued_for_review) toast.warning("Invoice entered, but it is not on the claims board — the participant has no active plan-management engagement.");
      else if (res.problem_lines > 0) toast.warning(`Added to the claims board — ${res.problem_lines} line${res.problem_lines === 1 ? "" : "s"} failed validation (see Validation).`);
      else toast.success(`Added to the claims board — ${res.lines} line${res.lines === 1 ? "" : "s"}, all within the price limits`);
    },
    onError: (e) => toast.error(pmGapError(e)),
  });
}

export function useInvoiceLines(invoiceId: string | null) {
  return useQuery({
    queryKey: ["pm_invoice_lines", invoiceId],
    enabled: !!invoiceId,
    queryFn: async () => (await rpc<InvoiceLine[]>("get_pm_invoice_lines", { _invoice_id: invoiceId })) ?? [],
  });
}

export function useInvoiceFunds(entityId: string | null) {
  return useQuery({
    queryKey: ["pm_invoice_funds", entityId],
    enabled: !!entityId,
    queryFn: async () => (await rpc<InvoiceFunds[]>("get_pm_invoice_funds", { _entity_id: entityId })) ?? [],
  });
}

export function useAlertedClaims(entityId: string | null) {
  return useQuery({
    queryKey: ["pm_alerted_claims", entityId],
    enabled: !!entityId,
    queryFn: async () => (await rpc<Array<{ claim_id: string; alerted_at: string; coordinators: number }>>("get_pm_alerted_claims", { _entity_id: entityId })) ?? [],
  });
}

export interface IntakeMailbox { local_part: string | null; enabled: boolean; address: string | null }
export function useIntakeMailbox(entityId: string | null) {
  return useQuery({
    queryKey: ["pm_intake_mailbox", entityId],
    enabled: !!entityId,
    staleTime: 5 * 60 * 1000,
    queryFn: () => rpc<IntakeMailbox>("pm_intake_mailbox", { _entity_id: entityId }),
  });
}

export interface StatementSend {
  id: string; period_from: string; period_to: string; sent_to_email: string; sent_at: string; sent_by_name: string | null;
  /** email_send_log status for the message (null = still queued / not yet processed). */
  delivery_status: string | null;
}
export function useStatementSends(entityId: string | null, participantId: string | null) {
  return useQuery({
    queryKey: ["pm_statement_sends", entityId, participantId],
    enabled: !!entityId && !!participantId,
    queryFn: async () => (await rpc<StatementSend[]>("get_pm_statement_sends", { _entity_id: entityId, _participant_id: participantId })) ?? [],
  });
}

export function useSendStatement(entityId: string | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { participantId: string; from: string; to: string }) =>
      rpc<{ queued_to: string }>("pm_send_participant_statement", { _entity_id: entityId, _participant_id: v.participantId, _from: v.from, _to: v.to }),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ["pm_statement_sends"] });
      toast.success(`Statement queued for email to ${r.queued_to}`);
    },
    onError: (e) => toast.error(pmGapError(e)),
  });
}

export interface RemittanceAdvice {
  firm_name: string | null; firm_abn: string | null; batch_number: string; payment_reference: string | null; paid_at: string;
  amount: number; invoice_number: string | null; invoice_date: string | null; invoice_total: number | null;
  provider_name: string | null; provider_abn: string | null; participant_name: string | null;
}
export function useRemittanceAdvice(invoiceId: string | null) {
  return useQuery({
    queryKey: ["pm_remittance_advice", invoiceId],
    enabled: !!invoiceId,
    retry: false,
    queryFn: () => rpc<RemittanceAdvice>("get_pm_invoice_remittance", { _invoice_id: invoiceId }),
  });
}

/** Status line for a sent statement, from the email pipeline's own log. */
export function deliveryLabel(status: string | null): string {
  switch (status) {
    case null: case undefined: case "pending": return "Queued";
    case "rate_limited": return "Queued — retrying";
    case "sent": case "duplicate": return "Sent";
    case "delivered": return "Delivered";
    case "bounced": return "Bounced";
    case "complained": return "Marked as spam";
    case "suppressed": return "Not sent — address suppressed";
    case "failed": case "dlq": return "Failed to send";
    default: return status.charAt(0).toUpperCase() + status.slice(1);
  }
}

export function useCoordinatorRelease(entityId: string | null) {
  return useQuery({
    queryKey: ["pm_coordinator_release", entityId],
    enabled: !!entityId,
    queryFn: async () => (await rpc<CoordinatorRelease[]>("get_pm_invoice_coordinator_release", { _entity_id: entityId })) ?? [],
  });
}

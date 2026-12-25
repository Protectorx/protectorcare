// Support coordination billing (SEC11). The server does it: coordinator_session_start / _ping / _end count the time
// from the server's clock and make a priced draft entry, and approve_coordination_billing bills a draft in one
// transaction (hours from the recorded activity, the price limit on the day, invoice, line, Coordination budget
// debit, NDIS claim draft, audit), refusing a total other than the one the approver was shown. The browser only
// shows the drafts and asks.
import { dbUntyped } from "@/integrations/supabase/db";

export interface CoordinationBillResult {
  invoice_id: string;
  invoice_number: string;
  claim_id: string | null;
  /** ndia_claim: an NDIS claim draft was made; not_ndia_managed: the participant is plan- or self-managed, so the
   *  invoice is the bill; umbrella_provider: the organisation does not lodge its own NDIS claims. */
  claim_route: "ndia_claim" | "not_ndia_managed" | "umbrella_provider";
  hours: number;
  unit_price: number;
  total: number;
  budget_debited: boolean;
  service_date: string;
}

/** A draft as coordination_billing_drafts lists it: the server's quote, or why it cannot be billed. */
export interface CoordinationDraft {
  id: string;
  client_id: string;
  client_name: string | null;
  recorded_by: string;
  recorded_by_name: string | null;
  description: string | null;
  created_at: string;
  billable: boolean;
  reason: string | null;
  duration_minutes: number | null;
  hours: number | null;
  unit_price: number | null;
  total: number | null;
  service_date: string | null;
}

/** The organisation's drafts with the server's quote (what Approve bills). */
export async function listCoordinationDrafts(): Promise<CoordinationDraft[]> {
  const { data, error } = await dbUntyped.rpc("coordination_billing_drafts", {});
  if (error) throw new Error(coordinationBillingError(error.message));
  return (data ?? []) as CoordinationDraft[];
}

/** Set a draft aside with a reason (audited). */
export async function voidCoordinationDraft(entryId: string, reason: string): Promise<{ ok: boolean; error: string }> {
  const { error } = await dbUntyped.rpc("void_coordination_draft", { _entry_id: entryId, _reason: reason });
  return error ? { ok: false, error: coordinationBillingError(error.message) } : { ok: true, error: "" };
}

/** The server's refusals, in words. */
export function coordinationBillingError(message: string | undefined, details?: string | null): string {
  switch (message) {
    case "not_found": return "This coordination entry was not found in your organisation.";
    case "not_draft": return "This coordination time has already been billed.";
    case "unpriced": return "There is no NDIS price limit for this support on that day.";
    case "too_short_to_claim": return "This time is too short to claim (under 0.01 hours).";
    case "activity_not_recorded": return "This entry is not tied to recorded coordination time, so it cannot be billed.";
    case "recorded_before_server_timing": return "This time was counted by the browser before coordination time moved to the server, so it cannot be billed as it stands.";
    case "total_changed": return details || "The amount changed since this list loaded. Reload and check it before billing.";
    case "already_invoiced": return "This time already has a coordination invoice (made before billing moved to the server). Check that invoice, then void this draft.";
    case "reason_required": return "Give a reason (at least 5 characters).";
    case "unsupported_item": return "Only Support Coordination (07_002_0106_8_3) time is billed here.";
    case "not_ndis": return "This client was not an NDIS participant on that day (aged care, with no active NDIS plan covering it), so the time is not billed as NDIS Support Coordination. If their programme is wrong, correct it; otherwise void this draft.";
    case "not_authorised": return "Only a manager or admin can bill coordination time.";
    case "read_only": return "An auditor login cannot bill.";
    case "unauthenticated": return "Sign in again to bill.";
    default: return message || "Billing failed";
  }
}

/** ok (with the server's result) only when the server confirms the bill; error says why not. */
export interface CoordinationBillOutcome { ok: boolean; result: CoordinationBillResult | null; error: string }

/** Bill a draft; expectedTotal is the amount the approver was shown, and the server refuses any other. */
export async function approveCoordinationBilling(entryId: string, expectedTotal: number | null): Promise<CoordinationBillOutcome> {
  const { data, error } = await dbUntyped.rpc("approve_coordination_billing", { _entry_id: entryId, _expected_total: expectedTotal });
  if (error) return { ok: false, result: null, error: coordinationBillingError(error.message, (error as { details?: string | null }).details) };
  const result = data as CoordinationBillResult | null;
  if (!result?.invoice_id) return { ok: false, result: null, error: "The bill was not confirmed. Reload and check." };
  return { ok: true, result, error: "" };
}

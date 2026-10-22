// Plan manager → Invoice intake: what to tell the person after the document reader ran, and how a
// re-sent copy (status 'duplicate') is described on its card (E2E #22).
//
// The duplicate wording comes from supabase/functions/_shared/pm-intake-duplicate.ts, which the
// extract-provider-invoice function uses for its reply too, so the toast and the card can't disagree.
import {
  duplicateHeadline, duplicateWhere, parseSavedRead, SAVE_FAILED_DETAIL, type IntakeDuplicate,
} from "../../supabase/functions/_shared/pm-intake-duplicate";
import { edgeFunctionBody, edgeFunctionMessage } from "@/lib/edge-function-error";

export type { IntakeDuplicate } from "../../supabase/functions/_shared/pm-intake-duplicate";
export { duplicateHeadline, duplicateWhere, SAVE_FAILED_DETAIL };

export type ReadOutcome =
  | { kind: "unavailable"; message: string }
  | { kind: "unread"; message: string }
  | { kind: "failed"; message: string }
  | { kind: "duplicate"; message: string; issues: string[]; duplicate: IntakeDuplicate }
  | { kind: "read"; message: string; issues: string[] };

const READ_FAILED = "Couldn’t read the document";
const CODES: Record<string, string> = {
  unauthorized: "Your session has expired — sign in again.",
  forbidden: "Only your firm’s owners and admins can read invoices in this intake.",
  not_found: "That invoice is no longer in your intake — refresh the page.",
  internal_error: "The document reader hit an error, so nothing on this invoice changed. Try “Read again”, or enter the details yourself.",
  save_failed: SAVE_FAILED_DETAIL,
};

const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && !!x.trim()) : []);

/** "1 Oct 2026" from an ISO timestamp, or null. */
export function shortDate(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d.toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" });
}

/** The full sentence for a duplicate, with the date the original arrived when known. */
export function duplicateMessage(d: IntakeDuplicate, fallbackNumber?: string | null): string {
  return `${duplicateHeadline(d, fallbackNumber)} — ${duplicateWhere(d.status, shortDate(d.received_at))}. This copy won’t be entered or paid twice.`;
}

/**
 * Classify the reply of extract-provider-invoice ({ data, error } from functions.invoke). A failed save
 * is never "read": the function answers 500 { error: "save_failed", detail } for it, and an older
 * deployment's 200 { saved: false } is treated the same way.
 */
export async function readOutcome(error: unknown, data: unknown): Promise<ReadOutcome> {
  if (error) {
    const body = await edgeFunctionBody<{ error?: unknown; detail?: unknown }>(error, data);
    const code = typeof body?.error === "string" ? body.error : null;
    const detail = typeof body?.detail === "string" && body.detail.trim() ? body.detail.trim() : null;
    if (detail) return { kind: "failed", message: detail };
    if (code && CODES[code]) return { kind: "failed", message: CODES[code] };
    return { kind: "failed", message: await edgeFunctionMessage(error, data, READ_FAILED) };
  }
  const res = (data && typeof data === "object" ? data : {}) as Record<string, unknown>;
  if (res.available === false) return { kind: "unavailable", message: "Automatic reading isn’t set up — enter the invoice details yourself." };
  if (typeof res.error === "string" && CODES[res.error]) return { kind: "failed", message: CODES[res.error] };
  const issues = strs(res.issues);
  if (!res.extracted) return { kind: "unread", message: issues[0] ?? "The document couldn’t be read automatically. Enter the details yourself." };
  if (res.saved === false) return { kind: "failed", message: SAVE_FAILED_DETAIL };
  const dup = parseSavedRead({ status: res.intake_status, duplicate_of: res.duplicate_of }).duplicate_of;
  if (dup) {
    const message = duplicateMessage(dup);
    return { kind: "duplicate", message, duplicate: dup, issues: issues.filter((i) => !i.startsWith("Duplicate of ")) };
  }
  return { kind: "read", message: "Details read from the document — please check them.", issues };
}

/** The duplicate a queue row points at (get_pm_intake_queue's duplicate_of_* columns), when it is a copy. */
export function rowDuplicate(row: {
  status: string; invoice_number: string | null; provider_name: string | null;
  duplicate_of?: string | null; duplicate_of_status?: string | null; duplicate_of_number?: string | null;
  duplicate_of_provider?: string | null; duplicate_of_invoice_id?: string | null; duplicate_of_received_at?: string | null;
}): IntakeDuplicate | null {
  if (row.status !== "duplicate") return null;
  return {
    intake_id: row.duplicate_of ?? "",
    status: row.duplicate_of ? row.duplicate_of_status ?? null : null,
    invoice_number: row.duplicate_of_number ?? row.invoice_number,
    provider_name: row.duplicate_of_provider ?? row.provider_name,
    invoice_id: row.duplicate_of_invoice_id ?? null,
    received_at: row.duplicate_of_received_at ?? null,
  };
}

// A provider re-sending an invoice the plan manager already has (same ABN + invoice number) — E2E #22.
//
// Shared by extract-provider-invoice (Deno) and the Invoice intake panel (browser) so the reply the
// function sends and the words the screen shows cannot drift apart. Pure: no I/O, no Deno/DOM APIs.
//
// save_pm_intake_extraction (20261019110100_pm_intake_duplicates.sql) answers
//   { intake_id, status, extraction_status, duplicate_of: null | { intake_id, status, invoice_number,
//     provider_name, provider_abn, invoice_id, received_at } }
// and a re-sent copy is stored with status 'duplicate', linked to the intake it duplicates.

export interface IntakeDuplicate {
  intake_id: string;
  /** The ORIGINAL intake's status: 'converted' = entered (on the claims board); otherwise still to check. */
  status: string | null;
  invoice_number: string | null;
  provider_name: string | null;
  invoice_id: string | null;
  received_at: string | null;
}

export interface SavedRead {
  status: string | null;
  duplicate_of: IntakeDuplicate | null;
}

const s = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

/** Read save_pm_intake_extraction's answer defensively; anything unexpected is "no duplicate known". */
export function parseSavedRead(data: unknown): SavedRead {
  const o = data && typeof data === "object" ? (data as Record<string, unknown>) : {};
  const d = o.duplicate_of && typeof o.duplicate_of === "object" ? (o.duplicate_of as Record<string, unknown>) : null;
  return {
    status: s(o.status),
    duplicate_of: d && s(d.intake_id)
      ? {
        intake_id: s(d.intake_id)!, status: s(d.status), invoice_number: s(d.invoice_number),
        provider_name: s(d.provider_name), invoice_id: s(d.invoice_id), received_at: s(d.received_at),
      }
      : null,
  };
}

/** Where the invoice it duplicates stands. `receivedOn` is a display date the caller formats locally. */
export function duplicateWhere(status: string | null | undefined, receivedOn?: string | null): string {
  if (status === "converted") return "already entered and on the claims board";
  if (status === "received" || status === "extracting" || status === "extracted" || status === "needs_info") {
    return `already received${receivedOn ? ` on ${receivedOn}` : ""} and still waiting to be checked`;
  }
  return `already received${receivedOn ? ` on ${receivedOn}` : ""}`;
}

/** "Duplicate of invoice E2E-INV-001 from E2E Therapy Co". */
export function duplicateHeadline(d: Pick<IntakeDuplicate, "invoice_number" | "provider_name">, fallbackNumber?: string | null): string {
  const n = d.invoice_number ?? s(fallbackNumber);
  return `Duplicate of ${n ? `invoice ${n}` : "an invoice already received"}${d.provider_name ? ` from ${d.provider_name}` : ""}`;
}

export function duplicateSentence(d: IntakeDuplicate, receivedOn?: string | null): string {
  return `${duplicateHeadline(d)} — ${duplicateWhere(d.status, receivedOn)}. This copy won’t be entered or paid twice.`;
}

export const SAVE_FAILED_DETAIL =
  "The invoice was read, but what was read couldn’t be saved, so nothing on this invoice has changed. Try “Read again”, or enter the details yourself.";

/**
 * The reply extract-provider-invoice sends once the reader has produced a result and the save has
 * been attempted. A failed save is NEVER a success: it is a 500 with { error, detail } (the shape
 * src/lib/edge-function-error.ts reads), and nothing claims the details were read onto the invoice.
 */
export function replyAfterSave<T extends { issues: string[]; recommendation?: string }>(
  base: T,
  saveError: { message?: string } | null,
  saved: unknown,
): { status: number; body: Record<string, unknown> } {
  if (saveError) {
    return {
      status: 500,
      body: { error: "save_failed", detail: SAVE_FAILED_DETAIL, available: true, extracted: null, saved: false, issues: base.issues },
    };
  }
  const r = parseSavedRead(saved);
  if (r.duplicate_of) {
    return {
      status: 200,
      body: {
        ...base, saved: true, intake_status: r.status ?? "duplicate", duplicate_of: r.duplicate_of,
        issues: [duplicateSentence(r.duplicate_of), ...base.issues], recommendation: "duplicate",
      },
    };
  }
  return { status: 200, body: { ...base, saved: true, intake_status: r.status, duplicate_of: null } };
}

// Plan-manager NDIA claiming — pure helpers for the PM firm's claim screens (Desktop design →
// Plan Manager: claims, submission queue, rejections, remittance). Server side:
// supabase/migrations/20260925110000_pm_ndia_claiming.sql. Nothing here decides money; it shapes
// server rows for display and for the NDIA bulk file, and parses the NDIA's outcome file.
import type { NdisClaimRow, PaymentOutcome } from "./ndis-bulk-claim";

export type PmClaimStatus = "draft" | "exported" | "paid" | "partial" | "rejected" | "cancelled";

export interface PmNdiaClaim {
  id: string;
  invoice_id: string;
  invoice_number: string | null;
  participant_name: string;
  provider_name: string | null;
  claim_reference: string;
  support_item_number: string;
  delivered_from: string;
  delivered_to: string;
  quantity: number | null;
  hours: number | null;
  unit_price: number;
  total: number;
  price_cap: number | null;
  status: PmClaimStatus;
  batch_number: string | null;
  exported_at: string | null;
  payment_amount: number | null;
  reject_code: string | null;
  reject_reason: string | null;
  outcome_at: string | null;
  created_at: string;
}

/** Row returned by pm_export_ndia_claims — the only place full NDIS numbers appear. */
export interface PmExportRow {
  batch_number: string;
  claim_id: string;
  registration_number: string;
  ndis_number: string;
  delivered_from: string;
  delivered_to: string;
  support_item_number: string;
  claim_reference: string;
  quantity: number | null;
  hours: number | null;
  unit_price: number;
  gst_code: string;
  claim_type: string;
  cancellation_reason: string | null;
  provider_abn: string | null;
}

/** ISO date → the NDIA file's DD/MM/YYYY. */
export const toDdMmYyyy = (iso: string) => {
  const [y, m, d] = iso.slice(0, 10).split("-");
  return `${d}/${m}/${y}`;
};

/** Export rows → NDIA bulk payment request rows (generateBulkCsv input). */
export function toBulkRows(rows: PmExportRow[]): NdisClaimRow[] {
  return rows.map((r) => ({
    registrationNumber: r.registration_number,
    ndisNumber: r.ndis_number,
    supportsDeliveredFrom: toDdMmYyyy(r.delivered_from),
    supportsDeliveredTo: toDdMmYyyy(r.delivered_to),
    supportNumber: r.support_item_number,
    claimReference: r.claim_reference,
    quantity: r.quantity != null ? Number(r.quantity) : null,
    hours: r.hours != null ? Number(r.hours) : null,
    unitPrice: Number(r.unit_price),
    gstCode: r.gst_code,
    claimType: r.claim_type ?? "",
    cancellationReason: r.cancellation_reason ?? undefined,
    abn: r.provider_abn ?? undefined,
  }));
}

/** Minimal RFC 4180 parser: quoted fields, escaped quotes, commas/newlines inside quotes. */
export function parseCsv(text: string): Array<Record<string, string>> {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const src = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(cell); cell = "";
      if (row.some((c) => c.trim() !== "")) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim() !== "")) rows.push(row);
  if (rows.length < 2) return [];
  const headers = rows[0].map((h) => h.trim());
  return rows.slice(1).map((cells) => Object.fromEntries(headers.map((h, i) => [h, (cells[i] ?? "").trim()])));
}

/** Parsed NDIA outcomes → pm_record_ndia_outcomes payload. */
export const outcomesPayload = (outcomes: PaymentOutcome[]) =>
  outcomes.map((o) => ({
    claim_reference: o.claimReference,
    status: o.paymentStatus,
    amount: o.paymentAmount ?? null,
    reject_code: o.rejectCode ?? null,
    reject_reason: o.rejectReason ?? null,
  }));

/** Approved invoices that have no live claim yet (none, or every earlier line rejected/cancelled). */
export function claimableInvoiceIds(approvedInvoiceIds: string[], claims: PmNdiaClaim[]): string[] {
  const live = new Set(claims.filter((c) => c.status !== "rejected" && c.status !== "cancelled").map((c) => c.invoice_id));
  return approvedInvoiceIds.filter((id) => !live.has(id));
}

export interface ClaimBatchSummary {
  batch_number: string;
  exported_at: string | null;
  lines: number;
  total: number;
  awaiting: number;
  paid: number;
  rejected: number;
  paidAmount: number;
}

/** Submission queue: exported claims grouped by NDIA upload batch, newest first. */
export function batchesFromClaims(claims: PmNdiaClaim[]): ClaimBatchSummary[] {
  const map = new Map<string, ClaimBatchSummary>();
  for (const c of claims) {
    if (!c.batch_number) continue;
    const b = map.get(c.batch_number) ?? { batch_number: c.batch_number, exported_at: c.exported_at, lines: 0, total: 0, awaiting: 0, paid: 0, rejected: 0, paidAmount: 0 };
    b.lines += 1;
    b.total += Number(c.total);
    if (c.status === "exported") b.awaiting += 1;
    if (c.status === "paid" || c.status === "partial") { b.paid += 1; b.paidAmount += Number(c.payment_amount ?? 0); }
    if (c.status === "rejected") b.rejected += 1;
    map.set(c.batch_number, b);
  }
  return [...map.values()].sort((a, b) => (b.exported_at ?? "").localeCompare(a.exported_at ?? ""));
}

/**
 * A rejected line stops being open once the invoice has been claimed again after the rejection came
 * back (Fix & re-claim drafts new lines; the rejected line keeps its status as history).
 */
export function isReclaimed(r: PmNdiaClaim, claims: PmNdiaClaim[]): boolean {
  if (!r.outcome_at) return false;
  const at = Date.parse(r.outcome_at);
  return claims.some((c) => c.id !== r.id && c.invoice_id === r.invoice_id && c.status !== "cancelled" && Date.parse(c.created_at) > at);
}

/** Rejected lines still waiting for a fix, void or close. */
export const openRejections = (claims: PmNdiaClaim[]) => claims.filter((c) => c.status === "rejected" && !isReclaimed(c, claims));

export interface RejectionStats {
  /** Rejected / all outcomes received in the window, or null when there were none. */
  rate30d: number | null;
  open: number;
  /** Mean days from a rejection to the next claim drafted for the same invoice, or null. */
  avgFixDays: number | null;
  /** NDIA payments this quarter on lines claimed again after a rejection of the same invoice. */
  recovered: number;
}

const quarterStart = (d: Date) => new Date(d.getFullYear(), Math.floor(d.getMonth() / 3) * 3, 1).getTime();

export function rejectionStats(claims: PmNdiaClaim[], asOf: Date = new Date()): RejectionStats {
  const since = asOf.getTime() - 30 * 86400000;
  const recent = claims.filter((c) => c.outcome_at && Date.parse(c.outcome_at) >= since && ["paid", "partial", "rejected"].includes(c.status));
  const rejections = claims.filter((c) => (c.status === "rejected" || (c.status === "cancelled" && c.reject_code)) && c.outcome_at);
  // First rejection per invoice: only lines drafted after it are a recovery — lines paid in the same
  // batch as the rejected one were never lost.
  const firstRejection = new Map<string, number>();
  for (const r of rejections) {
    const at = Date.parse(r.outcome_at!);
    const prev = firstRejection.get(r.invoice_id);
    if (prev == null || at < prev) firstRejection.set(r.invoice_id, at);
  }
  const q = quarterStart(asOf);
  const recovered = claims
    .filter((c) => {
      const rej = firstRejection.get(c.invoice_id);
      return (c.status === "paid" || c.status === "partial") && rej != null && Date.parse(c.created_at) > rej
        && c.outcome_at != null && Date.parse(c.outcome_at) >= q;
    })
    .reduce((s, c) => s + Number(c.payment_amount ?? 0), 0);
  const fixes = rejections.flatMap((r) => {
    const at = Date.parse(r.outcome_at!);
    const next = claims.filter((c) => c.invoice_id === r.invoice_id && Date.parse(c.created_at) > at).map((c) => Date.parse(c.created_at));
    return next.length ? [(Math.min(...next) - at) / 86400000] : [];
  });
  return {
    rate30d: recent.length ? recent.filter((c) => c.status === "rejected").length / recent.length : null,
    open: openRejections(claims).length,
    avgFixDays: fixes.length ? Math.round((fixes.reduce((a, b) => a + b, 0) / fixes.length) * 10) / 10 : null,
    recovered: Math.round(recovered * 100) / 100,
  };
}

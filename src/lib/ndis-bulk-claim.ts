// NDIS Bulk Payment Request (claim upload) — model, validation, CSV generation,
// and payment reconciliation. Built against the NDIA Bulk Payment Request
// template (myplace/PACE). Price caps + item codes are NOT hardcoded here — they
// are loaded from the versioned `ndis_price_guide` reference table and passed in.
//
// Source: NDIS Bulk Payment Request template + Pricing Arrangements, ndis.gov.au.

import { NDIS_NUMBER_RE } from "./ndis-number";
import { decimalToHHMM } from "@/lib/rates-engine";

// ── NDIA template columns, in exact left-to-right order ──────────────────────
export const NDIA_BULK_COLUMNS = [
  "RegistrationNumber",
  "NDISNumber",
  "SupportsDeliveredFrom",
  "SupportsDeliveredTo",
  "SupportNumber",
  "ClaimReference",
  "Quantity",
  "Hours",
  "UnitPrice",
  "GSTCode",
  "AuthorisedBy",
  "ParticipantApproved",
  "InKindFundingProgram",
  "ClaimType",
  "CancellationReason",
  "ABN of Support Provider",
] as const;

// NDIA structural code sets (not annual price data). GST codes and claim types
// come from the NDIA bulk upload spec.
export const GST_CODES = ["P1", "P2", "P5"] as const; // P1 tax claimable, P2 GST free, P5 out of scope
export type GstCode = (typeof GST_CODES)[number];

// "" (blank) = Direct Service. CANC requires a CancellationReason.
export const CLAIM_TYPES = ["", "CANC", "REPW", "TRAN", "NF2F", "THLT", "IRSS"] as const;
export type ClaimType = (typeof CLAIM_TYPES)[number];
export const CANCELLATION_CLAIM_TYPE: ClaimType = "CANC";

export const MAX_BULK_ROWS = 5000;

export type NdisRegion = "national" | "remote" | "very_remote";

// One claim line as entered/derived before CSV export.
export interface NdisClaimRow {
  registrationNumber: string;
  ndisNumber: string;
  supportsDeliveredFrom: string; // DD/MM/YYYY
  supportsDeliveredTo: string;   // DD/MM/YYYY
  supportNumber: string;         // NDIS support item number
  claimReference: string;        // unique per tenant (dedup/reconciliation key)
  quantity: number | null;
  hours: number | null;
  unitPrice: number;
  gstCode: string;
  authorisedBy?: string;
  participantApproved?: string;
  inKindFundingProgram?: string;
  claimType: string;             // "" | CANC | REPW | TRAN | NF2F | THLT | IRSS
  cancellationReason?: string;
  abn?: string;                  // ABN of Support Provider
  region?: NdisRegion;           // for cap selection; defaults to national
}

// Price-guide entry for a support item (loaded from ndis_price_guide, current-effective).
export interface PriceGuideEntry {
  priceNational: number;
  priceRemote: number | null;
  priceVeryRemote: number | null;
  unit: string;
}
export type PriceGuideMap = Map<string, PriceGuideEntry>;

export interface RowError {
  field: string;
  message: string;
}
export interface RowValidationResult {
  index: number;
  claimReference: string;
  valid: boolean;
  errors: RowError[];
}

const DDMMYYYY = /^(\d{2})\/(\d{2})\/(\d{4})$/;

/** Validate a DD/MM/YYYY string is a real calendar date; return a Date or null. */
export function parseDdMmYyyy(s: string): Date | null {
  const m = DDMMYYYY.exec(s.trim());
  if (!m) return null;
  const day = Number(m[1]), month = Number(m[2]), year = Number(m[3]);
  const d = new Date(Date.UTC(year, month - 1, day));
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return null;
  return d;
}

function capForRegion(entry: PriceGuideEntry, region: NdisRegion): number {
  if (region === "remote" && entry.priceRemote != null) return entry.priceRemote;
  if (region === "very_remote" && entry.priceVeryRemote != null) return entry.priceVeryRemote;
  return entry.priceNational;
}

/**
 * Validate one claim row against the (current-effective) price guide and NDIA
 * format rules. Returns per-row errors — the caller must NOT silently drop
 * invalid rows; surface them for correction/re-claim.
 */
export function validateClaimRow(
  row: NdisClaimRow,
  priceGuide: PriceGuideMap,
  index = 0,
): RowValidationResult {
  const errors: RowError[] = [];
  const req = (v: unknown, field: string) => {
    if (v == null || String(v).trim() === "") errors.push({ field, message: `${field} is required` });
  };

  req(row.registrationNumber, "RegistrationNumber");

  // NDISNumber: 9 digits starting 43 — a blank here means the participant's number couldn't be
  // read, which must stop the export rather than ship an empty column.
  if (!NDIS_NUMBER_RE.test(String(row.ndisNumber || "").trim())) {
    errors.push({ field: "NDISNumber", message: String(row.ndisNumber || "").trim() ? "NDISNumber must be 9 digits starting with 43" : "NDISNumber is missing — the participant has no NDIS number on record" });
  }

  // Dates: DD/MM/YYYY, From <= To.
  const from = parseDdMmYyyy(row.supportsDeliveredFrom || "");
  const to = parseDdMmYyyy(row.supportsDeliveredTo || "");
  if (!from) errors.push({ field: "SupportsDeliveredFrom", message: "SupportsDeliveredFrom must be DD/MM/YYYY" });
  if (!to) errors.push({ field: "SupportsDeliveredTo", message: "SupportsDeliveredTo must be DD/MM/YYYY" });
  if (from && to && from.getTime() > to.getTime()) {
    errors.push({ field: "SupportsDeliveredTo", message: "SupportsDeliveredTo must be on/after SupportsDeliveredFrom" });
  }

  // ClaimReference required (uniqueness enforced at DB layer).
  req(row.claimReference, "ClaimReference");

  // Quantity or Hours must be present and positive.
  const qty = row.quantity == null ? null : Number(row.quantity);
  const hrs = row.hours == null ? null : Number(row.hours);
  if ((qty == null || !(qty > 0)) && (hrs == null || !(hrs > 0))) {
    errors.push({ field: "Quantity", message: "Quantity or Hours must be a positive number" });
  }
  if (qty != null && Number.isNaN(qty)) errors.push({ field: "Quantity", message: "Quantity must be numeric" });
  if (hrs != null && Number.isNaN(hrs)) errors.push({ field: "Hours", message: "Hours must be numeric" });

  // GSTCode enum.
  if (!(GST_CODES as readonly string[]).includes(String(row.gstCode || "").trim())) {
    errors.push({ field: "GSTCode", message: `GSTCode must be one of ${GST_CODES.join(", ")}` });
  }

  // ClaimType enum.
  const claimType = String(row.claimType ?? "").trim();
  if (!(CLAIM_TYPES as readonly string[]).includes(claimType)) {
    errors.push({ field: "ClaimType", message: `ClaimType must be one of (blank), ${CLAIM_TYPES.filter(Boolean).join(", ")}` });
  }

  // CancellationReason required when ClaimType = CANC.
  if (claimType === CANCELLATION_CLAIM_TYPE && String(row.cancellationReason || "").trim() === "") {
    errors.push({ field: "CancellationReason", message: "CancellationReason is required when ClaimType is CANC" });
  }

  // SupportNumber must exist in the current price guide; UnitPrice <= cap.
  const support = String(row.supportNumber || "").trim();
  req(support, "SupportNumber");
  const entry = priceGuide.get(support);
  if (support && !entry) {
    errors.push({ field: "SupportNumber", message: `SupportNumber ${support} not found in the current NDIS price guide` });
  }
  const unitPrice = Number(row.unitPrice);
  if (Number.isNaN(unitPrice) || !(unitPrice > 0)) {
    errors.push({ field: "UnitPrice", message: "UnitPrice must be a positive number" });
  } else if (entry) {
    const cap = capForRegion(entry, row.region ?? "national");
    // Round to cents to avoid float noise on the boundary comparison.
    if (Math.round(unitPrice * 100) > Math.round(cap * 100)) {
      errors.push({ field: "UnitPrice", message: `UnitPrice ${unitPrice.toFixed(2)} exceeds the price cap ${cap.toFixed(2)} for ${support}` });
    }
  }

  return { index, claimReference: String(row.claimReference || ""), valid: errors.length === 0, errors };
}

/** Validate a batch; enforces the 5000-row cap. Returns per-row results. */
export function validateBatch(rows: NdisClaimRow[], priceGuide: PriceGuideMap): {
  results: RowValidationResult[];
  validCount: number;
  invalidCount: number;
  overRowLimit: boolean;
} {
  const results = rows.map((r, i) => validateClaimRow(r, priceGuide, i));
  const validCount = results.filter((r) => r.valid).length;
  return {
    results,
    validCount,
    invalidCount: results.length - validCount,
    overRowLimit: rows.length > MAX_BULK_ROWS,
  };
}

// ── CSV generation (exact NDIA column order/headers) ─────────────────────────

function csvCell(v: unknown): string {
  const s = v == null ? "" : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Build the NDIA bulk upload CSV — one row per claim line, exact header order. */
export function generateBulkCsv(rows: NdisClaimRow[]): string {
  const header = NDIA_BULK_COLUMNS.map(csvCell).join(",");
  const lines = rows.map((r) => [
    r.registrationNumber,
    r.ndisNumber,
    r.supportsDeliveredFrom,
    r.supportsDeliveredTo,
    r.supportNumber,
    r.claimReference,
    r.quantity ?? "",
    // NDIA wants HHH:MM, not a decimal — 7.5 exports as "7:30".
    r.hours != null && Number(r.hours) > 0 ? decimalToHHMM(Number(r.hours)) : "",
    r.unitPrice,
    r.gstCode,
    r.authorisedBy ?? "",
    r.participantApproved ?? "",
    r.inKindFundingProgram ?? "",
    r.claimType ?? "",
    r.cancellationReason ?? "",
    r.abn ?? "",
  ].map(csvCell).join(","));
  return [header, ...lines].join("\r\n");
}

// ── Payment reconciliation ───────────────────────────────────────────────────

export interface PaymentOutcome {
  claimReference: string;
  paymentStatus: "paid" | "rejected" | "partial";
  paymentAmount?: number;
  rejectCode?: string;
  rejectReason?: string;
}

/**
 * Map a raw per-row payment outcome (from the myplace/PACE remittance) onto the
 * ClaimReference so results can be reconciled and rejects surfaced for re-claim.
 * `raw` rows are provider/portal-shaped; we read common field aliases.
 */
export function parsePaymentOutcomes(raw: Array<Record<string, unknown>>): PaymentOutcome[] {
  const pick = (r: Record<string, unknown>, keys: string[]): string => {
    for (const k of keys) {
      const hit = Object.keys(r).find((rk) => rk.toLowerCase().replace(/[^a-z0-9]/g, "") === k);
      if (hit != null && r[hit] != null && String(r[hit]).trim() !== "") return String(r[hit]).trim();
    }
    return "";
  };
  const out: PaymentOutcome[] = [];
  for (const r of raw) {
    const claimReference = pick(r, ["claimreference", "claimref", "reference"]);
    if (!claimReference) continue;
    const amount = pick(r, ["paidamount", "amountpaid", "paymentamount", "amount"]);
    const rejectCode = pick(r, ["rejectcode", "errorcode", "reasoncode"]);
    const rejectReason = pick(r, ["rejectreason", "errormessage", "reason", "message"]);
    const statusRaw = pick(r, ["status", "outcome", "paymentstatus"]).toLowerCase();
    let paymentStatus: PaymentOutcome["paymentStatus"];
    if (rejectCode || /reject|error|fail|declin/.test(statusRaw)) paymentStatus = "rejected";
    else if (/part/.test(statusRaw)) paymentStatus = "partial";
    else paymentStatus = "paid";
    out.push({
      claimReference,
      paymentStatus,
      paymentAmount: amount ? Number(amount) : undefined,
      rejectCode: rejectCode || undefined,
      rejectReason: rejectReason || undefined,
    });
  }
  return out;
}

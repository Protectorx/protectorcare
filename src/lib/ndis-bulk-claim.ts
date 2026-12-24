// NDIS Bulk Payment Request (claim upload) — model, validation, CSV generation,
// and payment reconciliation. Built against the NDIA Bulk Payment Request
// template (myplace/PACE). Price caps + item codes are NOT hardcoded here — they
// are loaded from the versioned `ndis_price_guide` reference table and passed in.
//
// Source: NDIS Bulk Payment Request template + Pricing Arrangements, ndis.gov.au.

import { NDIS_NUMBER_RE } from "./ndis-number";
import { isValidAbn, normalizeAbn } from "./abn";
import { decimalToHHMM } from "@/lib/rates-engine";
import { REGION_LABEL, parseRegion, priceForRegion, type NdisRegion } from "./ndis-remoteness";
import { localIsoDate } from "./claim-deadline";

export type { NdisRegion } from "./ndis-remoteness";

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
  // Price region the cap is read for. Claims carry the region the database worked out from where
  // the support was delivered (ndis_claims.pricing_region); a row without one is capped at national.
  region?: NdisRegion;
  // The cap the database stamped on the claim and why (ndis_claims.price_cap_at_claim /
  // price_cap_basis). From 1 Jan 2027 it can be lower than the price guide's: a provider not
  // registered for the support's registration group ('unregistered'), or an item only a registered
  // provider may claim ('registered_only'). Rows built by hand leave these out.
  capAtClaim?: number | null;
  capBasis?: string | null;
  // Whether the claim was already sent: "pending" while it awaits its outcome (payment_status 'pending', or an
  // 'exported' event on record), "outcome" once one is recorded. Such a claim is not put in another file: the NDIA
  // could pay it twice. `resend` lets a "pending" claim go again, for a file that was never lodged; it is sent to the
  // server on that claim's own row with `lastExportedAt` (the export the user saw), and the server
  // (mark_ndis_claims_exported) refuses it if the claim was sent again since.
  alreadyExported?: "pending" | "outcome" | null;
  lastExportedAt?: string | null;
  resend?: boolean;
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

/** The cap for a region: the remote / very remote amount, or national where the item has none. */
export function capForRegion(entry: PriceGuideEntry, region: NdisRegion): number {
  return priceForRegion(
    { price_national: entry.priceNational, price_remote: entry.priceRemote, price_very_remote: entry.priceVeryRemote },
    region,
  ) ?? entry.priceNational;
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
  opts: { today?: string } = {},
): RowValidationResult {
  const errors: RowError[] = [];
  const req = (v: unknown, field: string) => {
    if (v == null || String(v).trim() === "") errors.push({ field, message: `${field} is required` });
  };

  const registration = normalizeRegistrationNumber(row.registrationNumber);
  if (registration === "") {
    errors.push({
      field: "RegistrationNumber",
      message: "RegistrationNumber is required: add your organisation's NDIS registration number under Admin, Registration",
    });
  } else if (!REGISTRATION_NUMBER_RE.test(registration)) {
    errors.push({
      field: "RegistrationNumber",
      message: "RegistrationNumber must be your NDIA provider number, 9 or 10 digits starting 405: correct it under Admin, Registration",
    });
  }

  // ABN of Support Provider: optional in the file, but a number that is there must be one the ATO could have issued.
  if (normalizeAbn(row.abn) !== "" && !isValidAbn(row.abn)) {
    errors.push({ field: "ABN", message: "ABN of Support Provider fails the ATO check: correct it under Settings, Company" });
  }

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
  // A support can only be claimed once it has been delivered (NDIS Pricing Arrangements and Price Limits; the NDIA's
  // guide to getting paid). This checks the browser's own date; the server checks again against the organisation's,
  // so a row this shows as valid on a day boundary can still be refused when it is marked.
  const todayIso = opts.today ?? localIsoDate();
  const today = parseDdMmYyyy(isoToDdMmYyyy(todayIso));
  const lastDay = to ?? from;
  if (today && lastDay && lastDay.getTime() > today.getTime()) {
    errors.push({
      field: to ? "SupportsDeliveredTo" : "SupportsDeliveredFrom",
      message: `Supports run to ${to ? row.supportsDeliveredTo : row.supportsDeliveredFrom}, after today: a support can only be claimed once it has been delivered`,
    });
  }

  // Sent once: a claim already in a bulk claim file is not put in another (the NDIA could pay it twice).
  if (row.alreadyExported === "outcome") {
    errors.push({ field: "ClaimReference", message: "Already sent, and its payment outcome is recorded: it is not sent again. Make a new claim to correct it" });
  } else if (row.alreadyExported === "pending" && !row.resend) {
    const sent = row.lastExportedAt ? ` (sent ${isoToDdMmYyyy(row.lastExportedAt)})` : "";
    errors.push({ field: "ClaimReference", message: `Already in a bulk claim file${sent} and awaiting its outcome: it is left out so the NDIA is not claimed twice` });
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
    const region = row.region ?? "national";
    const cap = capForRegion(entry, region);
    // Round to cents to avoid float noise on the boundary comparison.
    if (Math.round(unitPrice * 100) > Math.round(cap * 100)) {
      errors.push({ field: "UnitPrice", message: `UnitPrice ${unitPrice.toFixed(2)} exceeds the ${REGION_LABEL[region] ?? region} price cap ${cap.toFixed(2)} for ${support}` });
    }
  }

  // The registration-based cap binds whatever the organisation's price-cap mode is: the file is never
  // built above it (20261223100000_ndis_unregistered_price_limits.sql).
  const group = support.split("_")[2] ?? "";
  if (row.capBasis === "registered_only") {
    errors.push({ field: "SupportNumber", message: `Only a provider registered with the NDIS Commission for registration group ${group} can claim ${support}, and this organisation is not recorded as registered for it` });
  } else if (row.capBasis === "unregistered" && row.capAtClaim != null && !Number.isNaN(unitPrice)
             && Math.round(unitPrice * 100) > Math.round(Number(row.capAtClaim) * 100)) {
    errors.push({ field: "UnitPrice", message: `UnitPrice ${unitPrice.toFixed(2)} exceeds the limit of ${Number(row.capAtClaim).toFixed(2)} for ${support} for a provider not registered for registration group ${group}` });
  }

  return { index, claimReference: String(row.claimReference || ""), valid: errors.length === 0, errors };
}

/** An ISO date (YYYY-MM-DD or a timestamp) as the NDIA's DD/MM/YYYY; "" when it is not one. */
export function isoToDdMmYyyy(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = String(iso).split("T")[0];
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : "";
}

/** The ndis_claims columns the bulk file is built from. */
export interface ClaimRecordForBulk {
  id: string;
  claim_date?: string | null;
  supports_delivered_from?: string | null;
  supports_delivered_to?: string | null;
  /** Stamped on the claim at export, as a record of what was sent; the file always uses the organisation's own. */
  registration_number?: string | null;
  support_item_number?: string | null;
  quantity?: number | string | null;
  hours?: number | string | null;
  unit_price: number | string;
  gst_code?: string | null;
  claim_type?: string | null;
  cancellation_reason?: string | null;
  abn?: string | null;
  pricing_region?: string | null;
  price_cap_at_claim?: number | string | null;
  price_cap_basis?: string | null;
  /** Set when the claim was put in a file: 'pending' until its outcome, then 'paid', 'partial' or 'rejected'. */
  payment_status?: string | null;
}

/**
 * One bulk-file row from a saved claim. The cap it is checked against is the claim's own
 * `pricing_region`, which the claim trigger worked out from where the support was delivered; a
 * claim saved before remoteness pricing has none and is checked against the national cap.
 */
export function bulkRowFromClaim(
  c: ClaimRecordForBulk,
  ctx: { registrationNumber: string; abn: string; ndisNumber: string; claimReference: string; lastExportedAt?: string | null },
): NdisClaimRow & { _claimId: string } {
  return {
    _claimId: c.id,
    // The organisation's current number and ABN on every row, even when the claim has older ones stamped from an
    // earlier export: they belong to the organisation, not the claim, and the review dialog shows these values.
    registrationNumber: ctx.registrationNumber,
    // Blank when unreadable — validateBatch then blocks the row with a clear reason.
    ndisNumber: ctx.ndisNumber,
    supportsDeliveredFrom: isoToDdMmYyyy(c.supports_delivered_from || c.claim_date),
    supportsDeliveredTo: isoToDdMmYyyy(c.supports_delivered_to || c.claim_date),
    supportNumber: c.support_item_number || "",
    claimReference: ctx.claimReference,
    quantity: c.quantity == null ? null : Number(c.quantity),
    hours: c.hours == null ? null : Number(c.hours),
    unitPrice: Number(c.unit_price),
    gstCode: c.gst_code || "P2", // most NDIS supports are GST-free
    claimType: c.claim_type || "",
    cancellationReason: c.cancellation_reason || undefined,
    abn: ctx.abn,
    region: parseRegion(c.pricing_region) ?? "national",
    capAtClaim: c.price_cap_at_claim == null ? null : Number(c.price_cap_at_claim),
    capBasis: c.price_cap_basis ?? null,
    alreadyExported: c.payment_status && c.payment_status !== "pending" ? "outcome"
      : c.payment_status === "pending" || ctx.lastExportedAt ? "pending" : null,
    lastExportedAt: ctx.lastExportedAt ?? null,
  };
}

/** Validate a batch; enforces the 5000-row cap. Returns per-row results. */
export function validateBatch(rows: NdisClaimRow[], priceGuide: PriceGuideMap, opts: { today?: string } = {}): {
  results: RowValidationResult[];
  validCount: number;
  invalidCount: number;
  overRowLimit: boolean;
} {
  const results = rows.map((r, i) => validateClaimRow(r, priceGuide, i, opts));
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

/** The NDIA provider (organisation) number as the bulk file wants it: digits only, no spaces or dashes. */
export function normalizeRegistrationNumber(raw: unknown): string {
  return raw == null ? "" : String(raw).replace(/[\s-]/g, "");
}

/** An NDIA provider number starts 405 and is all digits: NDIA portal guidance gives 9 digits, published numbers
 *  show 10, so both lengths are accepted. */
export const REGISTRATION_NUMBER_RE = /^405\d{6,7}$/;

/** Why a declared NDIS registration number would be refused by the bulk claim file, or null when it is fine.
 *  Used where the number is entered, so an organisation is never verified with a number its claims cannot use. */
export function ndisRegistrationNumberProblem(raw: unknown): string | null {
  const n = normalizeRegistrationNumber(raw);
  if (n === "") return "Enter your NDIS registration number.";
  return REGISTRATION_NUMBER_RE.test(n)
    ? null
    : "An NDIS registration number is your NDIA provider number: 9 or 10 digits starting 405 (spaces and dashes are fine).";
}

/** Build the NDIA bulk upload CSV — one row per claim line, exact header order. */
export function generateBulkCsv(rows: NdisClaimRow[]): string {
  const header = NDIA_BULK_COLUMNS.map(csvCell).join(",");
  const lines = rows.map((r) => [
    normalizeRegistrationNumber(r.registrationNumber),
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
    normalizeAbn(r.abn),   // digits only, as the NDIA file expects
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

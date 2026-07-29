// Support at Home claiming engine (Services Australia) — the aged-care analogue of ndis-bulk-claim.
// Pure functions: validate rows against the loaded SaH price caps, generate a claim batch file,
// and parse the payment outcome for reconciliation. Mirrors the NDIS engine's shape.
//
// CLAIMING MODEL (confirmed vs Services Australia + health.gov.au, Jul 2026 — see
// docs/agedcare-sah-claiming.md): providers submit per-INVOICE through the Aged Care Provider Portal
// (ACPP), entered manually OR by CSV; the invoice shows "Held for Services Australia delegate approval",
// then becomes payable once approved. The field set below matches the SaH claims-and-payments business
// rules — service code (from the Transition to Support at Home eKit reference data), service dates,
// quantity/unit, unit price ≤ the loaded SaH cap, participant contribution, subsidy = total − contribution.
//
// ⚠ EXACT CSV LAYOUT PENDING: Services Australia has stated the bulk-claim CSV column format will be
// "provided at a later date" — it is NOT yet published, so the SAH_CLAIM_COLUMNS below are a working
// DRAFT (we do NOT invent an official layout). When Services Australia releases the spec (via the eKit /
// ACPP), map SAH_CLAIM_COLUMNS + generateSahClaimCsv to it — the data + validation are already in place.
// Live lodgement also needs the provider's Services Australia registration + ACPP access.
// FAIL-CLOSED: a row whose service has no loaded price cap is INVALID (never assume a price).

export interface SahClaimRow {
  claimReference: string;          // unique per tenant (dedup / reconciliation key)
  agedCareId: string;              // aged-care recipient id (My Aged Care), if held
  participantName: string;
  serviceCode: string;             // matches sah_price_guide.service_code
  serviceCategory: string;
  serviceDateFrom: string;         // DD/MM/YYYY
  serviceDateTo: string;           // DD/MM/YYYY
  quantity: number | null;         // hours / units delivered
  unit: string;
  unitPrice: number;               // must be <= the loaded SaH price cap
  participantContribution: number; // participant's co-contribution
  subsidyAmount: number;           // government-funded portion claimed = total - contribution
  total: number;
}

// Loaded SaH price cap for a service (from sah_price_guide, current-effective).
export interface SahPriceCap {
  priceCap: number;
  unit: string;
}
export type SahCapMap = Map<string, SahPriceCap>; // keyed by lowercased service_code

export interface RowError { field: string; message: string; }
export interface RowValidationResult {
  index: number;
  claimReference: string;
  valid: boolean;
  errors: RowError[];
}

export const SAH_CLAIM_COLUMNS = [
  // DRAFT column set — reconcile against the official Services Australia SaH bulk-claim spec.
  "ClaimReference", "AgedCareID", "ServiceCode", "ServiceCategory",
  "ServiceDeliveredFrom", "ServiceDeliveredTo", "Quantity", "Unit",
  "UnitPrice", "ParticipantContribution", "SubsidyClaimed", "Total",
] as const;

export const MAX_BULK_ROWS = 5000;

const DDMMYYYY = /^(\d{2})\/(\d{2})\/(\d{4})$/;
export function parseDdMmYyyy(s: string): Date | null {
  const m = DDMMYYYY.exec((s ?? "").trim());
  if (!m) return null;
  const day = Number(m[1]), month = Number(m[2]), year = Number(m[3]);
  const d = new Date(Date.UTC(year, month - 1, day));
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return null;
  return d;
}

const money = (n: number) => Math.round(n * 100) / 100;

/** Validate one SaH claim row against the loaded price caps + format rules. Never drops invalid
 *  rows silently — the caller surfaces per-row errors for correction. */
export function validateSahClaimRow(row: SahClaimRow, caps: SahCapMap, index = 0): RowValidationResult {
  const errors: RowError[] = [];
  const req = (v: unknown, field: string) => {
    if (v == null || String(v).trim() === "") errors.push({ field, message: `${field} is required` });
  };

  req(row.claimReference, "ClaimReference");
  req(row.serviceCode, "ServiceCode");

  const from = parseDdMmYyyy(row.serviceDateFrom);
  const to = parseDdMmYyyy(row.serviceDateTo);
  if (!from) errors.push({ field: "ServiceDeliveredFrom", message: "must be DD/MM/YYYY" });
  if (!to) errors.push({ field: "ServiceDeliveredTo", message: "must be DD/MM/YYYY" });
  if (from && to && from.getTime() > to.getTime()) {
    errors.push({ field: "ServiceDeliveredTo", message: "must be on/after ServiceDeliveredFrom" });
  }

  if (!(Number(row.quantity) > 0)) errors.push({ field: "Quantity", message: "Quantity must be greater than 0" });
  if (!(Number(row.unitPrice) > 0)) errors.push({ field: "UnitPrice", message: "UnitPrice must be greater than 0" });
  if (Number(row.participantContribution) < 0) errors.push({ field: "ParticipantContribution", message: "cannot be negative" });

  // FAIL-CLOSED price-cap check: the service MUST have a loaded SaH cap, and the unit price must not
  // exceed it. No loaded cap → invalid (we never assume a price).
  const cap = caps.get(String(row.serviceCode || "").trim().toLowerCase());
  if (!cap) {
    errors.push({ field: "ServiceCode", message: `No Support at Home price cap loaded for service "${row.serviceCode}"` });
  } else if (Number(row.unitPrice) > cap.priceCap + 0.005) {
    errors.push({ field: "UnitPrice", message: `UnitPrice $${money(row.unitPrice)} exceeds the SaH cap $${money(cap.priceCap)}` });
  }

  // Internal consistency: subsidy claimed = total - participant contribution.
  const expectedSubsidy = money(Number(row.total) - Number(row.participantContribution || 0));
  if (Math.abs(expectedSubsidy - money(Number(row.subsidyAmount))) > 0.01) {
    errors.push({ field: "SubsidyClaimed", message: `SubsidyClaimed should equal Total − ParticipantContribution ($${expectedSubsidy})` });
  }

  return { index, claimReference: row.claimReference, valid: errors.length === 0, errors };
}

export function validateBatch(rows: SahClaimRow[], caps: SahCapMap): {
  results: RowValidationResult[]; validCount: number; invalidCount: number;
} {
  if (rows.length > MAX_BULK_ROWS) {
    return { results: [{ index: -1, claimReference: "", valid: false, errors: [{ field: "batch", message: `Batch exceeds ${MAX_BULK_ROWS} rows` }] }], validCount: 0, invalidCount: rows.length };
  }
  const results = rows.map((r, i) => validateSahClaimRow(r, caps, i));
  const validCount = results.filter((r) => r.valid).length;
  return { results, validCount, invalidCount: rows.length - validCount };
}

const csvCell = (v: unknown) => {
  const s = String(v ?? "");
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** Build the (DRAFT) SaH claim batch CSV. Header + one row per claim line. */
export function generateSahClaimCsv(rows: SahClaimRow[]): string {
  const header = SAH_CLAIM_COLUMNS.join(",");
  const lines = rows.map((r) => [
    r.claimReference, r.agedCareId, r.serviceCode, r.serviceCategory,
    r.serviceDateFrom, r.serviceDateTo, r.quantity ?? "", r.unit,
    money(r.unitPrice), money(r.participantContribution), money(r.subsidyAmount), money(r.total),
  ].map(csvCell).join(","));
  return [header, ...lines].join("\n");
}

// Reconciliation: parse the payment outcome file returned after lodgement.
export interface PaymentOutcome {
  claimReference: string;
  paymentStatus: string;   // paid | rejected | part_paid | ...
  paidAmount: number | null;
  rejectCode: string | null;
  rejectReason: string | null;
}

export function parseSahPaymentOutcomes(raw: Array<Record<string, unknown>>): PaymentOutcome[] {
  const pick = (r: Record<string, unknown>, keys: string[]): string => {
    for (const k of keys) {
      const hit = Object.keys(r).find((rk) => rk.toLowerCase().replace(/[^a-z0-9]/g, "") === k);
      if (hit != null && r[hit] != null) return String(r[hit]);
    }
    return "";
  };
  return raw.map((r) => {
    const ref = pick(r, ["claimreference", "reference", "claimref"]);
    const status = pick(r, ["paymentstatus", "status", "outcome"]).toLowerCase();
    const paid = pick(r, ["paidamount", "amountpaid", "payment", "paid"]);
    const code = pick(r, ["rejectcode", "reasoncode", "errorcode"]);
    const reason = pick(r, ["rejectreason", "reason", "message"]);
    return {
      claimReference: ref,
      paymentStatus: status || (code ? "rejected" : ""),
      paidAmount: paid ? Number(paid.replace(/[^0-9.-]/g, "")) : null,
      rejectCode: code || null,
      rejectReason: reason || null,
    };
  }).filter((o) => o.claimReference);
}

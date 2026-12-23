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
  participantContribution: number | null; // participant's co-contribution; null = could not be worked out
  subsidyAmount: number;           // government-funded portion claimed = total - contribution
  total: number;
}

// What the server says a claim line should carry AT ITS SERVICE DATE (sah_recheck_claims): the cap in
// force that day, the contribution category that day (personal care is Clinical from 1 Oct 2026), the
// contribution the stored total should carry, and the first problem that stops it being claimable.
// The contribution rule lives only in SQL (_sah_line_quote); this file never re-derives it.
export interface SahServerCheck {
  priceCap: number | null;
  contributionCategory: string | null;
  expectedContribution: number | null;
  contributionMismatch: boolean;
  categoryMismatch: boolean;
  problem: string | null;
  // The claim as the server holds it now. A row whose figures differ was changed after this page loaded
  // it (another user repriced it, say): it is refused, so nothing is validated or exported from a stale copy.
  status: string | null;
  storedTotal: number | null;
  storedContribution: number | null;
  storedSubsidy: number | null;
}

// Plain-language text for each problem code _sah_line_quote / sah_recheck_claims return.
export const SAH_PROBLEM_MESSAGES: Record<string, string> = {
  no_service_date: "The line has no service date, so its contribution category cannot be worked out",
  no_unit_price: "The line has no unit price",
  no_price_cap: "No Support at Home price cap was in force for this service on the service date",
  service_type_needed: "Set this service's official service type in the price guide: its category changes on the service date for some service types (personal care became a Clinical support on 1 Oct 2026)",
  unknown_category: "The service's contribution category is unknown (set its service type in the price guide)",
  no_means_test_class: "The participant has no means-test class recorded, so their contribution cannot be worked out",
  no_contribution_rate: "No contribution rate is loaded for the participant's means-test class and this category on the service date",
  category_changes_within_dates: "The service dates cross a change in this service's category, cap or contribution rate (e.g. personal care on 1 Oct 2026): split the line",
  over_cap: "The unit price is above the Support at Home price cap in force on the service date",
  total_mismatch: "The total is not the quantity times the unit price",
};
export function sahProblemMessage(code: string): string {
  return SAH_PROBLEM_MESSAGES[code] ?? `Cannot be claimed (${code})`;
}

// One row of sah_recheck_claims, as PostgREST returns it.
export interface SahRecheckRow {
  claim_id: string;
  status: string | null;
  service_date: string | null;
  contribution_category: string | null;
  stored_category?: string | null;
  price_cap: number | string | null;
  total?: number | string | null;
  stored_contribution: number | string | null;
  stored_subsidy?: number | string | null;
  expected_contribution: number | string | null;
  contribution_mismatch: boolean | null;
  category_mismatch?: boolean | null;
  problem: string | null;
}

const numOrNull = (v: unknown): number | null => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

export function sahCheckFromRecheck(r: SahRecheckRow): SahServerCheck {
  return {
    priceCap: numOrNull(r.price_cap),
    contributionCategory: r.contribution_category ?? null,
    expectedContribution: numOrNull(r.expected_contribution),
    contributionMismatch: r.contribution_mismatch === true,
    categoryMismatch: r.category_mismatch === true,
    problem: r.problem ?? null,
    status: r.status ?? null,
    storedTotal: numOrNull(r.total),
    storedContribution: numOrNull(r.stored_contribution),
    storedSubsidy: numOrNull(r.stored_subsidy),
  };
}

/** Claims already sent (exported / submitted / paid) whose participant contribution differs from what
 *  the rules on their service date give: how many charged too much, and by how much in total; how many
 *  charged too little. A sent claim cannot be repriced here: it needs an adjustment with Services
 *  Australia and, when overcharged, a refund to the participant. */
export function summariseSentContributionErrors(rows: SahRecheckRow[]): {
  overchargedCount: number; overchargedTotal: number; underchargedCount: number; uncheckedCount: number;
} {
  let overchargedCount = 0, overchargedTotal = 0, underchargedCount = 0, uncheckedCount = 0;
  for (const r of rows) {
    if (!["exported", "submitted", "paid"].includes(String(r.status))) continue;
    // A sent claim the server cannot check (e.g. its price has no service type, so personal care after
    // 1 Oct 2026 cannot be told apart) is counted, never silently passed.
    if (r.problem && r.expected_contribution == null) { uncheckedCount++; continue; }
    if (r.contribution_mismatch !== true) continue;
    const stored = numOrNull(r.stored_contribution) ?? 0;
    const expected = numOrNull(r.expected_contribution);
    if (expected == null) continue;
    const diff = money(stored - expected);
    if (diff > 0) { overchargedCount++; overchargedTotal = money(overchargedTotal + diff); }
    else if (diff < 0) underchargedCount++;
  }
  return { overchargedCount, overchargedTotal, underchargedCount, uncheckedCount };
}

// The cap problem is reported by the cap check; every other problem the server returns (including any code
// this file does not know yet) refuses the line.
const CAP_PROBLEM = "no_price_cap";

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
 *  rows silently — the caller surfaces per-row errors for correction.
 *  With `check` (the server's view at the SERVICE DATE), the cap is the one in force that day, not
 *  today's, and the participant contribution must be what that day's rules give. */
export function validateSahClaimRow(row: SahClaimRow, caps: SahCapMap, index = 0, check?: SahServerCheck): RowValidationResult {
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
  if (row.participantContribution == null) {
    errors.push({ field: "ParticipantContribution", message: "could not be worked out for this participant and service date" });
  } else if (Number(row.participantContribution) < 0) {
    errors.push({ field: "ParticipantContribution", message: "cannot be negative" });
  }

  // FAIL-CLOSED price-cap check: the service MUST have a loaded SaH cap, and the unit price must not
  // exceed it. No loaded cap → invalid (we never assume a price). The server's check gives the cap in
  // force on the service date; without it, the caller's (current) cap map is used.
  const priceCap = check ? check.priceCap : caps.get(String(row.serviceCode || "").trim().toLowerCase())?.priceCap ?? null;
  if (priceCap == null) {
    errors.push({ field: "ServiceCode", message: check
      ? `No Support at Home price cap in force for service "${row.serviceCode}" on the service date`
      : `No Support at Home price cap loaded for service "${row.serviceCode}"` });
  } else if (Number(row.unitPrice) > priceCap + 0.005) {
    errors.push({ field: "UnitPrice", message: `UnitPrice $${money(row.unitPrice)} exceeds the SaH cap $${money(priceCap)}` });
  }

  // The contribution the rules on the SERVICE DATE give (server-derived; e.g. none for personal care
  // delivered from 1 Oct 2026). A line the server cannot price is refused, never claimed at 0.
  if (check) {
    const cents = (n: number | null | undefined) => (n == null ? null : Math.round(Number(n) * 100));
    // Total and subsidy read as 0 when absent on either side (a row with no contribution is refused below
    // anyway); the contribution must match exactly, null included.
    if (cents(check.storedTotal ?? 0) !== cents(row.total ?? 0)
        || cents(check.storedContribution) !== cents(row.participantContribution)
        || cents(check.storedSubsidy ?? 0) !== cents(row.subsidyAmount ?? 0)) {
      errors.push({ field: "batch", message: "This claim changed since the page loaded: reload and check it again" });
    }
    if (check.problem && check.problem !== CAP_PROBLEM) {
      errors.push({ field: "ParticipantContribution", message: sahProblemMessage(check.problem) });
    } else if (check.contributionMismatch && check.expectedContribution != null) {
      const cat = check.contributionCategory ? ` (${check.contributionCategory.replace(/_/g, " ")} on the service date)` : "";
      errors.push({ field: "ParticipantContribution", message: `ParticipantContribution should be $${money(check.expectedContribution)}${cat}` });
    }
    if (!check.problem && check.categoryMismatch && check.contributionCategory) {
      errors.push({ field: "ServiceCategory", message: `ServiceCategory should be ${check.contributionCategory.replace(/_/g, " ")} on the service date` });
    }
  }

  // Internal consistency: subsidy claimed = total - participant contribution.
  const expectedSubsidy = money(Number(row.total) - Number(row.participantContribution || 0));
  if (Math.abs(expectedSubsidy - money(Number(row.subsidyAmount))) > 0.01) {
    errors.push({ field: "SubsidyClaimed", message: `SubsidyClaimed should equal Total − ParticipantContribution ($${expectedSubsidy})` });
  }

  return { index, claimReference: row.claimReference, valid: errors.length === 0, errors };
}

/** `checks[i]` is the server's service-date view of `rows[i]`. When `checks` is given, a row with no
 *  check is refused (fail-closed: the server did not vouch for it). */
export function validateBatch(rows: SahClaimRow[], caps: SahCapMap, checks?: Array<SahServerCheck | undefined>): {
  results: RowValidationResult[]; validCount: number; invalidCount: number;
} {
  if (rows.length > MAX_BULK_ROWS) {
    return { results: [{ index: -1, claimReference: "", valid: false, errors: [{ field: "batch", message: `Batch exceeds ${MAX_BULK_ROWS} rows` }] }], validCount: 0, invalidCount: rows.length };
  }
  const results = rows.map((r, i) => {
    if (checks && !checks[i]) {
      return { index: i, claimReference: r.claimReference, valid: false,
        errors: [{ field: "batch", message: "Could not be checked against the rules on its service date" }] };
    }
    return validateSahClaimRow(r, caps, i, checks?.[i]);
  });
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
    money(r.unitPrice), r.participantContribution == null ? "" : money(r.participantContribution), money(r.subsidyAmount), money(r.total),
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

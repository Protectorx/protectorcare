/**
 * Segment-aware label + config layer. ONE typed place that says, per care segment,
 * what things are called, where a shift's billing item comes from, and who the
 * claim goes to. Pure: no React, no Supabase — callers build queries from the
 * descriptors and pass rows back in.
 *
 * Why this exists (QA "NDIS bleed"): NDIS terminology and NDIS data sources were
 * rendered on aged-care surfaces. The dangerous case was the Create Shift form
 * loading `ndis_price_guide` for every client, so an aged-care shift could carry
 * an NDIS support item into a Services Australia claim.
 *
 * Segments in scope: 'ndis' and 'aged_care' (Support at Home / legacy HCP).
 *
 * Schema facts this layer encodes (verified against supabase/migrations):
 *   clients.segment            text NOT NULL DEFAULT 'ndis'
 *   care_plans.segment         text NOT NULL DEFAULT 'ndis'   (+ plan_type, same default)
 *   client_shifts.segment      text NOT NULL DEFAULT 'ndis'
 *   client_shifts.ndis_support_item_number   text  — NDIS item (drives ndis_claims drafting)
 *   client_shifts.service_type               text  — aged care: matched to sah_price_guide
 *                                                    service_code/service_category by
 *                                                    src/lib/automations/agedcare-rate-resolver.ts
 *   ndis_price_guide(support_item_number, support_item_name, price_national, unit, registration_group)
 *   sah_price_guide(service_code, service_name, service_category, price_cap, unit,
 *                   effective_from, effective_to, is_active, review_status)   [tenant-scoped]
 *   hcp_price_guide            legacy (pre 2025-11-01) level-based table — fallback only in the
 *                              rate resolver, never a roster-time pick list.
 */

export type Segment = "ndis" | "aged_care";

export const SEGMENTS: readonly Segment[] = ["ndis", "aged_care"] as const;

export const DEFAULT_SEGMENT: Segment = "ndis";

/** Raw spellings that mean 'aged_care' across the schema + AI extraction outputs
 *  (mirrors the CASE in migration 20260811110000_phase0_shift_engagement_binding). */
const AGED_CARE_ALIASES = new Set([
  "aged_care", "agedcare", "aged-care", "aged care", "hcp", "sah", "support_at_home", "support-at-home", "support at home",
]);
const NDIS_ALIASES = new Set(["ndis"]);

/** Strict normaliser: returns null when the value is not a known NDIS / aged-care spelling. */
export function normalizeSegment(raw: unknown): Segment | null {
  if (typeof raw !== "string") return null;
  const v = raw.trim().toLowerCase();
  if (!v) return null;
  if (NDIS_ALIASES.has(v)) return "ndis";
  if (AGED_CARE_ALIASES.has(v)) return "aged_care";
  return null;
}

export function isSegment(v: unknown): v is Segment {
  return v === "ndis" || v === "aged_care";
}

/** The shapes the codebase actually carries a segment on. */
export interface SegmentBearer {
  segment?: string | null;
  /** care_plans.plan_type — consulted when `segment` is absent (coalesce(cp.segment, cp.plan_type)). */
  plan_type?: string | null;
}

/**
 * Resolve the segment of a client / care plan / shift row (or a bare string).
 * Order: `segment` → `plan_type` → `fallback`. The fallback mirrors the DB default
 * ('ndis') so an untouched row resolves exactly as the database would file it.
 */
/** The programme a care plan type files a client and their shifts under: an aged care plan type ('hcp', 'sah', any
 *  aged care spelling) is aged care; NDIS and private plans are 'ndis', the column default (C17C). */
export function planTypeSegment(planType: string | null | undefined): Segment {
  return normalizeSegment(planType) === "aged_care" ? "aged_care" : "ndis";
}

export function segmentOf(
  input: SegmentBearer | string | null | undefined,
  fallback: Segment = DEFAULT_SEGMENT,
): Segment {
  if (input == null) return fallback;
  if (typeof input === "string") return normalizeSegment(input) ?? fallback;
  return normalizeSegment(input.segment) ?? normalizeSegment(input.plan_type) ?? fallback;
}

// ── (a) Terminology ──────────────────────────────────────────────────────────

export interface SegmentTerminology {
  /** Short scheme name for headings / badges. */
  segmentName: string;
  /** The funding program the segment runs on. */
  program: string;
  /** The person receiving care (lower-case, singular / plural, and Title-case). */
  person: string;
  personPlural: string;
  personTitle: string;
  /** Their scheme identifier. */
  identifier: string;
  identifierShort: string;
  /** The funded instrument and its money. */
  plan: string;
  planTitle: string;
  budget: string;
  /** What a shift bills against. */
  billingItem: string;
  billingItemTitle: string;
  billingItemCode: string;
  /** The published price list the billing item comes from. */
  priceList: string;
  /** Who administers the person's funds / care. */
  fundingManager: string;
  fundingManagerTitle: string;
  coordinator: string;
  coordinatorTitle: string;
  /** Who ultimately pays. */
  funder: string;
}

const TERMINOLOGY: Record<Segment, SegmentTerminology> = {
  ndis: {
    segmentName: "NDIS",
    program: "NDIS",
    person: "participant",
    personPlural: "participants",
    personTitle: "Participant",
    identifier: "NDIS number",
    identifierShort: "NDIS #",
    plan: "plan",
    planTitle: "Plan",
    budget: "plan budget",
    billingItem: "support item",
    billingItemTitle: "Support Item",
    billingItemCode: "support item number",
    priceList: "NDIS Price Guide",
    fundingManager: "plan manager",
    fundingManagerTitle: "Plan Manager",
    coordinator: "support coordinator",
    coordinatorTitle: "Support Coordinator",
    funder: "NDIA",
  },
  aged_care: {
    segmentName: "Aged Care",
    program: "Support at Home",
    person: "care recipient",
    personPlural: "care recipients",
    personTitle: "Care Recipient",
    identifier: "My Aged Care ID",
    identifierShort: "MAC ID",
    plan: "package",
    planTitle: "Package",
    budget: "package budget",
    billingItem: "service type",
    billingItemTitle: "Service Type",
    billingItemCode: "service code",
    priceList: "Support at Home price caps",
    fundingManager: "care manager",
    fundingManagerTitle: "Care Manager",
    coordinator: "care partner",
    coordinatorTitle: "Care Partner",
    funder: "Services Australia",
  },
};

export function terminologyFor(segment: Segment): SegmentTerminology {
  return TERMINOLOGY[segment];
}

// ── (b) Billing-item source for shifts ───────────────────────────────────────

export interface BillingItemSource {
  segment: Segment;
  /** Price table the pick list is loaded from. */
  table: "ndis_price_guide" | "sah_price_guide";
  /** Column that identifies an item (what gets persisted on the shift). */
  idColumn: "support_item_number" | "service_code";
  nameColumn: "support_item_name" | "service_name";
  priceColumn: "price_national" | "price_cap";
  unitColumn: "unit";
  categoryColumn: "registration_group" | "service_category";
  /** Ready-made PostgREST select list for the pick list. */
  selectColumns: string;
  /** Column on client_shifts that the chosen item id is written to. */
  shiftColumn: "ndis_support_item_number" | "service_type";
  /** The OTHER segment's shift column — must be null on this segment's shifts. */
  forbiddenShiftColumn: "ndis_support_item_number" | "service_type";
  /** Query filters the pick list needs (RLS also applies; these mirror the money chain). */
  filters: {
    tenantScoped: boolean;
    activeFlagColumn: "is_active" | null;
    effectiveFromColumn: "effective_from" | null;
    effectiveToColumn: "effective_to" | null;
  };
  defaultUnit: string;
  /** UI copy. */
  label: string;
  placeholder: string;
  emptyMessage: string;
}

const BILLING_SOURCES: Record<Segment, BillingItemSource> = {
  ndis: {
    segment: "ndis",
    table: "ndis_price_guide",
    idColumn: "support_item_number",
    nameColumn: "support_item_name",
    priceColumn: "price_national",
    unitColumn: "unit",
    categoryColumn: "registration_group",
    selectColumns: "support_item_number, support_item_name, price_national, unit, registration_group",
    shiftColumn: "ndis_support_item_number",
    forbiddenShiftColumn: "service_type",
    filters: { tenantScoped: false, activeFlagColumn: null, effectiveFromColumn: null, effectiveToColumn: null },
    defaultUnit: "Hour",
    label: "NDIS Support Item (for billing)",
    placeholder: "Select support item...",
    emptyMessage: "No NDIS support items loaded — load the NDIS Price Guide first.",
  },
  aged_care: {
    segment: "aged_care",
    table: "sah_price_guide",
    idColumn: "service_code",
    nameColumn: "service_name",
    priceColumn: "price_cap",
    unitColumn: "unit",
    categoryColumn: "service_category",
    selectColumns: "service_code, service_name, price_cap, unit, service_category",
    shiftColumn: "service_type",
    forbiddenShiftColumn: "ndis_support_item_number",
    // Matches resolveAgedCareRate: tenant-scoped, active, effective on the day.
    filters: { tenantScoped: true, activeFlagColumn: "is_active", effectiveFromColumn: "effective_from", effectiveToColumn: "effective_to" },
    defaultUnit: "Hour",
    label: "Support at Home service (for billing)",
    placeholder: "Select service...",
    emptyMessage: "No Support at Home services loaded — load the SaH price caps under Price Guide first.",
  },
};

export function billingItemSourceFor(segment: Segment): BillingItemSource {
  return BILLING_SOURCES[segment];
}

/** Uniform pick-list item regardless of which price table it came from. */
export interface BillingItem {
  id: string;
  name: string;
  price: number;
  unit: string;
  category: string | null;
}

/** Map a raw price-table row (per `selectColumns`) to a uniform BillingItem. */
export function toBillingItem(segment: Segment, row: Record<string, unknown> | null | undefined): BillingItem | null {
  if (!row) return null;
  const src = BILLING_SOURCES[segment];
  const id = row[src.idColumn];
  if (typeof id !== "string" || !id.trim()) return null;
  const price = Number(row[src.priceColumn]);
  const unit = row[src.unitColumn];
  const category = row[src.categoryColumn];
  return {
    id: id.trim(),
    name: String(row[src.nameColumn] ?? ""),
    price: Number.isFinite(price) ? price : 0,
    unit: typeof unit === "string" && unit.trim() ? unit : src.defaultUnit,
    category: typeof category === "string" && category.trim() ? category : null,
  };
}

/** NDIS support item numbers: `01_002_0107_1_1` (category_seq_group_x_y). */
export const NDIS_ITEM_NUMBER_RE = /^\d{2}_\d{3}_\d{4}_\d_\d$/;

export function looksLikeNdisItemNumber(id: string | null | undefined): boolean {
  return NDIS_ITEM_NUMBER_RE.test((id ?? "").trim());
}

/** Column patch for client_shifts that pins a shift to exactly one segment's billing item. */
export interface ShiftBillingPatch {
  segment: Segment;
  ndis_support_item_number: string | null;
  service_type: string | null;
  unit_price: number;
}

export type ShiftBillingResolution =
  | { ok: true; patch: ShiftBillingPatch; item: BillingItem | null }
  | { ok: false; reason: "item_not_in_segment_source" | "cross_segment_item" | "segment_mismatch"; message: string };

/**
 * Resolve the billing columns for a new shift and refuse cross-segment contamination.
 *
 * Rules (both directions):
 *   - the chosen id must exist in THIS segment's loaded pick list;
 *   - an aged-care shift can never carry something shaped like an NDIS item number;
 *   - the other segment's shift column is explicitly nulled in the patch.
 * No item chosen → allowed (unpriced shift, unit_price 0) — matches today's behaviour.
 */
export function resolveShiftBilling(opts: {
  segment: Segment;
  itemId: string | null | undefined;
  items: readonly BillingItem[];
  /** The segment the surface is operating in, if it has one — must agree with the client's. */
  viewSegment?: Segment | null;
}): ShiftBillingResolution {
  const { segment, items } = opts;
  const t = TERMINOLOGY[segment];
  if (opts.viewSegment && opts.viewSegment !== segment) {
    const other = TERMINOLOGY[opts.viewSegment];
    return {
      ok: false,
      reason: "segment_mismatch",
      message: `This ${t.person} is filed under ${t.segmentName}, but you are rostering in the ${other.segmentName} view. Switch to the ${t.segmentName} view (or correct the ${t.person}'s segment) before creating the shift.`,
    };
  }
  const id = (opts.itemId ?? "").trim();
  const empty: ShiftBillingPatch = { segment, ndis_support_item_number: null, service_type: null, unit_price: 0 };
  if (!id) return { ok: true, patch: empty, item: null };

  if (segment === "aged_care" && looksLikeNdisItemNumber(id)) {
    return {
      ok: false,
      reason: "cross_segment_item",
      message: `"${id}" is an NDIS support item. An ${t.segmentName} shift must bill a ${t.program} ${t.billingItem} — it cannot be claimed from the ${TERMINOLOGY.ndis.funder}.`,
    };
  }
  const item = items.find((i) => i.id === id) ?? null;
  if (!item) {
    return {
      ok: false,
      reason: "item_not_in_segment_source",
      message: `"${id}" is not in the ${t.priceList}. Pick a ${t.billingItem} from the ${t.segmentName} list.`,
    };
  }
  const patch: ShiftBillingPatch =
    segment === "ndis"
      ? { segment, ndis_support_item_number: item.id, service_type: null, unit_price: item.price }
      : { segment, ndis_support_item_number: null, service_type: item.id, unit_price: item.price };
  return { ok: true, patch, item };
}

/** The billing-item code to DISPLAY for a persisted shift row, whichever segment it is. */
export function shiftBillingCode(row: {
  segment?: string | null;
  ndis_support_item_number?: string | null;
  service_type?: string | null;
}): string | null {
  const seg = segmentOf(row);
  const v = seg === "aged_care" ? row.service_type : row.ndis_support_item_number;
  return v && String(v).trim() ? String(v) : null;
}

// ── (c) Claim route ──────────────────────────────────────────────────────────

export interface ClaimRoute {
  segment: Segment;
  funder: string;
  /** Short label for badges / column cells. */
  routeLabel: string;
  /** One-line explanation for tooltips / help text. */
  detail: string;
  /** Invoice-number prefix used by bill_completed_shift (migration 20260808150000). */
  invoicePrefix: "NDIS" | "SAH";
}

const CLAIM_ROUTES: Record<Segment, ClaimRoute> = {
  ndis: {
    segment: "ndis",
    funder: "NDIA",
    routeLabel: "NDIA / plan manager",
    detail: "Agency-managed supports are bulk-claimed from the NDIA; plan-managed supports are invoiced to the participant's plan manager; self-managed supports are invoiced to the participant.",
    invoicePrefix: "NDIS",
  },
  aged_care: {
    segment: "aged_care",
    funder: "Services Australia",
    routeLabel: "Services Australia",
    detail: "Support at Home services are claimed per invoice through the Aged Care Provider Portal; the claim is held for Services Australia delegate approval, then becomes payable. The care recipient's contribution is invoiced to them.",
    invoicePrefix: "SAH",
  },
};

export function claimRouteFor(segment: Segment): ClaimRoute {
  return CLAIM_ROUTES[segment];
}

// ── Convenience bundle ───────────────────────────────────────────────────────

export interface SegmentConfig {
  segment: Segment;
  t: SegmentTerminology;
  billing: BillingItemSource;
  claim: ClaimRoute;
}

export function segmentConfig(segment: Segment): SegmentConfig {
  return { segment, t: TERMINOLOGY[segment], billing: BILLING_SOURCES[segment], claim: CLAIM_ROUTES[segment] };
}

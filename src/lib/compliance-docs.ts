// Canonical compliance documents tracked for care workers (esp. subcontractor/umbrella
// workers). Recorded in public.document_compliance; when a doc is marked blocks_shifts and is
// expired/missing, the allocation engine hard-blocks rostering (see worker-allocation-engine)
// and the contractor oversight dashboard flags it.
//
// The role templates + gap detection below are the NDIS Worker Compliance Hub engine: given a
// worker's role (employees.position) and whether they're a subcontractor, compute exactly which
// documents they need and which are missing / expired / expiring.
//
// REGULATORY NOTE: the per-role required-doc sets are DEFAULTS, seeded per SEGMENT from common
// practice. The precise mandatory set is a policy/regulatory decision — treat these as
// tenant-configurable starting points and confirm against the current NDIS Practice Standards
// (NDIS) or the Aged Care Quality Standards (aged care) before relying on them.
//
// SEGMENT NOTE (2026-09): an NDIS Worker Screening Check is an NDIS requirement. Under the Aged
// Care Quality and Safety Commission an aged-care worker needs a National Police Certificate — an
// NDIS Worker Screening clearance is ACCEPTED in its place. So aged-care role defaults require
// `police_check` (not `worker_screening`), and a held `worker_screening` satisfies it. Doc CODES
// are unchanged; only the defaults, labels and the equivalence rule are segment-aware.

import type { Segment } from "@/lib/segment-config";

export interface ComplianceDocType {
  code: string;
  label: string;
  universal: boolean;
}

// ── Legacy export (kept for backward compat — OnboardingAssistant / agreement disclosures) ──
export const REQUIRED_COMPLIANCE_DOCS: ComplianceDocType[] = [
  { code: "worker_screening", label: "NDIS Worker Screening Check", universal: true },
  { code: "police_check", label: "National Police Check", universal: true },
  { code: "public_liability", label: "Public Liability insurance", universal: true },
  { code: "professional_indemnity", label: "Professional Indemnity insurance", universal: true },
  { code: "workcover", label: "WorkCover insurance", universal: true },
  { code: "cert_iii", label: "Certificate III (per participant needs)", universal: false },
  { code: "cert_iv", label: "Certificate IV (per participant needs)", universal: false },
  { code: "car_insurance", label: "Comprehensive car insurance (if transporting participants)", universal: false },
];

/** Human-readable checklist for onboarding prompts / disclosures. */
export function complianceChecklist(): string {
  return REQUIRED_COMPLIANCE_DOCS
    .map((d) => `- ${d.label}${d.universal ? "" : " — if applicable"}`)
    .join("\n");
}

// ── Full document-type catalog (the labels shown everywhere) ──
export const DOC_CATALOG: Record<string, string> = {
  worker_screening: "NDIS Worker Screening Check",
  police_check: "National Police Check",
  first_aid_cpr: "First Aid & CPR",
  manual_handling: "Manual Handling",
  working_with_children: "Working with Children Check",
  drivers_licence: "Driver's Licence",
  vaccination: "Vaccination status",
  ahpra_registration: "AHPRA registration",
  cert_iii: "Certificate III",
  cert_iv: "Certificate IV",
  car_insurance: "Comprehensive car insurance",
  public_liability: "Public Liability insurance",
  professional_indemnity: "Professional Indemnity insurance",
  workcover: "WorkCover insurance",
};

export const docLabel = (code: string): string => DOC_CATALOG[code] ?? code;

/** Per-segment label overrides. Only where the scheme genuinely names the thing differently. */
const SEGMENT_DOC_LABELS: Record<Segment, Record<string, string>> = {
  ndis: {},
  aged_care: {
    // Either evidence satisfies the aged-care requirement, so the label names both.
    police_check: "Police check or NDIS Worker Screening clearance",
    worker_screening: "NDIS Worker Screening clearance",
  },
};

/** The label for a doc code in a given segment. Defaults to the NDIS catalogue. */
export function docLabelFor(code: string, segment: Segment = "ndis"): string {
  return SEGMENT_DOC_LABELS[segment]?.[code] ?? docLabel(code);
}

/**
 * Doc codes that may stand in for a required code, per segment.
 * Aged care: an NDIS Worker Screening clearance is accepted in place of a police check.
 * NDIS: no substitutions — the NDIS Worker Screening Check is not optional.
 */
export const SEGMENT_DOC_ALTERNATIVES: Record<Segment, Record<string, string[]>> = {
  ndis: {},
  aged_care: { police_check: ["worker_screening"] },
};

export type RoleKey = "support_worker" | "coordinator" | "registered_nurse" | "team_leader" | "default";

// Per-role required documents — NDIS DEFAULTS (see REGULATORY NOTE above).
export const ROLE_TEMPLATES: Record<RoleKey, { label: string; required: string[] }> = {
  support_worker: {
    label: "Support Worker",
    required: ["worker_screening", "police_check", "first_aid_cpr", "manual_handling"],
  },
  coordinator: {
    label: "Support Coordinator",
    required: ["worker_screening", "police_check", "cert_iv"],
  },
  registered_nurse: {
    label: "Registered Nurse",
    required: ["worker_screening", "police_check", "ahpra_registration", "first_aid_cpr", "manual_handling"],
  },
  team_leader: {
    label: "Team Leader",
    required: ["worker_screening", "police_check", "first_aid_cpr", "cert_iv", "manual_handling"],
  },
  default: {
    label: "Worker",
    required: ["worker_screening", "police_check", "first_aid_cpr"],
  },
};

/**
 * Aged-care role defaults. Same roles, same doc codes — the NDIS Worker Screening Check is
 * dropped because the ACQSC requirement is a National Police Certificate (which an NDIS Worker
 * Screening clearance also satisfies; see SEGMENT_DOC_ALTERNATIVES). Requiring both made every
 * aged-care worker permanently non-compliant against a check their scheme never asks for.
 */
export const ROLE_TEMPLATES_AGED_CARE: Record<RoleKey, { label: string; required: string[] }> = {
  support_worker: {
    label: "Care Worker",
    required: ["police_check", "first_aid_cpr", "manual_handling"],
  },
  coordinator: {
    label: "Care Manager",
    required: ["police_check", "cert_iv"],
  },
  registered_nurse: {
    label: "Registered Nurse",
    required: ["police_check", "ahpra_registration", "first_aid_cpr", "manual_handling"],
  },
  team_leader: {
    label: "Team Leader",
    required: ["police_check", "first_aid_cpr", "cert_iv", "manual_handling"],
  },
  default: {
    label: "Worker",
    required: ["police_check", "first_aid_cpr"],
  },
};

export const ROLE_TEMPLATES_BY_SEGMENT: Record<Segment, Record<RoleKey, { label: string; required: string[] }>> = {
  ndis: ROLE_TEMPLATES,
  aged_care: ROLE_TEMPLATES_AGED_CARE,
};

// Subcontractor (umbrella) workers additionally carry these — PRTCAS's registration depends on it.
export const SUBCONTRACTOR_INSURANCES = ["public_liability", "professional_indemnity", "workcover"];

/** Per-tenant override map (tenants.role_compliance_templates): role key -> required doc codes. */
export type RoleRequiredOverrides = Partial<Record<RoleKey, string[]>>;

/**
 * Merge a tenant's overrides onto the code defaults. Only valid doc codes (in DOC_CATALOG) are
 * kept; an override array replaces that role's required set. Invalid input falls back to defaults.
 */
export function effectiveRoleTemplates(
  overrides?: RoleRequiredOverrides | null,
  segment: Segment = "ndis",
): Record<RoleKey, { label: string; required: string[] }> {
  const defaults = ROLE_TEMPLATES_BY_SEGMENT[segment] ?? ROLE_TEMPLATES;
  const out = {} as Record<RoleKey, { label: string; required: string[] }>;
  for (const key of Object.keys(defaults) as RoleKey[]) {
    const base = defaults[key];
    const ov = overrides?.[key];
    const required = Array.isArray(ov)
      ? [...new Set(ov.filter((c) => typeof c === "string" && c in DOC_CATALOG))]
      : base.required;
    out[key] = { label: base.label, required };
  }
  return out;
}

/** Map a free-text employees.position to a role template key. Unknown → 'default'. */
export function normalizeRole(position?: string | null): RoleKey {
  const p = (position ?? "").toLowerCase();
  if (!p) return "default";
  if (/(registered nurse|\brn\b|enrolled nurse|\ben\b|nurse)/.test(p)) return "registered_nurse";
  if (/(team lead|team leader|supervisor|senior support)/.test(p)) return "team_leader";
  if (/(coordinat|\bsc\b|planner|case manager)/.test(p)) return "coordinator";
  if (/(support worker|\bdsw\b|disability support|care worker|carer|personal care)/.test(p)) return "support_worker";
  return "default";
}

export interface WorkerComplianceContext {
  position?: string | null;
  isSubcontractor?: boolean;      // employees.provider_id is set
  transportsParticipants?: boolean; // needs drivers_licence + car_insurance
  worksWithChildren?: boolean;      // needs working_with_children
  /** Which scheme's defaults apply. Omitted → 'ndis' (the historical behaviour). */
  segment?: Segment;
}

/**
 * Compute the full set of required doc codes for a worker (role template + conditionals).
 * Pass the tenant's `role_compliance_templates` as `overrides` to use their edited requirements;
 * omit for the code defaults.
 */
export function requiredDocCodesForWorker(ctx: WorkerComplianceContext, overrides?: RoleRequiredOverrides | null): string[] {
  const templates = effectiveRoleTemplates(overrides, ctx.segment ?? "ndis");
  const role = templates[normalizeRole(ctx.position)] ?? templates.default;
  const codes = new Set<string>(role.required);
  if (ctx.isSubcontractor) SUBCONTRACTOR_INSURANCES.forEach((c) => codes.add(c));
  if (ctx.transportsParticipants) { codes.add("drivers_licence"); codes.add("car_insurance"); }
  if (ctx.worksWithChildren) codes.add("working_with_children");
  return [...codes];
}

/** awaiting_check: the worker uploaded it from the phone and no manager has ticked it off yet. */
export type DocState = "missing" | "awaiting_check" | "valid" | "expiring" | "expired";

export interface DocStatus {
  code: string;
  label: string;
  state: DocState;
  expiryDate: string | null;
  daysUntil: number | null;
  blocksShifts: boolean;
}

export interface WorkerComplianceResult {
  docs: DocStatus[];
  missing: number;
  expired: number;
  expiring: number;
  compliant: boolean; // nothing missing and nothing expired
}

interface UploadedDoc {
  document_type: string;
  expiry_date?: string | null;
  status?: string | null;
  blocks_shifts?: boolean | null;
}

/**
 * Reconcile a worker's required docs against what they've uploaded → per-doc status.
 * `expiringWithinDays` is the outermost reminder window (default 90 — the 90/60/30 escalation).
 */
export function workerComplianceStatus(
  requiredCodes: string[],
  uploaded: UploadedDoc[],
  opts: {
    todayISO?: string;
    expiringWithinDays?: number;
    /** Which scheme's substitutions apply (aged care accepts an NDIS Worker Screening
     *  clearance in place of a police check). Omitted → no substitutions. */
    segment?: Segment;
  } = {},
): WorkerComplianceResult {
  const today = opts.todayISO ? new Date(opts.todayISO) : new Date();
  today.setHours(0, 0, 0, 0);
  const window = opts.expiringWithinDays ?? 90;
  const alternatives = opts.segment ? SEGMENT_DOC_ALTERNATIVES[opts.segment] ?? {} : {};

  // Latest-expiry doc per type (a worker may have re-uploaded a renewed cert). A worker's phone upload
  // that no manager has checked yet ('pending_review') never stands in for a checked document; it
  // only shows as "awaiting check" when nothing checked is on file.
  const byType = new Map<string, UploadedDoc>();
  const pendingTypes = new Set<string>();
  for (const d of uploaded) {
    if (d.status === "pending_review") { pendingTypes.add(d.document_type); continue; }
    const prev = byType.get(d.document_type);
    if (!prev) { byType.set(d.document_type, d); continue; }
    const a = d.expiry_date ? Date.parse(d.expiry_date) : -Infinity;
    const b = prev.expiry_date ? Date.parse(prev.expiry_date) : -Infinity;
    if (a > b) byType.set(d.document_type, d);
  }

  const label = (code: string) => docLabelFor(code, opts.segment ?? "ndis");

  const docs: DocStatus[] = requiredCodes.map((code) => {
    // An accepted substitute counts only when the required doc itself is absent —
    // never to mask an expired primary with a stale alternative.
    const rec = byType.get(code)
      ?? (alternatives[code] ?? []).map((alt) => byType.get(alt)).find(Boolean);
    if (!rec) {
      const pending = pendingTypes.has(code) || (alternatives[code] ?? []).some((alt) => pendingTypes.has(alt));
      return { code, label: label(code), state: pending ? "awaiting_check" : "missing", expiryDate: null, daysUntil: null, blocksShifts: true };
    }
    const blocksShifts = rec.blocks_shifts !== false; // default to blocking unless explicitly false
    if (!rec.expiry_date) {
      // No expiry (e.g. a lifetime cert) — valid if present.
      return { code, label: label(code), state: "valid", expiryDate: null, daysUntil: null, blocksShifts };
    }
    const exp = new Date(rec.expiry_date);
    exp.setHours(0, 0, 0, 0);
    const daysUntil = Math.round((exp.getTime() - today.getTime()) / 86400000);
    const state: DocState = daysUntil < 0 ? "expired" : daysUntil <= window ? "expiring" : "valid";
    return { code, label: label(code), state, expiryDate: rec.expiry_date, daysUntil, blocksShifts };
  });

  // Awaiting a manager's check is still not on file as far as compliance goes.
  const missing = docs.filter((d) => d.state === "missing" || d.state === "awaiting_check").length;
  const expired = docs.filter((d) => d.state === "expired").length;
  const expiring = docs.filter((d) => d.state === "expiring").length;
  return { docs, missing, expired, expiring, compliant: missing === 0 && expired === 0 };
}

/** Which escalation bucket a days-until-expiry falls in (90/60/30/expired), or null if outside. */
export function reminderBucket(daysUntil: number): 90 | 60 | 30 | 0 | null {
  if (daysUntil < 0) return 0;       // expired
  if (daysUntil <= 30) return 30;
  if (daysUntil <= 60) return 60;
  if (daysUntil <= 90) return 90;
  return null;
}

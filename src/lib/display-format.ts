// Centralised display formatters — keep raw enums and ISO timestamps out of the UI.

export const SEGMENT_LABELS: Record<string, string> = {
  ndis: "NDIS",
  aged_care: "Aged Care",
  hcp: "HCP",
  childcare: "Early Learning",
  early_learning: "Early Learning",
};

export function formatSegment(value: string | null | undefined): string {
  if (!value) return "—";
  const key = String(value).toLowerCase();
  return SEGMENT_LABELS[key] ?? value.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

export const COMPLIANCE_STATUS_LABELS: Record<string, string> = {
  completed: "Compliant",
  pending: "Pending",
  failed: "Non-compliant",
  scheduled: "Scheduled",
};

export function formatComplianceStatus(value: string | null | undefined): string {
  if (!value) return "—";
  return COMPLIANCE_STATUS_LABELS[value] ?? value;
}

// Display the raw support-item code as-is. A human-readable name lookup belongs
// in an async data hook against ndis_price_guide at the call site — not in this
// synchronous formatter.
export function formatLineItemCode(code: string | null | undefined): string {
  if (!code) return "—";
  return code;
}

export function formatTime(value: string | Date | null | undefined): string {
  if (!value) return "—";
  const d = typeof value === "string" ? new Date(value) : value;
  if (isNaN(d.getTime())) return "—";
  return d.toLocaleTimeString("en-AU", { hour: "2-digit", minute: "2-digit", hour12: false });
}

export function formatDate(value: string | Date | null | undefined): string {
  if (!value) return "—";
  const d = typeof value === "string" ? new Date(value) : value;
  if (isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("en-AU", { day: "2-digit", month: "short", year: "numeric" });
}

export function formatDateTime(value: string | Date | null | undefined): string {
  if (!value) return "—";
  const d = typeof value === "string" ? new Date(value) : value;
  if (isNaN(d.getTime())) return "—";
  return `${formatDate(d)}, ${formatTime(d)}`;
}

export function formatTimeRange(start: string | Date, end: string | Date): string {
  return `${formatTime(start)} – ${formatTime(end)}`;
}

/**
 * Shorten a label to `max` characters, ending in an ellipsis. Used for chart axis labels, where
 * a long support-category name is clipped mid-word by the SVG gutter with no way to tell.
 * Always pair it with a `title`/tooltip carrying the full text.
 */
export function ellipsise(value: string | null | undefined, max: number): string {
  const raw = String(value ?? "");
  if (max <= 0) return "";
  if (raw.length <= max) return raw;
  return raw.slice(0, Math.max(1, max - 1)).trimEnd() + "…";
}

// ---------------------------------------------------------------------------
// humanise() — raw enum / internal value → something a coordinator can read.
//
// Database enums and internal jargon leak into the UI as `pending_review`,
// `restrictive_practice`, `needs_triage`. CSS `capitalize` doesn't fix them (it
// leaves the underscores and turns "ndis" into "Ndis"), so render through this.
// ---------------------------------------------------------------------------

/** Words that must stay upper-case wherever they appear in a humanised value. */
const HUMANISE_ACRONYMS = new Set([
  "ndis", "ndia", "sirs", "acqsc", "hcp", "sah", "sil", "sda", "sta", "dex", "qfr",
  "schads", "ccs", "emar", "abn", "gst", "tfn", "bsb", "rn", "ai", "id", "sms", "api", "url",
]);

/**
 * Curated labels for values whose plain de-underscored form is still wrong,
 * ambiguous, or internal jargon. Keys are the raw stored values (lower-case).
 */
export const HUMANISED_LABELS: Record<string, string> = {
  // Segments / programmes
  ndis: "NDIS",
  aged_care: "Aged care",
  early_learning: "Early learning",
  childcare: "Early learning",
  // Review / approval states
  pending_review: "Awaiting review",
  pending_approval: "Awaiting approval",
  awaiting_approval: "Awaiting approval",
  needs_triage: "Needs triage",
  manual_intervention: "Needs manual fix",
  in_progress: "In progress",
  on_hold: "On hold",
  followup: "Follow-up",
  follow_up: "Follow-up",
  not_applicable: "Not applicable",
  n_a: "Not applicable",
  // Entity types used by the approval engine
  care_plan: "Care plan",
  restrictive_practice: "Restrictive practice",
  // Incident taxonomy
  near_miss: "Near miss",
  property_damage: "Property damage",
  // Internal build jargon that reached user-facing copy
  tier_c_handoff: "Specialist clinic handoff",
  tier_c: "Specialist clinic",
};

/**
 * `"pending_review"` → `"Awaiting review"`, `"restrictive_practice"` → `"Restrictive practice"`,
 * `"ndis_plan_review"` → `"NDIS plan review"`, `"planStartDate"` → `"Plan start date"`.
 * Unknown values fall back to snake/camel → Sentence case; blank values render as an em dash.
 */
export function humanise(value: string | null | undefined, fallback = "—"): string {
  if (value === null || value === undefined) return fallback;
  const raw = String(value).trim();
  if (!raw) return fallback;

  const curated = HUMANISED_LABELS[raw.toLowerCase()];
  if (curated) return curated;

  const words = raw
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2") // camelCase → camel Case
    .replace(/[_\-.]+/g, " ")
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => (HUMANISE_ACRONYMS.has(w) ? w.toUpperCase() : w));

  const out = words.join(" ");
  return out ? out.charAt(0).toUpperCase() + out.slice(1) : fallback;
}

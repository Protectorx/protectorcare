/**
 * Clinical baseline vocabulary (spec §8.7).
 *
 * The source ranking here MIRRORS `clinical_source_rank()` in the database. The database is the
 * enforcement point — a care-plan extraction cannot overwrite a medical-summary value no matter what
 * the client sends — and these constants exist so the UI can explain WHY a value held. If the two
 * ever disagree the UI would mislead, so `src/test/clinical-precedence.test.ts` pins them together.
 */

export const CLINICAL_SOURCES = [
  { value: "manual", label: "entered by a person", rank: 4 },
  { value: "medical_summary", label: "the medical summary", rank: 3 },
  { value: "care_plan", label: "a care plan", rank: 2 },
  { value: "intake", label: "the intake form", rank: 1 },
] as const;

export const ALLERGY_SEVERITIES = [
  { value: "unknown", label: "Unknown", rank: 0 },
  { value: "mild", label: "Mild", rank: 1 },
  { value: "moderate", label: "Moderate", rank: 2 },
  { value: "severe", label: "Severe", rank: 3 },
  { value: "anaphylaxis", label: "Anaphylaxis", rank: 4 },
] as const;

export const CONDITION_STATUSES = [
  { value: "active", label: "Active" },
  { value: "suspected", label: "Self-reported" },
  { value: "in_remission", label: "In remission" },
  { value: "resolved", label: "Resolved" },
] as const;

export const EPOA_STATUSES = [
  { value: "none", label: "None" },
  { value: "financial", label: "Financial" },
  { value: "medical", label: "Medical" },
  { value: "both", label: "Financial and medical" },
  { value: "guardianship_order", label: "Guardianship order" },
  { value: "unknown", label: "Unknown" },
] as const;

export type ClinicalSource = (typeof CLINICAL_SOURCES)[number]["value"];

export interface Allergy {
  id: string;
  client_id: string;
  allergen: string;
  reaction: string | null;
  severity: string;
  source: string;
  verified_at: string | null;
  ended_at: string | null;
}

export interface Condition {
  id: string;
  client_id: string;
  condition: string;
  status: string;
  diagnosed_on: string | null;
  source: string;
  resolved_at: string | null;
}

export interface ClinicalConflict {
  id: string;
  client_id: string;
  field_path: string;
  held_value: string | null;
  held_source: string | null;
  proposed_value: string | null;
  proposed_source: string | null;
  detected_at: string;
  resolved_at: string | null;
}

export const sourceRank = (v: string | null | undefined): number =>
  CLINICAL_SOURCES.find((s) => s.value === v)?.rank ?? 0;

export const sourceLabel = (v: string | null | undefined): string =>
  CLINICAL_SOURCES.find((s) => s.value === v)?.label ?? (v ?? "an unknown source");

export const severityRank = (v: string | null | undefined): number =>
  ALLERGY_SEVERITIES.find((s) => s.value === v)?.rank ?? 0;

/**
 * Would `proposed` be allowed to overwrite `held`?
 *
 * Advisory only — the database decides. Used to explain the outcome before a write, so a reviewer
 * is not surprised when their care-plan extraction does not take effect.
 */
export const canOverwrite = (
  heldSource: string | null | undefined,
  proposedSource: string | null | undefined,
): boolean => sourceRank(proposedSource) >= sourceRank(heldSource);

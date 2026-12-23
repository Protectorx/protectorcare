/**
 * Client risk assessments: vocabulary, the risk matrix and the save payload.
 *
 * The database is the enforcement point (migration 20261223120000_client_risk_assessments.sql): it rates
 * hazards, checks every value and keeps approved versions fixed. These constants MIRROR its check lists and
 * risk_rating() so the screen can show a rating before saving; src/test/risk-assessment.test.ts pins the two
 * together.
 */

export const LIKELIHOODS = [
  { value: 1, label: "Rare" },
  { value: 2, label: "Unlikely" },
  { value: 3, label: "Possible" },
  { value: 4, label: "Likely" },
  { value: 5, label: "Almost certain" },
] as const;

export const CONSEQUENCES = [
  { value: 1, label: "Insignificant" },
  { value: 2, label: "Minor" },
  { value: 3, label: "Moderate" },
  { value: 4, label: "Major" },
  { value: 5, label: "Catastrophic" },
] as const;

export const RATINGS = ["low", "medium", "high", "extreme"] as const;
export type RiskRating = (typeof RATINGS)[number];

export const RATING_LABEL: Record<RiskRating, string> = {
  low: "Low",
  medium: "Medium",
  high: "High",
  extreme: "Extreme",
};

/** Tailwind classes for a rating badge (colour is never the only cue: the label is always shown). */
export const RATING_CLASS: Record<RiskRating, string> = {
  low: "bg-emerald-100 text-emerald-900 border-emerald-300",
  medium: "bg-amber-100 text-amber-900 border-amber-300",
  high: "bg-orange-200 text-orange-950 border-orange-400",
  extreme: "bg-red-200 text-red-950 border-red-400",
};

export const ASSESSMENT_TYPES = [
  { value: "general", label: "General" },
  { value: "falls", label: "Falls" },
  { value: "home_environment", label: "Home environment" },
  { value: "behaviour", label: "Behaviour" },
  { value: "manual_handling", label: "Manual handling" },
  { value: "medical", label: "Medical" },
  { value: "medication", label: "Medication" },
  { value: "community_access", label: "Community access" },
  { value: "transport", label: "Transport" },
  { value: "mealtime", label: "Mealtime" },
  { value: "other", label: "Other" },
] as const;

export const HAZARD_CATEGORIES = [
  { value: "falls", label: "Falls" },
  { value: "behaviour", label: "Behaviour" },
  { value: "medical", label: "Medical" },
  { value: "medication", label: "Medication" },
  { value: "environment", label: "Environment" },
  { value: "manual_handling", label: "Manual handling" },
  { value: "community", label: "Community" },
  { value: "transport", label: "Transport" },
  { value: "mealtime", label: "Mealtime" },
  { value: "infection", label: "Infection" },
  { value: "self_harm", label: "Self-harm" },
  { value: "abuse_neglect", label: "Abuse or neglect" },
  { value: "other", label: "Other" },
] as const;

export const AT_RISK = [
  { value: "client", label: "Client" },
  { value: "worker", label: "Worker" },
  { value: "others", label: "Others" },
] as const;

/** Reasons a review can be started (the initial version's reason is "initial"). */
export const REVIEW_REASONS = [
  { value: "scheduled", label: "Scheduled review" },
  { value: "incident", label: "After an incident" },
  { value: "change_in_needs", label: "Change in needs" },
  { value: "new_hazard", label: "New hazard identified" },
  { value: "other", label: "Other" },
] as const;

export const ALL_REVIEW_REASONS = [{ value: "initial", label: "First assessment" }, ...REVIEW_REASONS] as const;

export const STATUS_LABEL: Record<string, string> = {
  draft: "Draft",
  approved: "Current",
  superseded: "Superseded",
  archived: "Archived",
};

/** Alerts start this many days before a review is due (run_risk_assessment_review_cycle). */
export const DUE_SOON_DAYS = 14;
export const MAX_HAZARDS = 60;

export interface RiskAssessment {
  id: string;
  tenant_id: string;
  client_id: string;
  series_id: string;
  version: number;
  supersedes_id: string | null;
  title: string;
  assessment_type: string;
  status: "draft" | "approved" | "superseded" | "archived";
  review_reason: string;
  review_note: string | null;
  summary: string | null;
  review_interval_months: number;
  assessed_on: string;
  overall_rating: RiskRating | null;
  next_review_due: string | null;
  created_by: string | null;
  approved_by: string | null;
  approved_at: string | null;
  archived_at: string | null;
  archive_reason: string | null;
  created_at: string;
}

export interface RiskHazard {
  id: string;
  assessment_id: string;
  position: number;
  hazard: string;
  category: string;
  at_risk: string[];
  likelihood: number;
  consequence: number;
  controls: string | null;
  residual_likelihood: number;
  residual_consequence: number;
  responsible: string | null;
  inherent_score: number;
  residual_score: number;
  residual_rating: RiskRating;
}

/** A hazard as the editor holds it. */
export interface HazardDraft {
  hazard: string;
  category: string;
  at_risk: string[];
  likelihood: number;
  consequence: number;
  controls: string;
  residual_likelihood: number;
  residual_consequence: number;
  responsible: string;
}

export const emptyHazard = (): HazardDraft => ({
  hazard: "",
  category: "other",
  at_risk: ["client"],
  likelihood: 3,
  consequence: 3,
  controls: "",
  residual_likelihood: 2,
  residual_consequence: 3,
  responsible: "",
});

export const hazardToDraft = (h: RiskHazard): HazardDraft => ({
  hazard: h.hazard,
  category: h.category,
  at_risk: h.at_risk,
  likelihood: h.likelihood,
  consequence: h.consequence,
  controls: h.controls ?? "",
  residual_likelihood: h.residual_likelihood,
  residual_consequence: h.residual_consequence,
  responsible: h.responsible ?? "",
});

/** The default 5 x 5 matrix, as risk_rating() in the database: 1-4 low, 5-9 medium, 10-16 high, 20-25 extreme. */
export function riskRating(score: number): RiskRating | null {
  if (!Number.isInteger(score) || score < 1 || score > 25) return null;
  if (score <= 4) return "low";
  if (score <= 9) return "medium";
  if (score <= 16) return "high";
  return "extreme";
}

export const ratingRank = (r: RiskRating | null | undefined): number => (r ? RATINGS.indexOf(r) + 1 : 0);

/** The worst residual rating among the hazards (what approval stores as the overall rating). */
export function overallRating(hazards: Pick<HazardDraft, "residual_likelihood" | "residual_consequence">[]): RiskRating | null {
  let worst: RiskRating | null = null;
  for (const h of hazards) {
    const r = riskRating(h.residual_likelihood * h.residual_consequence);
    if (ratingRank(r) > ratingRank(worst)) worst = r;
  }
  return worst;
}

const inRange = (n: number) => Number.isInteger(n) && n >= 1 && n <= 5;

/** What the database would refuse about one hazard, as sentences (empty when it would save). */
export function hazardProblems(h: HazardDraft): string[] {
  const out: string[] = [];
  if (!h.hazard.trim()) out.push("Describe the hazard.");
  if (h.hazard.trim().length > 500) out.push("Keep the hazard under 500 characters.");
  if (![h.likelihood, h.consequence, h.residual_likelihood, h.residual_consequence].every(inRange)) {
    out.push("Likelihood and consequence are each 1 to 5.");
  } else if (h.residual_likelihood * h.residual_consequence > h.likelihood * h.consequence) {
    out.push("The risk after controls cannot be higher than before.");
  }
  if (h.at_risk.length === 0) out.push("Say who is at risk.");
  return out;
}

/** The _hazards argument of risk_assessment_save_draft. */
export function hazardsPayload(hazards: HazardDraft[]) {
  return hazards.map((h) => ({
    hazard: h.hazard.trim(),
    category: h.category,
    at_risk: h.at_risk,
    likelihood: h.likelihood,
    consequence: h.consequence,
    controls: h.controls.trim() || null,
    residual_likelihood: h.residual_likelihood,
    residual_consequence: h.residual_consequence,
    responsible: h.responsible.trim() || null,
  }));
}

/** YYYY-MM-DD plus whole days, in UTC calendar arithmetic. */
export function addDays(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** The default next review: the assessment date plus the interval, as the database computes it (end-of-month clamps). */
export function defaultReviewDue(assessedOn: string, months: number): string {
  const [y, m, d] = assessedOn.split("-").map(Number);
  const target = new Date(Date.UTC(y, m - 1 + months, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(d, lastDay));
  return target.toISOString().slice(0, 10);
}

export type ReviewState = "overdue" | "due_soon" | "ok" | "none";

/** Where a current assessment's review stands on `today` (YYYY-MM-DD). */
export function reviewState(nextDue: string | null, today: string): ReviewState {
  if (!nextDue) return "none";
  if (nextDue < today) return "overdue";
  if (nextDue <= addDays(today, DUE_SOON_DAYS)) return "due_soon";
  return "ok";
}

export const labelOf = (list: readonly { value: string | number; label: string }[], v: string | number | null | undefined) =>
  list.find((x) => x.value === v)?.label ?? (v == null ? "" : String(v));

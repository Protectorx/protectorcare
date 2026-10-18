// Payroll → Award Cutover: the pure decisions behind the screen (E2E #15).
//
// Every active worker (not in a PRTCAS subcontractor space, not deleted) gets a PROVISIONAL
// classification row automatically (DB trigger, 20261019101000). A row copies the level / pay point /
// employment type the employee record holds and leaves everything else EMPTY — the award stream is
// never on the employee record, and a level is never invented. A tenant admin fills the gaps and
// confirms; payroll uses confirmed rows only.
import type { RateReadiness } from "@/lib/schads-engine";

export interface ClassificationFields {
  stream: string | null;
  classification_level: number | null;
  pay_point: number | null;
  employment_type: string | null;
}

/** What still has to be set before the row can be confirmed, in plain words (empty = complete). */
export function mappingMissingFields(m: ClassificationFields): string[] {
  const missing: string[] = [];
  if (!m.stream) missing.push("award stream");
  if (m.classification_level == null || !Number.isFinite(m.classification_level) || m.classification_level < 1) missing.push("level");
  if (m.pay_point == null || !Number.isFinite(m.pay_point) || m.pay_point < 1) missing.push("pay point");
  if (!m.employment_type) missing.push("employment type");
  return missing;
}

/** A number input's value → a level / pay point, or null when empty or not a whole number ≥ 1. */
export function parseWholeNumber(raw: string): number | null {
  const t = raw.trim();
  if (!t) return null;
  const n = Number(t);
  return Number.isInteger(n) && n >= 1 ? n : null;
}

export type RateMode = "on_award" | "needs_cutover" | "no_award_rates";

export interface CutoverView {
  mode: RateMode;
  /** Active workers with no classification row yet (the DB normally creates them; repair offered). */
  missingRows: number;
  /** The cutover button is shown only when a cutover would do something. */
  showCutover: boolean;
  canCutover: boolean;
  headline: string;
  detail: string;
}

/**
 * Decide what the Award Cutover screen says. `workforce` is the count of active, non-deleted workers
 * outside a subcontractor space — the same set the classification rows are created for.
 */
export function cutoverView(
  readiness: RateReadiness,
  rows: number,
  confirmed: number,
  workforce: number,
): CutoverView {
  const missingRows = Math.max(0, workforce - rows);
  const allConfirmed = rows > 0 && confirmed === rows && missingRows === 0;

  if (readiness.cutOver) {
    return {
      mode: "on_award", missingRows, showCutover: false, canCutover: false,
      headline: "On SCHADS award rates",
      detail: confirmed === rows && rows > 0 && missingRows === 0
        ? "Every active worker's classification is confirmed. Payroll prices each worker on their confirmed classification."
        : "This organisation already prices pay on the award, so no cutover is needed. Confirm each worker's classification so payroll uses it; until then payroll uses the level on the worker's record, and hours it can't price are held for review.",
    };
  }
  if (readiness.awardLoaded === 0 && readiness.legacyActive === 0) {
    return {
      mode: "no_award_rates", missingRows, showCutover: false, canCutover: false,
      headline: "No SCHADS award rates loaded",
      detail: "Payroll can't run until the award rate schedule is loaded. Load it below (managers and admins).",
    };
  }
  return {
    mode: "needs_cutover", missingRows, showCutover: true, canCutover: allConfirmed,
    headline: "Award cutover pending",
    detail: allConfirmed
      ? "All confirmed — this organisation is ready for award cutover."
      : "Cutover unlocks once every active worker's classification is confirmed.",
  };
}

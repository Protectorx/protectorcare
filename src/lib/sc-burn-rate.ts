// Per-category burn-rate rows for the coordinator's "Plan & budgets" view (Desktop design). A thin
// presentation layer over sc-utilisation's engine: each funding bucket is summarised on its own, so a
// category that runs hot is flagged even when the plan as a whole looks on pace.
import { daysBetween, summariseParticipantUtilisation, type FundingBucketInput } from "./sc-utilisation";

export interface BurnRow {
  label: string;
  allocated: number;
  used: number;
  /** used / allocated as a whole percentage (0–100, capped), or null when nothing is allocated. */
  usedPct: number | null;
  /** Plan elapsed as a whole percentage, or null without plan dates. */
  elapsedPct: number | null;
  /** How many times faster than plan pace the category is burning (1.0 = on pace), or null. */
  paceMultiple: number | null;
  alert: string | null;
  /** Over 78% used — the design draws these bars in the accent colour (the alert line carries the pace warning). */
  hot: boolean;
}

interface Opts {
  planStartDate: string | null;
  planEndDate: string | null;
  asOf: string;
}

const pct = (r: number | null) => (r == null ? null : Math.min(100, Math.round(r * 100)));

export function burnRows(buckets: FundingBucketInput[], opts: Opts): BurnRow[] {
  return buckets.map((b) => {
    const u = summariseParticipantUtilisation([b], opts);
    const bucket = u.buckets[0];
    const paceMultiple = u.ratio != null && u.elapsedRatio ? Math.round((u.ratio / u.elapsedRatio) * 10) / 10 : null;

    let alert: string | null = null;
    if (u.pace === "exhausted") {
      alert = u.daysRemaining != null && u.daysRemaining > 0
        ? `Fully used with ${Math.round(u.daysRemaining / 7)} weeks of the plan left — supports in this category stop unless the plan is reviewed.`
        : "Fully used.";
    } else if (u.exhaustsBeforePlanEnd && u.projectedExhaustDate && opts.planEndDate) {
      const weeksEarly = Math.round((daysBetween(u.projectedExhaustDate, opts.planEndDate) ?? 0) / 7);
      // Design copy; the page footnote says projections are straight-line estimates.
      alert = `Burn rate ${paceMultiple ?? "—"}× plan pace — funds exhaust ~${weeksEarly} week${weeksEarly === 1 ? "" : "s"} before plan end. Suggest plan review or frequency change.`;
    }

    return {
      label: bucket.category,
      allocated: bucket.allocated,
      used: bucket.used,
      usedPct: pct(u.ratio),
      elapsedPct: pct(u.elapsedRatio),
      paceMultiple,
      alert,
      hot: u.ratio != null && u.ratio > 0.78,
    };
  });
}

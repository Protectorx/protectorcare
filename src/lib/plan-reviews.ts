// Plan-review board helpers (pure).

export type Burn = { funds?: number; used?: number; used_pct?: number | null; elapsed_pct?: number | null; pace?: number | null; exhausts_on?: string | null };
export type Stage = "watching" | "early_review" | "due";
export type ReviewStatus = "suggested" | "preparing" | "ready" | "submitted" | "closed";

export type BoardRow = {
  care_plan_id: string; client_id: string; client_name: string; segment: string | null; plan_end_date: string;
  days_left: number; trigger_date: string; burn: Burn | null; stage: Stage;
  review_id: string | null; review_status: ReviewStatus | null; review_reason: string | null; evidence_built_at: string | null;
};

export type Evidence = {
  client: string; segment: string | null;
  period: { from: string | null; to: string | null; as_of: string };
  burn: Burn | null;
  delivery: { shifts: number; hours: number; first: string | null; last: string | null; cancelled: number };
  spend_by_category: { category: string; allocated: number; used: number; used_pct: number | null }[];
  goals: { goal: string; category: string | null; status: string; target_date: string | null; progress: string | null; linked_notes: number; last_note: string | null }[];
  incidents: { total: number; by_severity: Record<string, number> };
  notes: { shift_notes: number; case_notes: number };
};

export const STAGE_LABEL: Record<Stage, string> = { watching: "Watching", early_review: "Early review suggested", due: "Review due" };
export const STATUS_LABEL: Record<ReviewStatus, string> = {
  suggested: "Suggested", preparing: "Preparing evidence", ready: "Evidence ready", submitted: "Submitted", closed: "Closed",
};

const fmt = (iso: string) => new Date(`${iso}T00:00:00`).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" });

/** Card kicker: "Plan ends 31 Dec 2026 · 140 days" (+ trigger date while still watching). */
export function kicker(r: Pick<BoardRow, "plan_end_date" | "days_left" | "trigger_date">): string {
  const base = `Plan ends ${fmt(r.plan_end_date)}`;
  if (r.days_left < 0) return `${base} · ended ${-r.days_left} day${r.days_left === -1 ? "" : "s"} ago`;
  if (r.days_left <= 60) return `${base} · ${r.days_left} day${r.days_left === 1 ? "" : "s"} left`;
  return `${base} · ${r.days_left} days · review opens ${fmt(r.trigger_date)}`;
}

/** One line on spending pace. */
export function burnLine(b: Burn | null | undefined): string {
  if (!b || b.used_pct == null || b.elapsed_pct == null) return "No funding recorded yet";
  const base = `${b.used_pct}% of funds used, ${b.elapsed_pct}% of the plan elapsed`;
  if (b.pace != null && b.pace >= 1.25 && b.exhausts_on) return `${base} — runs out around ${fmt(b.exhausts_on)}`;
  if (b.pace != null && b.pace < 0.6 && b.elapsed_pct >= 25) return `${base} — underspending`;
  return base;
}

/** The main action for a row. */
export function primaryAction(r: Pick<BoardRow, "review_id" | "review_status" | "stage">): "start" | "view" | null {
  if (!r.review_id || r.review_status === "suggested") return r.stage === "watching" && !r.review_id ? null : "start";
  return "view";
}

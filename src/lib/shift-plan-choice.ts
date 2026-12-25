// Which of a client's plans a shift bills (20261224102600_shift_care_plan_binding.sql).
//
// A shift with no plan set is billed to the single plan of its programme covering its date. When two
// or more such plans cover the date, billing refuses to guess ('ambiguous_engagement'), so the shift
// form asks which one. The database checks the choice: same client, same programme, covering the date,
// and not cancelled (20261225110200: billing counts only plans live on the date).

export interface PlanOption {
  id: string;
  plan_type: string | null;
  segment: string | null;
  management_type: string | null;
  plan_start_date: string;
  plan_end_date: string;
  status?: string | null;
  review_status?: string | null;
}

/** The programme a segment or plan type belongs to (mirrors public._programme_of). */
export function programmeOf(segment: string | null | undefined): string | null {
  const v = (segment ?? "").trim().toLowerCase();
  if (!v) return null;
  return ["aged_care", "agedcare", "hcp", "sah"].includes(v) ? "aged_care" : v;
}

/**
 * The plans a shift of this programme on this date can bill, to choose between: same programme, covering the date,
 * approved and not cancelled, and active, or (expired, under review) for a past date: a stopped plan bills only the
 * dates before it stopped. (A plan awaiting approval isn't offered: billing waits for it, and it shouldn't force a
 * choice against the live plan; intake links its shifts itself.) `today` is the organisation's date.
 */
export function plansForShift(plans: PlanOption[], segment: string, shiftDate: string, today?: string): PlanOption[] {
  const want = programmeOf(segment || "ndis");
  if (!shiftDate) return [];
  return plans
    .filter((p) => (p.status ?? "active") !== "cancelled" && (p.review_status ?? "active") === "active")
    .filter((p) => (p.status ?? "active") === "active" || (today !== undefined && shiftDate < today))
    .filter((p) => programmeOf(p.segment ?? p.plan_type) === want)
    .filter((p) => p.plan_start_date <= shiftDate && shiftDate <= p.plan_end_date)
    .sort((a, b) => a.plan_start_date.localeCompare(b.plan_start_date) || a.id.localeCompare(b.id));
}

const MANAGEMENT: Record<string, string> = {
  ndia_managed: "NDIA managed",
  plan_managed: "plan managed",
  self_managed: "self managed",
};

const shortDate = (d: string) => {
  const [y, m, day] = d.split("-").map(Number);
  if (!y || !m || !day) return d;
  return new Date(Date.UTC(y, m - 1, day)).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
};

/** One line for a plan: what it is and when it runs. */
export function planLabel(p: PlanOption): string {
  const programme = programmeOf(p.segment ?? p.plan_type);
  const kind = programme === "aged_care" ? "Support at Home" : programme === "ndis" ? "NDIS" : (p.plan_type ?? "Plan");
  const mgmt = p.management_type ? MANAGEMENT[p.management_type] ?? p.management_type.replace(/_/g, " ") : null;
  const status = p.status && p.status !== "active" ? `, ${p.status.replace(/_/g, " ")}` : "";
  return `${kind}${mgmt ? `, ${mgmt}` : ""}${status} (${shortDate(p.plan_start_date)} to ${shortDate(p.plan_end_date)})`;
}

/**
 * Why the shift can't be saved yet, or null. Only a choice between several plans is required: with
 * one plan billing finds it, and with none the shift can be rostered but won't bill until a plan
 * covers it (said separately, not a refusal).
 */
export function planChoiceProblem(candidates: PlanOption[], chosen: string | null | undefined): string | null {
  if (candidates.length < 2) {
    if (chosen && !candidates.some((p) => p.id === chosen)) {
      return "The plan this shift bills doesn't cover its date any more. Choose another, or clear it.";
    }
    return null;
  }
  if (!chosen) return "This participant has more than one plan covering this date. Choose which one this shift bills.";
  if (!candidates.some((p) => p.id === chosen)) {
    return "The plan this shift bills doesn't cover its date any more. Choose one of the plans that does.";
  }
  return null;
}

// The NDIS digital platform clearance condition (group 0137, from 1 January 2027): see
// supabase/migrations/20261223235300_platform_worker_clearance.sql for the source and the rule the database enforces.

/** Must match public._platform_clearance_from(). */
export const PLATFORM_CLEARANCE_FROM = { iso: "2027-01-01", label: "1 January 2027" } as const;

export interface PlatformWorkerRow {
  employee_id: string;
  full_name: string;
  platform_worker: boolean;
  /** Marked by Protector & Care staff (otherwise a subcontractor's worker). */
  marked: boolean;
  screening_state: string | null;
  expiry_date: string | null;
  /** Can be rostered on the day asked (default 1 January 2027). */
  ready: boolean;
  reason: string | null;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const STATE_LABEL: Record<string, string> = {
  cleared: "Cleared",
  in_process_s14: "Application in process",
  interim_bar: "Interim bar",
  suspended: "Suspended",
  excluded: "Excluded",
  expired: "Expired",
};

/** "Cleared until 30 Jun 2028", "Application in process", "No screening record". */
export function platformScreeningLabel(r: Pick<PlatformWorkerRow, "screening_state" | "expiry_date">): string {
  if (!r.screening_state) return "No screening record";
  const label = STATE_LABEL[r.screening_state] ?? r.screening_state;
  if (r.screening_state === "cleared" && r.expiry_date) {
    // Spelled out here rather than by toLocaleDateString, whose short month names differ between ICU versions.
    const [y, m, d] = r.expiry_date.split("-").map(Number);
    return `${label} until ${d} ${MONTHS[(m ?? 1) - 1]} ${y}`;
  }
  return label;
}

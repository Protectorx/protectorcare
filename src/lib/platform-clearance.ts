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

/** Today's date on this device, as YYYY-MM-DD. */
function localToday(): string {
  const n = new Date();
  return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, "0")}-${String(n.getDate()).padStart(2, "0")}`;
}

/** "Cleared until 30 Jun 2028", "Clearance expired on 15 Jan 2027", "Application in process", "No screening record". */
export function platformScreeningLabel(r: Pick<PlatformWorkerRow, "screening_state" | "expiry_date">, today: string = localToday()): string {
  if (!r.screening_state) return "No screening record";
  const label = STATE_LABEL[r.screening_state] ?? r.screening_state;
  if (r.screening_state === "cleared" && r.expiry_date) {
    // Spelled out here rather than by toLocaleDateString, whose short month names differ between ICU versions.
    const [y, m, d] = r.expiry_date.split("-").map(Number);
    const when = `${d} ${MONTHS[(m ?? 1) - 1]} ${y}`;
    return r.expiry_date < today ? `Clearance expired on ${when}` : `${label} until ${when}`;
  }
  return label;
}

/** The result of broadcast_shift_offer; held_back counts workers the platform clearance rule kept out. */
export interface BroadcastResult {
  offered: number;
  held_back?: number;
  /** C18: workers with a banning order in force. */
  held_back_banned?: number;
}

/** The staff message after a broadcast: how many were offered, and how many the clearance rule held back and why. */
export function broadcastResultMessage(d: BroadcastResult | null | undefined): { text: string; heldBack: number } {
  const offered = d?.offered ?? 0;
  const heldBack = d?.held_back ?? 0;
  let text = `Offer sent to ${offered} worker${offered === 1 ? "" : "s"}.`;
  if (heldBack > 0) {
    text += ` ${heldBack} not offered: from ${PLATFORM_CLEARANCE_FROM.label} a worker providing NDIS supports through the`
      + " Protector & Care platform needs a current NDIS worker screening clearance (an application in process is not enough).";
  }
  const banned = d?.held_back_banned ?? 0;
  if (banned > 0) text += ` ${banned} not offered: a banning order is in force against ${banned === 1 ? "them" : "each of them"}.`;
  return { text, heldBack: heldBack + banned };
}

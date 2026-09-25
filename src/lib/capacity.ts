// Capacity view helpers (pure).

export type CapacityStatus = "blocked" | "over" | "near" | "ok" | "idle";
export type CapacityRow = {
  employee_id: string; full_name: string; employment_type: string | null; capacity_hours: number; capacity_is_default: boolean;
  rostered_hours: number; open_hours: number; utilisation_pct: number | null; leave_days: number;
  blocked_reason: string | null; status: CapacityStatus;
};

export const STATUS_TEXT: Record<CapacityStatus, string> = {
  blocked: "Blocked", over: "Over capacity", near: "Near capacity", ok: "Available", idle: "Nothing rostered",
};

const h = (n: number) => `${Number.isInteger(n) ? n : n.toFixed(1)} h`;

/** "26.5 of 30 h" */
export function hoursLine(r: Pick<CapacityRow, "rostered_hours" | "capacity_hours">): string {
  const rh = Number(r.rostered_hours);
  return `${Number.isInteger(rh) ? rh : rh.toFixed(1)} of ${h(Number(r.capacity_hours))}`;
}

/** Suggestion under a bar: who to give new work to when this worker is near/over capacity. */
export function capacityNote(r: CapacityRow, rows: CapacityRow[]): string | null {
  if (r.status === "blocked") return `${r.blocked_reason ?? "Blocked"} — unavailable to roster until it clears.`;
  if (r.status !== "near" && r.status !== "over") return r.leave_days > 0 ? `${r.leave_days} day${r.leave_days === 1 ? "" : "s"} of leave this week.` : null;
  const alt = rows
    .filter((x) => x.employee_id !== r.employee_id && (x.status === "ok" || x.status === "idle"))
    .sort((a, b) => Number(b.open_hours) - Number(a.open_hours))[0];
  const lead = r.status === "over" ? `Over capacity by ${h(Number(r.rostered_hours) - Number(r.capacity_hours))}.` : "Near capacity.";
  return alt ? `${lead} Consider ${alt.full_name.split(" ")[0]} (${h(Number(alt.open_hours))} open) for new work.` : lead;
}

export function teamTotals(rows: CapacityRow[]) {
  const live = rows.filter((r) => r.status !== "blocked");
  const cap = live.reduce((s, r) => s + Number(r.capacity_hours), 0);
  const rost = live.reduce((s, r) => s + Number(r.rostered_hours), 0);
  return {
    capacity: Math.round(cap * 10) / 10,
    rostered: Math.round(rost * 10) / 10,
    open: Math.round(live.reduce((s, r) => s + Number(r.open_hours), 0) * 10) / 10,
    pct: cap > 0 ? Math.round((rost / cap) * 100) : null,
    blocked: rows.length - live.length,
  };
}

// Roster week helpers — the grid in Planning → Week. Rules live in the database
// (roster_week_flags); this only shapes them for display.

export type FlagSeverity = "block" | "warn";
export interface RosterFlag { shift_id: string; employee_id: string | null; shift_date: string; code: string; severity: FlagSeverity; message: string }

export const FLAG_LABEL: Record<string, string> = {
  rest_break: "Rest < 10 h",
  broken_breaks: "Too many breaks",
  broken_span: "Span > 12 h",
  on_leave: "On leave",
  compliance: "Not compliant",
  worker_overlap: "Double-booked",
  min_engagement: "Min engagement",
  daily_overtime: "Daily OT",
  weekly_overtime: "Weekly OT",
  unavailable: "Unavailable",
  unassigned: "Unassigned",
  register_record: "Register record",
};

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** Monday of the week containing `d` (local time), as YYYY-MM-DD. */
export function mondayOf(d: Date): string {
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const dow = (x.getDay() + 6) % 7; // Mon=0
  x.setDate(x.getDate() - dow);
  return iso(x);
}

export function addDays(isoDate: string, n: number): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  return iso(new Date(y, m - 1, d + n));
}

export function weekDays(weekStart: string): string[] {
  return Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
}

export function flagsByShift(flags: RosterFlag[]): Map<string, RosterFlag[]> {
  const m = new Map<string, RosterFlag[]>();
  for (const f of flags) m.set(f.shift_id, [...(m.get(f.shift_id) ?? []), f]);
  return m;
}

export function flagCounts(flags: RosterFlag[]) {
  return { block: flags.filter((f) => f.severity === "block").length, warn: flags.filter((f) => f.severity === "warn").length };
}

export function shiftHours(start: string | null, end: string | null): number {
  if (!start || !end) return 0;
  const [sh, sm] = start.split(":").map(Number);
  const [eh, em] = end.split(":").map(Number);
  let mins = eh * 60 + em - (sh * 60 + sm);
  if (mins <= 0) mins += 24 * 60;
  return Math.round((mins / 60) * 100) / 100;
}

export function publishError(msg: string): string {
  if (msg.startsWith("roster_has_blocking_flags:")) return `Fix the ${msg.split(":")[1]} blocking flag(s) before publishing.`;
  if (msg === "not_authorised") return "Only managers can publish the roster.";
  if (msg === "week_must_start_monday") return "Pick a week starting on Monday.";
  return msg;
}

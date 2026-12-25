// Schedule (Client Management → Operations → Schedule, /planning Week, /ops/roster) — pure helpers.
// One calendar replaced the Shift Alerts, Shifts, Rostering and Vacant Shifts tabs (owner decision
// 2026-10-27). Rules live in the database (roster_week_flags, the client_shifts triggers); this only
// shapes rows for display and decides which UI actions to offer.
import { addDays, mondayOf, shiftHours } from "@/lib/roster";
import { segmentConfig, segmentOf, shiftBillingCode } from "@/lib/segment-config";

export type SchedulePeriod = "day" | "week" | "fortnight" | "list";
export type ScheduleRowMode = "staff" | "client";

export const PERIOD_LABEL: Record<SchedulePeriod, string> = { day: "Daily", week: "Weekly", fortnight: "Fortnightly", list: "List" };

export interface ScheduleShift {
  id: string;
  /** P11: the video-call link, set by the office. */
  telehealth_url?: string | null;
  client_id: string;
  employee_id: string | null;
  shift_date: string;
  start_time: string | null;
  end_time: string | null;
  status: string;
  compliance_status: string | null;
  segment: string | null;
  ndis_support_item_number: string | null;
  service_type: string | null;
  unit_price: number | null;
  title: string | null;
  notes: string | null;
  is_locked: boolean | null;
  shift_pay_locked: boolean | null;
  is_sleepover: boolean | null;
  is_broken_shift: boolean | null;
  schads_level: number | null;
  /** The plan the shift bills, when one was chosen (several plans cover its date). */
  care_plan_id?: string | null;
  /** Where the support happens when it is not the participant's address (#182); blank = the participant's address. */
  service_postcode?: string | null;
  service_locality?: string | null;
  service_location_reason?: string | null;
  /** 'pending' | 'authorized' | 'rejected' — a subcontractor shift's coordinator + PRTCAS authorisation, and its legs. */
  authorization_status?: string | null;
  coordinator_authorized_at?: string | null;
  provider_authorized_at?: string | null;
  clients?: { name: string | null; segment: string | null; latitude: number | null; longitude: number | null } | null;
  employees?: { full_name: string | null } | null;
}

export interface StaffRowSource {
  employee_id: string;
  full_name: string;
  capacity_hours: number;
  /** The roster week's (or weeks') live hours, from the server — Day view compares this with capacity. */
  rostered_hours: number;
  capacity_is_default: boolean;
  leave_days: number;
  blocked_reason: string | null;
  status: string;
}

export interface ScheduleRow {
  key: string;
  kind: "vacant" | "staff" | "client";
  /** employee id (staff), client id (client), null (vacant) */
  id: string | null;
  name: string;
  hours: number;
  capacity: StaffRowSource | null;
  shifts: ScheduleShift[];
}

export interface ScheduleFilters {
  search: string;
  segment: "all" | "ndis" | "aged_care";
  status: "active" | "all" | "cancelled";
  onlyVacant: boolean;
  onlyFlagged: boolean;
  onlyWithShifts: boolean;
  clientId: string | null;
  employeeId: string | null;
}

export const DEFAULT_FILTERS: ScheduleFilters = {
  search: "", segment: "all", status: "active", onlyVacant: false, onlyFlagged: false, onlyWithShifts: false,
  clientId: null, employeeId: null,
};

/** Number of filters that differ from the defaults (the Filters button badge). */
export function activeFilterCount(f: ScheduleFilters): number {
  return (Object.keys(DEFAULT_FILTERS) as (keyof ScheduleFilters)[])
    .filter((k) => k !== "search" && f[k] !== DEFAULT_FILTERS[k]).length;
}

const fromIso = (iso: string) => {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d);
};

/** The dates a period shows for an anchor date: one day, or Monday-based 7 / 14 days. List = the week. */
export function periodDays(anchor: string, period: SchedulePeriod): string[] {
  if (period === "day") return [anchor];
  const start = mondayOf(fromIso(anchor));
  const n = period === "fortnight" ? 14 : 7;
  return Array.from({ length: n }, (_, i) => addDays(start, i));
}

/** The Monday of every roster week the period touches (flags, publication and capacity are per week). */
export function periodWeeks(anchor: string, period: SchedulePeriod): string[] {
  const days = periodDays(anchor, period);
  return [...new Set(days.map((d) => mondayOf(fromIso(d))))];
}

/** The anchor after a prev / next step. */
export function stepAnchor(anchor: string, period: SchedulePeriod, dir: -1 | 1): string {
  const n = period === "day" ? 1 : period === "fortnight" ? 14 : 7;
  return addDays(anchor, n * dir);
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** "Mon 27 Oct 2026" for a day, else "27 Oct – 2 Nov 2026" / "27 Oct – 9 Nov 2026". */
export function periodLabel(anchor: string, period: SchedulePeriod): string {
  const days = periodDays(anchor, period);
  const a = fromIso(days[0]);
  if (period === "day") return `${WEEKDAYS[a.getDay()]} ${a.getDate()} ${MONTHS[a.getMonth()]} ${a.getFullYear()}`;
  const b = fromIso(days[days.length - 1]);
  const left = a.getFullYear() === b.getFullYear() ? `${a.getDate()} ${MONTHS[a.getMonth()]}` : `${a.getDate()} ${MONTHS[a.getMonth()]} ${a.getFullYear()}`;
  return `${left} – ${b.getDate()} ${MONTHS[b.getMonth()]} ${b.getFullYear()}`;
}

export function dayHeading(iso: string): { dow: string; date: number } {
  const d = fromIso(iso);
  return { dow: WEEKDAYS[d.getDay()].toUpperCase(), date: d.getDate() };
}

export const isCancelled = (s: Pick<ScheduleShift, "status">) => s.status === "cancelled";

/** Shifts that pass the filters (the row filters — vacant only, client, worker — are applied to rows). */
export function filterShifts(shifts: ScheduleShift[], f: ScheduleFilters, flagged: Set<string>): ScheduleShift[] {
  const q = f.search.trim().toLowerCase();
  return shifts.filter((s) => {
    if (f.status === "active" && isCancelled(s)) return false;
    if (f.status === "cancelled" && !isCancelled(s)) return false;
    if (f.segment !== "all" && (s.segment ?? segmentOf(s.clients ?? {})) !== f.segment) return false;
    if (f.onlyVacant && s.employee_id) return false;
    if (f.onlyFlagged && !flagged.has(s.id)) return false;
    if (f.clientId && s.client_id !== f.clientId) return false;
    if (f.employeeId && s.employee_id !== f.employeeId) return false;
    if (q) {
      const hay = [s.clients?.name, s.employees?.full_name, s.title, shiftBillingCode(s), s.notes].filter(Boolean).join(" ").toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

const byTime = (a: ScheduleShift, b: ScheduleShift) =>
  a.shift_date.localeCompare(b.shift_date) || (a.start_time ?? "").localeCompare(b.start_time ?? "");

const rowHours = (shifts: ScheduleShift[]) =>
  Math.round(shifts.filter((s) => !isCancelled(s)).reduce((t, s) => t + shiftHours(s.start_time, s.end_time), 0) * 100) / 100;

/**
 * Grid rows. Staff mode: the pinned Vacant row first (always shown — it is where unassigned shifts
 * land and where new vacant shifts are added), then every active worker (from worker_capacity_week,
 * so a worker with nothing rostered still has a row to drop shifts into), plus any worker who has a
 * shift in the period but is not in that list (e.g. made inactive after rostering). Client mode: one
 * row per client with a shift in the period.
 */
export function buildRows(
  shifts: ScheduleShift[], mode: ScheduleRowMode, staff: StaffRowSource[], f: ScheduleFilters,
): ScheduleRow[] {
  const sorted = [...shifts].sort(byTime);
  if (mode === "client") {
    const m = new Map<string, ScheduleRow>();
    for (const s of sorted) {
      const r = m.get(s.client_id) ?? { key: `c:${s.client_id}`, kind: "client" as const, id: s.client_id, name: s.clients?.name ?? "Client", hours: 0, capacity: null, shifts: [] };
      r.shifts.push(s);
      m.set(s.client_id, r);
    }
    return [...m.values()].map((r) => ({ ...r, hours: rowHours(r.shifts) })).sort((a, b) => a.name.localeCompare(b.name));
  }

  const vacant: ScheduleRow = { key: "vacant", kind: "vacant", id: null, name: "Vacant Shift", hours: 0, capacity: null, shifts: [] };
  const rows = new Map<string, ScheduleRow>();
  for (const w of staff) {
    rows.set(w.employee_id, { key: `e:${w.employee_id}`, kind: "staff", id: w.employee_id, name: w.full_name, hours: 0, capacity: w, shifts: [] });
  }
  for (const s of sorted) {
    if (!s.employee_id) { vacant.shifts.push(s); continue; }
    const r = rows.get(s.employee_id)
      ?? { key: `e:${s.employee_id}`, kind: "staff" as const, id: s.employee_id, name: s.employees?.full_name ?? "Worker", hours: 0, capacity: null, shifts: [] };
    r.shifts.push(s);
    rows.set(s.employee_id, r);
  }
  let staffRows = [...rows.values()].map((r) => ({ ...r, hours: rowHours(r.shifts) }));
  if (f.employeeId) staffRows = staffRows.filter((r) => r.id === f.employeeId);
  if (f.onlyWithShifts || f.onlyVacant || f.onlyFlagged || f.clientId || f.search.trim()) staffRows = staffRows.filter((r) => r.shifts.length > 0);
  staffRows.sort((a, b) => a.name.localeCompare(b.name));
  vacant.hours = rowHours(vacant.shifts);
  return f.employeeId ? staffRows : [vacant, ...staffRows];
}

/**
 * Why a shift cannot be dragged to another worker / day, or null when it can. Only a shift that has
 * not started its money chain moves freely: once approved, in progress, completed, cancelled, pay-
 * locked or locked by payroll, a move would silently rewrite what was approved, paid or claimed.
 * (The database re-checks every move anyway: overlap, screening, qualifications, the subcontractor
 * partition and the pay lock all fire on UPDATE.)
 */
export function moveBlock(s: Pick<ScheduleShift, "status" | "is_locked" | "shift_pay_locked" | "compliance_status">): string | null {
  if (s.is_locked) return "Locked by a finalised pay run — it can't be moved.";
  if (s.shift_pay_locked) return "Its pay is locked — it can't be moved.";
  if (s.compliance_status === "completed") return "Already completed — it can't be moved.";
  if (s.status === "cancelled") return "Cancelled — it can't be moved.";
  if (s.status !== "scheduled" && s.status !== "draft") {
    return `This shift is ${s.status.replace(/_/g, " ")} — only a scheduled shift can be moved. Open it to change it.`;
  }
  return null;
}

export interface MovePatch { employee_id?: string | null; shift_date?: string }

/** Priced = has a billing item and a rate. Its item, rate and budget hold were set for that day and time. */
export const isPriced = (s: Pick<ScheduleShift, "unit_price" | "segment" | "ndis_support_item_number" | "service_type">) =>
  !!shiftBillingCode(s) && Number(s.unit_price) > 0;

/**
 * Why a priced shift can't change day or time, or null. Its billing item was chosen for that day type and
 * time band (weekday / Saturday / Sunday / evening items differ) and its budget hold was made for those
 * hours; the database does not re-price or re-commit on a time change. A worker change keeps both.
 */
export function timeLock(s: Pick<ScheduleShift, "unit_price" | "segment" | "ndis_support_item_number" | "service_type">): string | null {
  if (!isPriced(s)) return null;
  const { t } = segmentConfig(segmentOf(s));
  return `It is priced (${shiftBillingCode(s)}) for its day and hours — the ${t.billingItem} and the budget hold don't follow a move. Change the worker only, or cancel it and roster a new shift.`;
}

/** Why a drop can't be done, before any write (null = go ahead). */
export function dropRefusal(
  s: Pick<ScheduleShift, "client_id" | "shift_date" | "unit_price" | "segment" | "ndis_support_item_number" | "service_type">,
  target: { row: ScheduleRow; date: string }, mode: ScheduleRowMode,
): string | null {
  if (mode === "client" && target.row.kind === "client" && target.row.id !== s.client_id) {
    return "A shift stays with its client — drop it on another day in its own row.";
  }
  if (target.date !== s.shift_date) return timeLock(s);
  return null;
}

/**
 * An NDIS group-activity item — one worker with several participants at once, the only case where a
 * worker's shifts may overlap. Mirrors the NDIS half of the database's is_group_support(); the aged-care
 * half (a service code whose price-guide name says group) is the database's call. Registration group 0136
 * alone is NOT enough (it holds 1:1 items, 04_450_0136_1_1), and neither is service_type 'group' — on an
 * NDIS shift that is the umbrella fee tier, which care-plan uploads set for 1:1 items too.
 */
export const isGroupSupport = (item: string | null | undefined) => /^04_(10[2-6]_0136|60[0-4]_0104)_6_1$/.test(item ?? "");

type Timed = { shift_date: string; start_time: string | null; end_time: string | null };
const mins = (t: string) => { const [h, m] = t.split(":").map(Number); return h * 60 + (m || 0); };
/**
 * [start, end) in minutes from midnight of `day` — the same span as the database's shift_span(): a shift
 * ending before its start runs past midnight; one ending exactly at its start is empty and overlaps nothing.
 */
function span(x: Timed, day: string): [number, number] | null {
  if (!x.start_time || !x.end_time) return null;
  const off = Math.round((Date.parse(`${x.shift_date}T00:00:00Z`) - Date.parse(`${day}T00:00:00Z`)) / 60000);
  const a = mins(x.start_time);
  let b = mins(x.end_time);
  if (b < a) b += 1440;
  return [off + a, off + b];
}
/** The first of `others` whose hours overlap `candidate` (overnight shifts included), or null. */
export function firstClash<T extends Timed>(candidate: Timed, others: readonly T[]): T | null {
  const c = span(candidate, candidate.shift_date);
  if (!c || c[0] === c[1]) return null;
  for (const o of others) {
    const r = span(o, candidate.shift_date);
    if (r && r[0] < r[1] && r[0] < c[1] && c[0] < r[1]) return o;
  }
  return null;
}

/**
 * The update a drop asks for, or null when it changes nothing. Staff mode moves between workers (the
 * Vacant row = unassign) and days. Client mode only changes the day: the client decides the billing
 * segment and price, so a shift is never re-pointed at another client by a drag.
 */
export function dropPatch(
  s: Pick<ScheduleShift, "employee_id" | "shift_date">, target: { row: ScheduleRow; date: string }, mode: ScheduleRowMode,
): MovePatch | null {
  const patch: MovePatch = {};
  if (target.date !== s.shift_date) patch.shift_date = target.date;
  if (mode === "staff") {
    const to = target.row.kind === "vacant" ? null : target.row.id;
    if (to !== s.employee_id) patch.employee_id = to;
  }
  return Object.keys(patch).length ? patch : null;
}

/**
 * Why this shift cannot be approved, or null when it can (from the Shifts tab, unchanged): approving
 * makes a shift claimable and payable, so a worker, a billing item and a rate must all be present.
 * Compliance is not one of them — the completion wizard is that gate.
 */
export function approvalBlock(s: Pick<ScheduleShift, "employee_id" | "unit_price" | "segment" | "ndis_support_item_number" | "service_type">): string | null {
  if (!s.employee_id) return "No worker is assigned to this shift — assign one before approving.";
  if (!shiftBillingCode(s)) {
    const { t } = segmentConfig(segmentOf(s));
    return `This shift has no ${t.billingItem} — without a ${t.billingItemCode} it cannot be claimed. Set one before approving.`;
  }
  if (!(Number(s.unit_price) > 0)) {
    return "This shift has no rate ($0.00) — approving it would send a claim worth nothing. Set the rate first.";
  }
  return null;
}

/** The URL state the old tab ids now open (their links keep working). */
export function legacyScheduleTab(tab: string): { panel?: "alerts" | "offers" | "templates"; period?: SchedulePeriod; vacant?: boolean } | null {
  switch (tab) {
    case "schedule": return {};
    case "shifts": return { period: "list" };
    case "shift_alerts": return { panel: "alerts" };
    case "rostering": return { panel: "templates" };
    case "shift_offers": return { vacant: true };
    default: return null;
  }
}

export const STATUS_LABEL: Record<string, string> = {
  draft: "Draft", scheduled: "Scheduled", approved: "Approved", confirmed: "Confirmed", in_progress: "In progress",
  completed: "Completed", cancelled: "Cancelled", missed: "Missed",
};

/** "9am – 4pm" / "12:30pm – 3:30pm" (the design's card time). */
export function time12(t: string | null): string {
  if (!t) return "—";
  const [h, m] = t.split(":").map(Number);
  const ap = h >= 12 ? "pm" : "am";
  const hh = h % 12 === 0 ? 12 : h % 12;
  return m ? `${hh}:${String(m).padStart(2, "0")}${ap}` : `${hh}${ap}`;
}

export function hoursText(n: number): string {
  return `${n.toFixed(2)} Hours`;
}

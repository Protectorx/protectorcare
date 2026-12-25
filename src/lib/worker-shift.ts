// Worker app shift helpers — the formatting and rules from the Worker design, pure so they're tested.
import type { KindDraft, ObservationKind } from "@/lib/observations";

/** "10:00:00" → "10:00 AM" */
export function t12(t: string | null | undefined): string {
  if (!t) return "—";
  const [h, m] = t.split(":").map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}

/** "10:00" → "10:00" in 12-hour form without the suffix ("15:30" → "3:30"). */
export function t12bare(t: string | null | undefined): string {
  if (!t) return "—";
  const [h, m] = t.split(":").map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")}`;
}

/** Card body range: "10:00 AM – 1:00 PM". */
export const range12 = (a: string | null, b: string | null) => `${t12(a)} – ${t12(b)}`;

/** Kicker range: "3:30 – 6:00 PM" (suffix once, on the end). */
export const rangeKicker = (a: string | null, b: string | null) => `${t12bare(a)} – ${t12(b)}`;

/** Roster/compact range: "10:00 – 1:00". */
export const rangeBare = (a: string | null, b: string | null) => `${t12bare(a)} – ${t12bare(b)}`;

/** Local time from a timestamp: "1:02 PM". */
export function clock12(iso: string | Date): string {
  const d = typeof iso === "string" ? new Date(iso) : iso;
  const h = d.getHours();
  return `${((h + 11) % 12) + 1}:${String(d.getMinutes()).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}

/** Countdown to a shift start: "in 25 min", "in 2 h 5 min", "now", "started 10 min ago". */
export function countdown(shiftDate: string, start: string | null, now = new Date()): string {
  if (!start) return "today";
  const at = new Date(`${shiftDate}T${start.length === 5 ? `${start}:00` : start}`);
  const mins = Math.round((at.getTime() - now.getTime()) / 60000);
  if (mins === 0) return "now";
  if (mins < 0) return `started ${-mins} min ago`;
  if (mins < 60) return `in ${mins} min`;
  return `in ${Math.floor(mins / 60)} h${mins % 60 ? ` ${mins % 60} min` : ""}`;
}

/** Great-circle distance in metres. */
export function metresBetween(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6371000, rad = (x: number) => (x * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** "240 m" under a kilometre, else "3.1 km". */
export function distanceLabel(m: number): string {
  return m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(1)} km`;
}

/** Hours → "3h 02m". */
export function hoursLabel(hours: number | null | undefined): string {
  const mins = Math.round((Number(hours) || 0) * 60);
  return `${Math.floor(mins / 60)}h ${String(mins % 60).padStart(2, "0")}m`;
}

/** Milliseconds on the clock → "mm:ss" (minutes keep counting past 59, as the design shows). */
export function elapsedLabel(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

export type Mood = "Good" | "Flat" | "Distressed";
export type Meals = "Ate well" | "Partial" | "Refused";
export type Mobility = "Independent" | "Assisted";
export type IncidentChoice = "No incident to report" | "Report an incident";
export type Severity = "Minor" | "Moderate" | "Reportable";
export type MedChoice = "Prompted & taken" | "Refused — coordinator notified" | "Not scheduled";

export interface ShiftDraft {
  tasks: { label: string; done: boolean }[];
  note: string;
  mood: Mood | null; meals: Meals | null; mob: Mobility | null;
  incident: IncidentChoice | null; incNote: string; sev: Severity | null;
  meds: MedChoice | null;
  km: string; transported: boolean; declared: boolean; missReason: string;
  prefilled: boolean; aiDone: boolean; translated: boolean; incTranslated: boolean;
  heard: string; heardLang: string; incHeard: string;
  /** P03: observations entered for the client's active charts, by kind (an untouched kind is not sent) */
  obs: Partial<Record<ObservationKind, KindDraft>>;
}

export function emptyDraft(tasks: string[] = []): ShiftDraft {
  return {
    tasks: tasks.map((label) => ({ label, done: false })),
    note: "", mood: null, meals: null, mob: null, incident: null, incNote: "", sev: null, meds: null,
    km: "", transported: false, declared: false, missReason: "",
    prefilled: false, aiDone: false, translated: false, incTranslated: false, heard: "", heardLang: "", incHeard: "",
    obs: {},
  };
}

/** The design's "AI assist": a draft note written from what the worker has recorded so far. */
export function composeDraft(first: string, d: Pick<ShiftDraft, "tasks" | "mood" | "meals" | "mob" | "meds">): string {
  const done = d.tasks.filter((t) => t.done).map((t) => t.label.toLowerCase());
  const missed = d.tasks.filter((t) => !t.done).map((t) => t.label.toLowerCase());
  const parts: string[] = [];
  parts.push(`${first} received support with ${done.length ? done.join(", ") : "the rostered supports"}.`);
  if (missed.length) parts.push(`Not completed this shift: ${missed.join(", ")}.`);
  if (d.mood) parts.push(`${first}’s mood appeared ${d.mood.toLowerCase()}${d.meals ? ` and meals were noted as “${d.meals.toLowerCase()}”` : ""}.`);
  if (d.mob) parts.push(`Mobility was ${d.mob.toLowerCase()} throughout.`);
  if (d.meds) parts.push(`Medication: ${d.meds.toLowerCase()}.`);
  parts.push("No concerns to escalate beyond this note.");
  return parts.join(" ");
}

/**
 * The design's step-2 → step-4 skip: read the note and pre-complete wellbeing, incidents, medication
 * and the declaration. Returns the fields to set and whether step 3 can be skipped (no incident
 * mentioned).
 */
export function prefillFromNote(note: string, current: Pick<ShiftDraft, "meals">): { patch: Partial<ShiftDraft>; skip: boolean } | null {
  const n = (note || "").toLowerCase();
  if (!n.trim()) return null;
  const patch: Partial<ShiftDraft> = { prefilled: true };
  patch.mood = /distress|upset|agitat|unsettl/.test(n) ? "Distressed" : /flat|tired|withdraw|low/.test(n) ? "Flat" : "Good";
  patch.meals = /refus/.test(n) ? "Refused" : /(partial|some of|picked at)/.test(n) ? "Partial" : /(ate|meal|lunch|supper|dinner|breakfast)/.test(n) ? "Ate well" : current.meals || "Ate well";
  patch.mob = /(standby|supervis|assist|support(ed)? (in|with))/.test(n) && /(shower|transfer|walk|mobil)/.test(n) ? "Assisted" : "Independent";
  const incidentMentioned = /(incident|fall|fell|injur|hit|hurt|emergency)/.test(n);
  if (!incidentMentioned) patch.incident = "No incident to report";
  if (/(medication|medicine|meds|tablet|webster)/.test(n)) patch.meds = /refus/.test(n) ? "Refused — coordinator notified" : "Prompted & taken";
  patch.declared = true;
  return { patch, skip: !incidentMentioned };
}

/** What blocks "Submit & check out". */
export function cantSubmit(d: Pick<ShiftDraft, "declared" | "tasks" | "missReason">): boolean {
  const missed = d.tasks.filter((t) => !t.done).length;
  return !d.declared || (missed > 0 && !d.missReason.trim());
}

export function prefillSummary(d: ShiftDraft): string {
  const km = parseFloat(d.km) || 0;
  return [
    d.mood ? `Mood: ${d.mood}` : null,
    d.meals ? `Meals: ${d.meals.toLowerCase()}` : null,
    d.mob ? `Mobility: ${d.mob.toLowerCase()}` : null,
    d.incident === "No incident to report" ? "No incidents" : null,
    d.meds ? `Medication: ${d.meds.toLowerCase()}` : null,
    km ? `${km.toFixed(1)} km travel` : null,
    "Declared",
  ].filter(Boolean).join(" · ");
}

/** Wizard answers → the complete-shift RPC arguments. */
export function toCompletePayload(d: ShiftDraft) {
  const wellbeing: Record<string, string> = {};
  if (d.mood) wellbeing.mood = d.mood.toLowerCase();
  if (d.meals) wellbeing.meals = d.meals.toLowerCase();
  if (d.mob) wellbeing.mobility = d.mob.toLowerCase();
  const km = d.km.trim() === "" ? null : Number(d.km);
  return {
    _note: d.note.trim(),
    _wellbeing: wellbeing,
    _km: km != null && Number.isFinite(km) ? km : null,
    _declared: d.declared,
    _incident: d.incident === "Report an incident"
      ? { severity: (d.sev ?? "Minor").toLowerCase(), type: "other", description: d.incNote.trim() }
      : null,
    _supports: d.tasks.length ? d.tasks.map((t) => ({ label: t.label, done: t.done })) : null,
    _missed_reason: d.tasks.some((t) => !t.done) ? d.missReason.trim() : null,
    _medication: d.meds,
    _transported: d.transported,
  };
}

const DRAFT_KEY = (shiftId: string) => `pc_wm_shift_${shiftId}`;

export function loadShiftDraft(shiftId: string, tasks: string[]): ShiftDraft {
  try {
    const raw = localStorage.getItem(DRAFT_KEY(shiftId));
    if (raw) {
      const d = { ...emptyDraft(tasks), ...(JSON.parse(raw) as Partial<ShiftDraft>) };
      // keep ticks for tasks that still exist; add any new ones
      const prev = new Map(d.tasks.map((t) => [t.label, t.done]));
      d.tasks = tasks.map((label) => ({ label, done: prev.get(label) ?? false }));
      return d;
    }
  } catch { /* storage unavailable */ }
  return emptyDraft(tasks);
}

export function saveShiftDraft(shiftId: string, d: ShiftDraft) {
  try { localStorage.setItem(DRAFT_KEY(shiftId), JSON.stringify(d)); } catch { /* storage unavailable */ }
}

export function clearShiftDraft(shiftId: string) {
  try { localStorage.removeItem(DRAFT_KEY(shiftId)); } catch { /* storage unavailable */ }
}

/**
 * Where the worker goes for a shift: the place the office recorded when the support happens away from the
 * participant's address (#182), else the participant's address.
 */
export function shiftPlace(homeAddress: string | null | undefined, servicePlace: string | null | undefined): string | null {
  return servicePlace ? `Support in ${servicePlace}` : homeAddress ?? null;
}

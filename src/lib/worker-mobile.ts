// Worker mobile app (/m) — Worker design: Today, Work (roster + offers) and the shift completion
// wizard. The app signs in with a PIN-backed session token, so every call goes through the
// worker_mobile_* functions (supabase/migrations/20260926140000_worker_mobile_app.sql).
// Worker-facing copy never mentions AI (design handoff rule).

export interface CompletionDraft {
  note: string;
  mood: "" | "good" | "okay" | "low";
  meals: "" | "all" | "some" | "none";
  mobility: "" | "usual" | "reduced";
  incident: boolean;
  incidentSeverity: "minor" | "moderate" | "reportable";
  incidentType: string;
  incidentDescription: string;
  km: string;
  declared: boolean;
}

export const EMPTY_DRAFT: CompletionDraft = {
  note: "", mood: "", meals: "", mobility: "", incident: false, incidentSeverity: "minor", incidentType: "other",
  incidentDescription: "", km: "", declared: false,
};

export const COMPLETION_STEPS = ["Note", "Wellbeing", "Travel & sign-off"] as const;

/** Problems blocking each step (index-aligned with COMPLETION_STEPS). */
export function completionProblems(d: CompletionDraft): string[][] {
  const note = d.note.trim();
  const km = d.km.trim() === "" ? null : Number(d.km);
  return [
    note.length < 20 ? ["Write at least a couple of sentences about the support you gave (20+ characters)."] : [],
    d.incident && d.incidentDescription.trim().length < 20 ? ["Describe what happened (20+ characters)."] : [],
    [
      ...(km != null && (!Number.isFinite(km) || km < 0 || km > 1000) ? ["Kilometres must be between 0 and 1000."] : []),
      ...(!d.declared ? ["Confirm the declaration."] : []),
    ],
  ];
}

export function toCompletionPayload(d: CompletionDraft) {
  const wellbeing: Record<string, string> = {};
  if (d.mood) wellbeing.mood = d.mood;
  if (d.meals) wellbeing.meals = d.meals;
  if (d.mobility) wellbeing.mobility = d.mobility;
  return {
    _note: d.note.trim(),
    _wellbeing: wellbeing,
    _km: d.km.trim() === "" ? null : Number(d.km),
    _declared: d.declared,
    _incident: d.incident ? { severity: d.incidentSeverity, type: d.incidentType, description: d.incidentDescription.trim() } : null,
  };
}

// The wizard draft survives a reload or a dropped connection (design: offline capture must persist).
const draftKey = (shiftId: string) => `pc.worker.completion.${shiftId}`;

export function loadDraft(shiftId: string): CompletionDraft {
  try {
    const raw = localStorage.getItem(draftKey(shiftId));
    return raw ? { ...EMPTY_DRAFT, ...(JSON.parse(raw) as Partial<CompletionDraft>) } : EMPTY_DRAFT;
  } catch {
    return EMPTY_DRAFT;
  }
}

export function saveDraft(shiftId: string, d: CompletionDraft) {
  try { localStorage.setItem(draftKey(shiftId), JSON.stringify(d)); } catch { /* storage unavailable — keep going */ }
}

export function clearDraft(shiftId: string) {
  try { localStorage.removeItem(draftKey(shiftId)); } catch { /* ignore */ }
}

export interface CheckInResult { ok: boolean; attendance_id?: string; reason?: string; distance?: number; radius?: number }

export function checkInMessage(r: CheckInResult): string | null {
  if (r.ok) return null;
  if (r.reason === "outside_geofence") {
    return `You're ${r.distance} m from the client's address — check-in works within ${r.radius} m. Your coordinator has been told.`;
  }
  return "Check-in wasn't accepted.";
}

/** Server errors → what the worker can do about them. */
export function workerMobileError(e: unknown): string {
  const msg = e instanceof Error ? e.message : typeof e === "object" && e && "message" in e ? String((e as { message: unknown }).message) : String(e ?? "");
  if (msg.startsWith("compliance_blocked:")) return `You can't start shifts right now: ${msg.slice("compliance_blocked:".length)}. Contact your coordinator.`;
  // SEC7A2: one open record at a time (but for a group activity's); the server names the open shift.
  if (msg.startsWith("checked_in_elsewhere:")) {
    return `You're still checked in to another shift (${msg.slice("checked_in_elsewhere:".length)}). Clock out of it first, or ask the office to close it.`;
  }
  if (msg === "location_required") return "Turn on location to check in — check-in needs your location, and it's recorded with the check-in.";
  if (msg.startsWith("outside_geofence:")) {
    const [, dist, radius] = msg.split(":");
    return `You're ${dist} m from the client's address — check-in works within ${radius} m.`;
  }
  const map: Record<string, string> = {
    declaration_required: "Confirm the declaration to finish.",
    note_too_short: "Write a little more in your progress note (step 2).",
    missed_reason_required: "Say why the rostered supports weren’t delivered.",
    invalid_supports: "Something went wrong with the supports list — try again.",
    incident_description_too_short: "Describe what happened in a little more detail.",
    invalid_km: "Check the kilometres.",
    shift_closed: "This shift is already closed.",
    shift_not_open: "This shift can't be changed now. Call the office.",
    shift_ended: "This shift has already ended.",
    already_checked_in: "You've already checked in to this shift. Call the office if you need to leave.",
    already_reported: "The office already knows you can't work this shift.",
    invalid_kind: "Choose why you can't work the shift.",
    reason_too_long: "Keep the note under 1,000 characters.",
    outside_shift_window: "Check-in opens 2 hours before the shift starts and closes 2 hours after it ends.",
    invalid_name: "name missing",
    invalid_email: "email not valid",
    invalid_dob: "date of birth not valid",
    invalid_phone: "mobile not valid",
    email_in_use: "that email belongs to another worker",
    onboarding_closed: "onboarding has closed",
    no_account: "This needs a staff login linked to your worker record. Ask your manager to set one up.",
    manual_entries_pending: "A manual entry for this week is waiting for your manager. You can submit once it has been reviewed.",
    already_approved: "This week has already been approved.",
    week_not_finished: "You can submit this week once it is over.",
    attendance_open: "You're still checked in to a shift this week. Check out first, then submit.",
    nothing_to_submit: "There is nothing to submit for this week.",
    week_already_submitted: "That week has already been submitted. Ask your manager to return it if something is missing.",
    manual_entry_window: "Manual entries can go back 28 days at most. For anything older, ask your manager.",
    overlapping_entry: "That time overlaps another entry on the same day.",
    invalid_times: "Check the start and end times (at most 16 hours).",
    invalid_week: "Choose a week starting on a Monday.",
    not_available_in_subcontractor_space: "This part of the app is for PRTCAS staff. As a subcontractor's worker, ask your employer.",
    "Invalid or expired session": "Your session has ended — sign in again.",
    "No open attendance to clock out": "You haven't checked in to this shift yet.",
  };
  return map[msg] ?? (msg || "Something went wrong — try again.");
}

// Best-effort location — the server decides whether it's required.
export function getPosition(): Promise<{ lat: number | null; lng: number | null }> {
  return new Promise((resolve) => {
    if (typeof navigator === "undefined" || !("geolocation" in navigator)) return resolve({ lat: null, lng: null });
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude }),
      () => resolve({ lat: null, lng: null }),
      { timeout: 8000, enableHighAccuracy: true },
    );
  });
}

/** Roster rows grouped by date, in the order given. */
export function groupByDay<T extends { shift_date: string }>(rows: T[]): Array<[string, T[]]> {
  const out = new Map<string, T[]>();
  for (const r of rows) out.set(r.shift_date, [...(out.get(r.shift_date) ?? []), r]);
  return [...out.entries()];
}

// ── part 2 ────────────────────────────────────────────────────────────────────────────────────
/** Languages offered for dictation; the note is then translated to English for the record. */
export const DICTATION_LANGUAGES: Array<[string, string, string]> = [
  // [ISO 639-1 for translation, BCP-47 for speech recognition, label]
  ["en", "en-AU", "English"], ["vi", "vi-VN", "Tiếng Việt"], ["zh", "zh-CN", "中文"], ["ar", "ar-SA", "العربية"],
  ["hi", "hi-IN", "हिन्दी"], ["ne", "ne-NP", "नेपाली"], ["pa", "pa-IN", "ਪੰਜਾਬੀ"], ["tl", "fil-PH", "Filipino"],
  ["es", "es-ES", "Español"], ["el", "el-GR", "Ελληνικά"], ["it", "it-IT", "Italiano"], ["ko", "ko-KR", "한국어"],
];

export const SUPER_OPTIONS = [0, 5, 10, 20] as const;

export function bankProblems(v: { bsb: string; account: string; name: string }): string[] {
  const out: string[] = [];
  if (!/^\d{3}-?\d{3}$/.test(v.bsb.trim())) out.push("BSB is 6 digits, like 062-000.");
  if (!/^\d{5,10}$/.test(v.account.trim())) out.push("Account number is 5–10 digits.");
  if (v.name.trim().length < 2) out.push("Enter the account name.");
  return out;
}

export function superProblems(v: { fund: string; member: string; usi: string }): string[] {
  const out: string[] = [];
  if (v.fund.trim().length < 2) out.push("Enter your super fund’s name.");
  if (v.member.trim().length < 3) out.push("Enter your member number.");
  if (v.usi.trim() && !/^[A-Za-z0-9]{9,20}$/.test(v.usi.trim())) out.push("The USI is 9–20 letters and numbers.");
  return out;
}

export function leaveProblems(v: { type: string; from?: Date; to?: Date }, today = new Date()): string[] {
  const out: string[] = [];
  if (!v.type) out.push("Choose the type of leave.");
  if (!v.from) out.push("Pick the dates.");
  const d0 = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  // Sick and FDV leave can be recorded after the fact; planned leave can't start in the past.
  if (v.from && v.from < d0 && !["sick", "fdv", "personal"].includes(v.type)) out.push("Planned leave can’t start in the past.");
  return out;
}

export const isoDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/**
 * Mirrors the server's check-in window (tg_attendance_roster_guard): from 2 hours before the rostered
 * start to 2 hours after the rostered end. Device-local time — the server has the final say.
 */
export function withinShiftWindow(shiftDate: string, start: string | null, end: string | null, now = new Date()): boolean {
  if (!start || !end) return true;
  const s = new Date(`${shiftDate}T${start.slice(0, 5)}:00`);
  const e = new Date(`${shiftDate}T${end.slice(0, 5)}:00`);
  if (e <= s) e.setDate(e.getDate() + 1);
  const pad = 2 * 60 * 60 * 1000;
  return now.getTime() >= s.getTime() - pad && now.getTime() <= e.getTime() + pad;
}

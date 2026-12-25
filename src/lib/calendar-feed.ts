/**
 * Private calendar feeds (P11). A worker subscribes to their shifts, a participant (or a family member with full
 * access) to their visits and appointments, in Google, Outlook or Apple Calendar. The feed URL carries a token that the
 * server shows once and keeps only as a hash; making a new link replaces the old one, and a link can be stopped at any
 * time. The server decides who may make or stop a link (create_calendar_feed, revoke_calendar_feed).
 */
import { dbRpc } from "@/integrations/supabase/db";
import { getAppUrl } from "@/lib/auth-config";

export type CalendarKind = "worker" | "client";

export type CalendarFeedInfo = { id: string; hint: string; created_at: string; last_used_at: string | null; mine: boolean };

/**
 * Feeds are served on the app's own host (VITE_APP_URL, the canonical domain), never the database's: vercel.json
 * rewrites /calendar/<token> to the calendar-feed function, so a subscribed link survives the move off Supabase
 * (only the rewrite's target changes).
 */
export const CALENDAR_FEED_PATH = "/calendar";

/** The https URL a calendar app subscribes to. */
export function calendarFeedUrl(token: string, base: string = getAppUrl()): string {
  return `${base.replace(/\/+$/, "")}${CALENDAR_FEED_PATH}/${encodeURIComponent(token)}.ics`;
}

export function calendarFeedError(message: string | null | undefined): string {
  const m = message ?? "";
  if (/calendar_feed_not_allowed/.test(m)) return "You can't manage this calendar's link.";
  if (/calendar_feed_rate_limited/.test(m)) return "Too many new links in the last hour. Try again later.";
  if (/calendar_feed_not_found/.test(m)) return "That link has already gone.";
  if (/telehealth_link_staff_only/.test(m)) return "Only the office can set a video call link.";
  if (/telehealth_link_invalid/.test(m)) return "The telehealth link must be an https:// web address.";
  return m || "Something went wrong.";
}

async function call<T>(fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await dbRpc<T>(fn, args);
  if (error) throw new Error(calendarFeedError(error.message));
  return data as T;
}

export const calendarFeedApi = {
  list: (kind: CalendarKind, subjectId: string) =>
    call<CalendarFeedInfo[]>("calendar_feeds_for", { p_kind: kind, p_subject: subjectId }),
  create: (kind: CalendarKind, subjectId: string) =>
    call<{ id: string; token: string; hint: string }>("create_calendar_feed", { p_kind: kind, p_subject: subjectId }),
  revoke: (feedId: string) => call<void>("revoke_calendar_feed", { p_feed_id: feedId }),
};

/** A telehealth link the app will open: https only (the server holds the same rule, _is_telehealth_url). */
export function isTelehealthUrl(url: string | null | undefined): boolean {
  // eslint-disable-next-line no-control-regex
  if (!url || url.length > 2048 || /[\u0000-\u001f\u007f]/.test(url)) return false;
  return /^https:\/\/([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}(:[0-9]{1,5})?([/?#][^\s<>"'`\\]*)?$/i.test(url);
}

/** The host a telehealth link opens, shown beside "Join" so a look-alike address stands out. */
export function telehealthHost(url: string | null | undefined): string {
  try {
    return url ? new URL(url).hostname : "";
  } catch {
    return "";
  }
}

/** A clinic appointment's video link, kept apart from the appointment: the office sets and reads it (P11). */
export const appointmentTelehealthApi = {
  forAppointments: (ids: string[]) =>
    call<Record<string, string>>("clinical_appointment_telehealth_for", { p_appointment_ids: ids }),
  set: (appointmentId: string, url: string | null) =>
    call<void>("set_clinical_appointment_telehealth", { p_appointment_id: appointmentId, p_url: url }),
};

/**
 * What a shift update writes for its telehealth link: the form's value when the shift was loaded with its link or the
 * office typed one, otherwise nothing, so an edit never wipes a link the form did not see.
 */
export function telehealthPatch(shift: object, formValue: string): { telehealth_url?: string | null } {
  const v = formValue.trim();
  return "telehealth_url" in shift || v ? { telehealth_url: v || null } : {};
}

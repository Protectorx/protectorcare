// The referral register and its first-contact timer (R03). The database
// (supabase/migrations/20261225094100_referral_first_contact_timer.sql) is the source of truth: it sets the due day
// (the third business day after the local day of arrival, skipping weekends and the organisation's holidays), stops
// the timer and refuses what is not allowed. src/test/referrals.test.tsx pins these lists to it.

export const REFERRAL_SOURCES = [
  "web_form", "self", "family_carer", "support_coordinator", "lac_ndia", "my_aged_care", "hospital_health",
  "gp_allied_health", "other_provider", "other",
] as const;
export type ReferralSource = (typeof REFERRAL_SOURCES)[number];
export const SOURCE_LABEL: Record<ReferralSource, string> = {
  web_form: "Web form", self: "Self-referral", family_carer: "Family or carer", support_coordinator: "Support coordinator",
  lac_ndia: "LAC or NDIA", my_aged_care: "My Aged Care", hospital_health: "Hospital or health service",
  gp_allied_health: "GP or allied health", other_provider: "Another provider", other: "Other",
};
/** What staff choose from when logging a referral (a web-form referral arrives by itself). */
export const LOGGED_SOURCES = REFERRAL_SOURCES.filter((s) => s !== "web_form");

export const REFERRAL_STATUSES = ["new", "contacted", "accepted", "declined", "withdrawn"] as const;
export type ReferralStatus = (typeof REFERRAL_STATUSES)[number];
export const REFERRAL_STATUS_LABEL: Record<ReferralStatus, string> = {
  new: "Awaiting first contact", contacted: "Contacted", accepted: "Accepted", declined: "Declined", withdrawn: "Withdrawn",
};

export const CONTACT_METHODS = ["phone", "sms", "email", "in_person", "video", "other"] as const;
export type ContactMethod = (typeof CONTACT_METHODS)[number];
export const CONTACT_METHOD_LABEL: Record<ContactMethod, string> = {
  phone: "Phone", sms: "Text message", email: "Email", in_person: "In person", video: "Video call", other: "Other",
};

export const DECLINE_REASONS = [
  "no_capacity", "outside_service_area", "service_not_offered", "not_eligible", "unable_to_contact", "person_declined",
  "referred_elsewhere", "other", "rejected_in_inbox",
] as const;
export type DeclineReason = (typeof DECLINE_REASONS)[number];
/** What staff choose from when declining (a rejection in the Submissions Inbox is the inbox's own). */
export const STAFF_DECLINE_REASONS = DECLINE_REASONS.filter((r) => r !== "rejected_in_inbox");
export const DECLINE_REASON_LABEL: Record<DeclineReason, string> = {
  no_capacity: "No capacity", outside_service_area: "Outside our service area", service_not_offered: "Service not offered",
  not_eligible: "Not eligible", unable_to_contact: "Unable to contact", person_declined: "The person declined",
  referred_elsewhere: "Referred elsewhere", other: "Other (say why)", rejected_in_inbox: "Rejected in the Submissions Inbox",
};

export const REFERRAL_EVENT_LABEL: Record<string, string> = {
  received: "Received", updated: "Details changed", first_contact: "First contact", contact: "Contact",
  linked: "Client record linked", accepted: "Accepted",
  declined: "Declined", withdrawn: "Withdrawn", reopened: "Reopened",
};

export interface Referral {
  id: string; source: ReferralSource; submission_id: string | null; received_at: string; received_on: string; due_on: string;
  referrer_name: string | null; referrer_org: string | null; referrer_phone: string | null; referrer_email: string | null;
  person_name: string; person_phone: string | null; person_email: string | null; contact_preferences: string | null;
  funding: string; services: string[]; suburb: string | null; postcode: string | null; notes: string | null;
  status: ReferralStatus; first_contact_at: string | null; first_contact_method: ContactMethod | null;
  responded_at: string | null; responded_on: string | null; decided_at: string | null; decline_reason: DeclineReason | null;
  decision_note: string | null; client_id: string | null; waitlist_id: string | null; created_at: string;
}

export type TimerTone = "overdue" | "due" | "waiting" | "on_time" | "late" | "none";

/**
 * Where a referral stands against its timer, in words, on `today` (the organisation's yyyy-mm-dd).
 * Waiting: due later, due today, or overdue. Answered (first contact, or a decline before contact): on time or late.
 */
export function timerState(
  r: Pick<Referral, "status" | "due_on" | "responded_on"> & Partial<Pick<Referral, "decided_at" | "decline_reason">>, today: string,
): { tone: TimerTone; label: string } {
  if (r.responded_on) {
    return r.responded_on <= r.due_on ? { tone: "on_time", label: "Answered on time" } : { tone: "late", label: "Answered late" };
  }
  if (r.status === "declined" && r.decline_reason === "rejected_in_inbox") return { tone: "none", label: "Rejected in the inbox" };
  if (r.status !== "new") {
    // withdrawn with no contact: a miss when it was withdrawn after its due day (the day it was recorded, locally)
    const day = r.decided_at ? new Date(r.decided_at).toLocaleDateString("en-CA") : null;
    return day && day > r.due_on ? { tone: "late", label: "Withdrawn after it was due" } : { tone: "none", label: "Withdrawn before contact" };
  }
  if (r.due_on < today) return { tone: "overdue", label: `Overdue: was due ${fmtDay(r.due_on)}` };
  if (r.due_on === today) return { tone: "due", label: "Due today" };
  return { tone: "waiting", label: `Due ${fmtDay(r.due_on)}` };
}

/** Waiting referrals first, the most urgent first; then the rest, newest first. */
export function sortReferrals<T extends Pick<Referral, "status" | "due_on" | "received_at">>(rows: T[]): T[] {
  const waiting = (r: T) => (r.status === "new" ? 0 : r.status === "contacted" ? 1 : 2);
  return [...rows].sort((a, b) => waiting(a) - waiting(b)
    || (waiting(a) === 0 ? a.due_on.localeCompare(b.due_on) : b.received_at.localeCompare(a.received_at)));
}

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

/** What is wrong with the logging form, in words; empty when it can be saved. */
export function referralProblems(f: {
  id: string | null; source: string; person_name: string; person_email: string; referrer_email: string; postcode: string; received_at: string;
}, now: Date): string[] {
  const out: string[] = [];
  if (!f.id && !f.source) out.push("Choose who referred the person.");
  if (!f.person_name.trim()) out.push("Enter the person's name.");
  if (f.person_email.trim() && !EMAIL.test(f.person_email.trim())) out.push("The person's email address is not valid.");
  if (f.referrer_email.trim() && !EMAIL.test(f.referrer_email.trim())) out.push("The referrer's email address is not valid.");
  if (f.postcode.trim() && !/^[0-9]{4}$/.test(f.postcode.trim())) out.push("A postcode is four digits.");
  if (!f.id && f.received_at) {
    const at = new Date(f.received_at).getTime();
    if (Number.isNaN(at)) out.push("When it arrived is not a valid time.");
    else if (at > now.getTime() + 5 * 60_000) out.push("A referral cannot arrive in the future.");
    else if (at < now.getTime() - 90 * 86_400_000) out.push("Log referrals that arrived in the last 90 days.");
  }
  return out;
}

export function fmtDay(d: string): string {
  return new Date(`${d}T00:00:00`).toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short" });
}

export interface ReportCounts {
  received: number; contacted_on_time: number; contacted_late: number; declined_on_time: number; declined_late: number;
  withdrawn_before_contact: number; withdrawn_after_due: number; rejected_in_inbox: number; open_in_time: number; open_overdue: number;
  median_business_days: number | null;
  on_time_rate: number | null;
}
export interface FirstContactReport {
  from: string; to: string; today: string; totals: ReportCounts; by_source: (ReportCounts & { source: ReferralSource })[];
}

/** "75%" for 0.75; a dash when nothing was answered or overdue. */
export function pct(rate: number | null | undefined): string {
  return rate === null || rate === undefined ? "-" : `${Math.round(Number(rate) * 100)}%`;
}

/** The report periods offered: this month, last month, the last 90 days (yyyy-mm-dd, local). */
export function reportPeriod(kind: "this_month" | "last_month" | "last_90", today: string): { from: string; to: string } {
  const [y, m] = today.split("-").map(Number);
  const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  if (kind === "this_month") return { from: iso(new Date(y, m - 1, 1)), to: today };
  if (kind === "last_month") return { from: iso(new Date(y, m - 2, 1)), to: iso(new Date(y, m - 1, 0)) };
  const t = new Date(`${today}T00:00:00`);
  return { from: iso(new Date(t.getFullYear(), t.getMonth(), t.getDate() - 89)), to: today };
}

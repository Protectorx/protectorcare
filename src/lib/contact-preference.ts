// A client's contact-channel preference (clients.contact_channel_preference) and client alerts, as the screens show
// them. The rule mirrors public.contact_channel_allowed in the database (20261223140200), which is what the SMS and
// email services enforce: with a preference, contact only by that channel; "written" (no calls or texts) allows email.

export type ContactChannel = "phone" | "sms" | "email";
export type ContactPreference = ContactChannel | "written";

export const CONTACT_PREFERENCES: readonly { value: ContactPreference; label: string; hint: string }[] = [
  { value: "phone", label: "Phone call", hint: "Call them. No texts or emails." },
  { value: "sms", label: "Text message", hint: "Text them. No emails." },
  { value: "email", label: "Email", hint: "Email them. No texts." },
  { value: "written", label: "Written only", hint: "Email or post. No phone calls or texts." },
];

const CHANNEL_NOUN: Record<ContactChannel, string> = { phone: "a phone call", sms: "a text message", email: "an email" };

export function isContactPreference(v: unknown): v is ContactPreference {
  return v === "phone" || v === "sms" || v === "email" || v === "written";
}

export function preferenceLabel(pref: string | null | undefined): string | null {
  return CONTACT_PREFERENCES.find((p) => p.value === pref)?.label ?? null;
}

export function contactChannelAllowed(pref: string | null | undefined, channel: ContactChannel): boolean {
  if (!isContactPreference(pref)) return true;
  return pref === channel || (pref === "written" && channel === "email");
}

/** What a staff screen says before contacting the client by `channel`, or null when it honours the preference. */
export function preferenceWarning(pref: string | null | undefined, channel: ContactChannel, name?: string | null): string | null {
  if (contactChannelAllowed(pref, channel)) return null;
  const who = name?.trim() || "This client";
  const how = pref === "written" ? "in writing only (email or post), with no phone calls or texts" : `by ${preferenceLabel(pref)!.toLowerCase()}`;
  return `${who} asked to be contacted ${how}. Don't send ${CHANNEL_NOUN[channel]}.`;
}

// ---- alerts ---------------------------------------------------------------------------------------------------------

export type AlertLevel = "critical" | "warning" | "info";
export interface ClientAlertItem {
  kind: "allergy" | "alert" | "practice" | "plan" | "condition" | "need" | "contact";
  level: AlertLevel;
  label: string;
  title: string;
  detail: string | null;
  /** Hand-written alerts staff keep from workers; only in staff lists. */
  office_only?: boolean;
}
export interface ClientAlertSummary {
  alerts: ClientAlertItem[];
  contact_preference: ContactPreference | null;
  contact_preference_note: string | null;
}

export const ALERT_CATEGORIES = [
  { value: "risk", label: "Risk" },
  { value: "behaviour", label: "Behaviour" },
  { value: "medical", label: "Medical" },
  { value: "safety", label: "Safety" },
  { value: "home", label: "Home access" },
  { value: "communication", label: "Communication" },
  { value: "other", label: "Note" },
] as const;

export const ALERT_LEVELS = [
  { value: "critical", label: "Critical" },
  { value: "warning", label: "Warning" },
  { value: "info", label: "Information" },
] as const;

/** The alerts that must be read before check-in: critical ones. */
export function criticalAlerts(alerts: readonly ClientAlertItem[] | null | undefined): ClientAlertItem[] {
  return (alerts ?? []).filter((a) => a.level === "critical");
}

// Email Campaigns — server: 20261002060100_email_campaign_sending.sql.
// Campaigns go out through the email queue as 'crm' mail (tenant sending domain, reputation guard /
// held mail, suppression list, List-Unsubscribe), with an unsubscribe link in every body.

export type CampaignAudience = "clients" | "partners" | "leads";
export type CampaignStatus = "draft" | "scheduled" | "sent" | "cancelled" | "failed";

export const AUDIENCE_OPTIONS: { value: CampaignAudience; label: string; hint: string }[] = [
  { value: "clients", label: "Clients", hint: "Active participants with an email address" },
  { value: "partners", label: "Partners & contacts", hint: "GPs, allied health, planners, coordinators" },
  { value: "leads", label: "Leads", hint: "Enquiries in CRM" },
];

export interface DeliveryCounts {
  queued: number;
  skipped_suppressed: number;
  pending: number;
  sent: number;
  held: number;
  failed: number;
  bounced: number;
  complained: number;
  suppressed_at_send: number;
  duplicate: number;
}

export interface EmailCampaign {
  id: string;
  name: string;
  subject: string | null;
  body_html: string | null;
  status: CampaignStatus;
  audiences: CampaignAudience[];
  scheduled_at: string | null;
  sent_at: string | null;
  recipient_count: number;
  suppressed_count: number;
  last_error: string | null;
  test_sent_at: string | null;
  test_sent_to: string | null;
  created_at: string;
  delivery: DeliveryCounts | null;
}

export interface AudienceCounts {
  clients: number;
  partners: number;
  leads: number;
  unique: number;
  suppressed: number;
  deliverable: number;
}

export type RecipientState =
  | "pending" | "sent" | "held" | "failed" | "bounced" | "complained" | "suppressed" | "duplicate" | "skipped_suppressed";

export interface CampaignRecipient {
  email: string;
  source: "client" | "partner" | "lead" | "test";
  is_test: boolean;
  outcome: "queued" | "suppressed";
  state: RecipientState | null;
  detail: string | null;
  updated_at: string | null;
  created_at: string;
}

export interface CampaignReport {
  counts: DeliveryCounts;
  total: number;
  recipients: CampaignRecipient[];
}

export const STATUS_LABEL: Record<CampaignStatus, string> = {
  draft: "Draft",
  scheduled: "Scheduled",
  sent: "Sent",
  cancelled: "Cancelled",
  failed: "Failed",
};

export const STATE_LABEL: Record<RecipientState, string> = {
  pending: "Waiting in queue",
  sent: "Delivered to mail server",
  held: "Held (domain paused)",
  failed: "Failed",
  bounced: "Bounced",
  complained: "Marked as spam",
  suppressed: "Suppressed at send",
  duplicate: "Duplicate dropped",
  skipped_suppressed: "Skipped (unsubscribed / bounced before)",
};

const ERRORS: Record<string, string> = {
  not_authorised: "Only your organisation's admins and managers can run email campaigns.",
  name_required: "Give the campaign a name.",
  reserved_name: "Names starting “[SMS]” belong to SMS Marketing — choose another name.",
  campaign_not_found: "That campaign no longer exists.",
  campaign_locked: "A scheduled or sent campaign can't be edited. Unschedule it first.",
  campaign_not_sendable: "This campaign has already been sent or cancelled.",
  subject_required: "Add a subject before sending.",
  body_required: "Add the email body before sending.",
  content_required: "Add a subject and body first.",
  audience_required: "Choose who should receive it.",
  audience_empty: "Nobody in the chosen audiences can receive email (no addresses, or all unsubscribed).",
  audience_too_large: "That audience is over the 5,000-recipient limit for one campaign. Narrow the audience.",
  invalid_audience: "Choose from clients, partners and leads.",
  schedule_too_soon: "Pick a time at least 5 minutes from now — or send now.",
  schedule_too_far: "Pick a time within the next year.",
  not_scheduled: "This campaign isn't scheduled.",
  no_login_email: "Your account has no email address to send a test to.",
  test_address_suppressed: "Your address is on the suppression list (unsubscribed, bounced or complained), so it can't receive a test.",
  test_rate_limited: "Wait a minute between test sends.",
  not_an_email_campaign: "SMS drafts can't be sent as email.",
  campaign_state_protected: "Schedule and send from Email Campaigns.",
  // board task CFG2: the unsubscribe link needs the app's address, which the platform owner sets
  app_url_not_configured: "Email can't be sent yet: the platform's web address isn't set up, so the unsubscribe link can't be built. Ask the platform owner to set it.",
};

/** Server error text → plain words. Unknown messages pass through. */
export function campaignError(message: string | null | undefined): string {
  const m = message ?? "";
  for (const k of Object.keys(ERRORS)) if (m.includes(k)) return ERRORS[k];
  return m || "Something went wrong — please try again.";
}

/**
 * Is outbound email set up? From Settings → Email domain's configuration check (tenant-email-domain
 * `config`: are the platform's Amazon SES credentials set — the same check the email queue makes before
 * it sends anything). Without them nothing leaves the queue, and queued mail that isn't sent within the
 * queue's time limit (an hour by default) is dropped, so it would not go out later either.
 */
export type DeliveryReadiness = "checking" | "ready" | "not_configured" | "unknown";

export function deliveryReadiness(q: { data?: { ses_configured?: boolean } | null; isError?: boolean }): DeliveryReadiness {
  if (q.data) return q.data.ses_configured === true ? "ready" : "not_configured";
  return q.isError ? "unknown" : "checking";
}

export const EMAIL_NOT_SET_UP =
  "Outbound email isn't set up for this platform (Amazon SES is not configured), so no email is being delivered. " +
  "Queued email that isn't sent within an hour is dropped, so it would not go out later either.";

/** Why sending (now, or a test) is refused on this page; null when it may go ahead. */
export function sendBlockedReason(readiness: DeliveryReadiness): string | null {
  return readiness === "not_configured"
    ? "Email isn't set up for this platform (Amazon SES), so nothing would be delivered. Contact ProtectorCare support."
    : null;
}

/** The toast after Send now — success only when we know the mail can actually leave. */
export function sendNowMessage(r: { queued: number; suppressed: number }, readiness: DeliveryReadiness): { tone: "success" | "warning"; text: string } {
  const base = `Queued ${r.queued} email${r.queued === 1 ? "" : "s"}${r.suppressed ? ` · ${r.suppressed} skipped (unsubscribed or bounced)` : ""}.`;
  if (readiness === "ready") return { tone: "success", text: `${base} Delivery updates as the queue sends.` };
  if (readiness === "not_configured") return { tone: "warning", text: `${base} None of it will be delivered: outbound email isn't set up (Amazon SES is not configured).` };
  return { tone: "warning", text: `${base} Couldn't confirm that outbound email is set up — check the Delivery column before relying on it.` };
}

/** The toast after Test to me. */
export function testSendMessage(to: string, readiness: DeliveryReadiness): { tone: "success" | "warning"; text: string } {
  if (readiness === "ready") return { tone: "success", text: `Test queued to ${to}. It arrives once the email queue sends it (usually within a minute).` };
  if (readiness === "not_configured") return { tone: "warning", text: `Test queued to ${to}, but it won't arrive: outbound email isn't set up (Amazon SES is not configured).` };
  return { tone: "warning", text: `Test queued to ${to}. Couldn't confirm that outbound email is set up, so it may not arrive.` };
}

/** One line summarising what happened to a sent campaign's mail. Never claims delivery it can't see. */
export function deliverySummary(d: DeliveryCounts | null, readiness: DeliveryReadiness = "ready"): string {
  if (!d) return "Not sent";
  const parts: string[] = [];
  if (d.sent) parts.push(`${d.sent} delivered`);
  if (d.pending) parts.push(readiness === "not_configured" ? `${d.pending} waiting in queue — not being sent (email isn't set up)` : `${d.pending} waiting in queue`);
  if (d.held) parts.push(`${d.held} held`);
  const failed = d.failed + d.bounced + d.complained + d.suppressed_at_send;
  if (failed) parts.push(`${failed} not delivered`);
  if (d.skipped_suppressed) parts.push(`${d.skipped_suppressed} skipped (unsubscribed)`);
  return parts.length ? parts.join(" · ") : "Nothing queued";
}

/** Can this campaign still be edited / scheduled / sent? */
export function isEditable(status: CampaignStatus): boolean {
  return status === "draft" || status === "failed" || status === "cancelled";
}

/** datetime-local value → ISO, or null when empty / invalid. */
export function localInputToIso(value: string): string | null {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

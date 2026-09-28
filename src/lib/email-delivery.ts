// Truthful delivery status for emails staff can re-send (payslips, family-portal access).
// Server truth: public.email_delivery_status() — the newest email_send_log row of the latest
// request for each record. "Sent" means our mail provider (SES) accepted it; nothing here claims
// the recipient read it.

export type EmailRefType = "payroll_entry" | "family_portal_user";

export interface EmailDeliveryRow {
  ref_id: string;
  message_id: string | null;
  status: string | null;
  error_message: string | null;
  resend: boolean;
  recipient_email: string | null;
  requested_at: string | null;
  status_at: string | null;
}

export type EmailTone = "neutral" | "pending" | "success" | "danger";

export interface EmailDeliveryView {
  label: string;
  tone: EmailTone;
  detail: string;
}

/**
 * One row (or none) → what the UI says. `deliveryConfigured` is false when the last function call
 * reported SES as unconfigured: queued mail then cannot leave, and the label must say so.
 */
/** A message still in flight this long after its last state change is stuck, not "about a minute" away. */
export const EMAIL_STUCK_AFTER_MS = 30 * 60 * 1000;

export function describeEmailDelivery(
  row: EmailDeliveryRow | null | undefined, deliveryConfigured?: boolean, now: number = Date.now(),
): EmailDeliveryView {
  if (!row || !row.status) return { label: "Not sent", tone: "neutral", detail: "No email has been requested yet." };
  const when = row.status_at ? new Date(row.status_at).toLocaleString("en-AU") : "";
  const to = row.recipient_email ? ` to ${row.recipient_email}` : "";
  const again = row.resend ? " (re-send)" : "";
  const stuck = ["pending", "failed", "rate_limited"].includes(row.status) && deliveryConfigured !== false
    && !!row.status_at && now - new Date(row.status_at).getTime() > EMAIL_STUCK_AFTER_MS;
  if (stuck) {
    return {
      label: "Not sent yet", tone: "danger",
      detail: `Requested${to}${again} but still not sent${when ? ` (last update ${when})` : ""}${row.error_message ? `: ${row.error_message}` : ""}. Outbound email may not be configured or the mail queue is not running.`,
    };
  }
  switch (row.status) {
    case "pending":
      return deliveryConfigured === false
        ? { label: "Queued — email not configured", tone: "danger", detail: `Queued${to}${again}, but outbound email is not configured yet, so it cannot be delivered.` }
        : { label: "Queued", tone: "pending", detail: `Queued${to}${again}${when ? ` at ${when}` : ""}. It goes out on the next queue run (about a minute).` };
    case "failed":
      return { label: "Retrying", tone: "pending", detail: `The last attempt${to} failed and will be retried automatically${row.error_message ? `: ${row.error_message}` : "."}` };
    case "rate_limited":
      return { label: "Queued (rate limited)", tone: "pending", detail: `The mail provider asked us to slow down; it will be retried${to}.` };
    case "sent":
      return { label: "Sent", tone: "success", detail: `Handed to the mail provider${to}${again}${when ? ` at ${when}` : ""}.` };
    case "dlq":
      return { label: "Failed", tone: "danger", detail: `Not delivered${to}${row.error_message ? `: ${row.error_message}` : "."} Use Resend to try again.` };
    case "suppressed":
      return { label: "Blocked", tone: "danger", detail: `Not sent${to}: the address is on the suppression list (bounced, complained or unsubscribed).` };
    case "bounced":
      return { label: "Bounced", tone: "danger", detail: `The receiving server rejected it${to}. Check the email address.` };
    case "complained":
      return { label: "Marked as spam", tone: "danger", detail: `The recipient reported it as spam${to}.` };
    case "duplicate":
      return { label: "Already sent", tone: "success", detail: "This email had already been sent, so the duplicate was dropped. Use Resend to send it again." };
    default:
      return { label: row.status, tone: "neutral", detail: row.error_message ?? "" };
  }
}

/** Result of deliver-payslips / send-family-access, in words a toast can show. */
export function describeSendOutcome(r: {
  status?: string; enqueued?: number; already_sent?: number; already_queued?: number;
  skipped_no_email?: number; failed?: number; delivery_configured?: boolean;
} | null | undefined): { ok: boolean; message: string } {
  if (!r) return { ok: false, message: "No response from the server." };
  const notConfigured = r.delivery_configured === false ? " Outbound email is not configured yet, so it will not be delivered until it is." : "";
  if (r.status === "already_sent") return { ok: true, message: "Already sent — use Resend to send it again." };
  if (r.status === "already_queued") return { ok: true, message: `Already queued.${notConfigured}` };
  if (r.status === "queued") return { ok: true, message: `Email queued.${notConfigured}` };
  const parts: string[] = [];
  if (r.enqueued) parts.push(`${r.enqueued} queued`);
  if (r.already_sent) parts.push(`${r.already_sent} already sent`);
  if (r.already_queued) parts.push(`${r.already_queued} already queued`);
  if (r.skipped_no_email) parts.push(`${r.skipped_no_email} with no email address`);
  if (r.failed) parts.push(`${r.failed} could not be queued`);
  return { ok: !r.failed, message: `${parts.join(", ") || "Nothing to send"}.${notConfigured}` };
}

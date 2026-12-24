// Pure mapping from a send-sms response to the billing_grace_notices status (vitest loads this).
//
// send-sms answers 200 { success: true, status } when Twilio ACCEPTED the message (queued / sent). That
// is not delivery, so the notice records 'sent' with Twilio's status in the detail. A suppressed number
// (the tenant's STOP list) is 'suppressed'. Anything else is a failure: 'pending' (retried by the next
// run, at most 3 attempts in total) for errors that may pass, 'failed' for ones that won't.

export interface SendSmsInvoke {
  ok: boolean;
  status: number;
  data: { success?: boolean; skipped?: boolean; reason?: string; preference?: string; status?: string; sid?: string; replayed?: boolean; error?: string } | null;
  error: string | null;
}

export type GraceSmsOutcome = { status: "sent" | "suppressed" | "failed" | "pending"; detail: string };

const PERMANENT = new Set(["invalid_to", "missing_fields", "message_too_long", "tenant_not_found", "tenant_id_required", "recipient_opted_out_at_twilio"]);

export function smsOutcome(r: SendSmsInvoke): GraceSmsOutcome {
  const d = r.data ?? {};
  if (r.ok && d.success === true) {
    return { status: "sent", detail: `twilio ${d.status ?? "accepted"}${d.replayed ? " (replayed)" : ""}${d.sid ? ` ${d.sid}` : ""}` };
  }
  if (r.ok && d.skipped && d.reason === "suppressed") return { status: "suppressed", detail: "number opted out (STOP)" };
  // The number is a client's who asked not to be texted (contact preference): final, not worth retrying.
  if (r.ok && d.skipped && d.reason === "contact_preference") {
    return { status: "suppressed", detail: `client asked not to be texted (prefers ${d.preference ?? "another channel"})` };
  }
  const code = d.error ?? "";
  const detail = r.error ?? (code || `send-sms HTTP ${r.status}`);
  if (PERMANENT.has(code) || r.status === 409) return { status: "failed", detail };
  return { status: "pending", detail };
}

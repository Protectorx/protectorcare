import { supabase } from "@/integrations/supabase/client";
import { emitEvent } from "@/lib/event-bus";
import { getUserContext } from "@/lib/user-context";
import { insertMutation, migrateMutation } from "@/lib/migrate-mutation";
import { edgeFunctionMessage } from "@/lib/edge-function-error";
import { preferenceLabel } from "@/lib/contact-preference";

export interface SendEmailParams {
  toAddress: string;
  subject: string;
  bodyPreview: string;
  templateName?: string;
  templateData?: Record<string, unknown>;
  entityType?: string;
  entityId?: string;
  triggeredBy?: "manual" | "workflow" | "agent" | "automation" | "system";
  triggeredById?: string;
  channel?: "email" | "sms" | "notification" | "whatsapp";
  metadata?: Record<string, unknown>;
}

/**
 * What actually happened to an outbound email. Nothing here ever says "delivered": the mail queue
 * hands messages to the provider later, and only the email log knows whether that worked.
 *  - queued          accepted into the outbound queue; will go out on the next queue run
 *  - not_configured  queued, but outbound email is not configured, so it cannot leave yet
 *  - already_sent    an identical earlier request had already been sent (idempotent replay)
 *  - failed          not queued (error, suppressed address, unsupported channel …) — see message
 */
export type SendOutcome = "queued" | "not_configured" | "already_sent" | "failed";

export interface SendResult {
  id: string;
  outcome: SendOutcome;
  message: string;
}

/** Turn the send-transactional-email reply into an outcome. Exported for tests. */
export function classifySendReply(
  reply: { success?: boolean; queued?: boolean; delivery_configured?: boolean; already_sent?: boolean; reason?: string; error?: string } | null,
  errorMessage: string | null,
): { outcome: SendOutcome; message: string } {
  if (errorMessage) return { outcome: "failed", message: errorMessage };
  if (!reply) return { outcome: "failed", message: "The email service gave no answer." };
  if (reply.error) return { outcome: "failed", message: reply.error };
  if (reply.already_sent) return { outcome: "already_sent", message: "This email had already been sent." };
  if (reply.reason === "email_suppressed") {
    return { outcome: "failed", message: "Not sent: the address is on the suppression list (bounced, complained or unsubscribed)." };
  }
  if (reply.reason === "contact_preference") {
    const pref = preferenceLabel((reply as { preference?: string }).preference ?? null);
    return { outcome: "failed", message: `Not sent: this client asked to be contacted ${pref ? `by ${pref.toLowerCase()}` : "another way"}, not by email.` };
  }
  if (reply.queued && reply.delivery_configured === false) {
    return { outcome: "not_configured", message: "Queued, but not delivered — outbound email is not configured yet." };
  }
  if (reply.queued) return { outcome: "queued", message: "Queued for delivery. It goes out on the next queue run." };
  return { outcome: "failed", message: "The email was not queued." };
}

// Channels with a real transport from this helper. SMS / WhatsApp / in-app go through their own
// senders; logging them here as "sent" was the audit's "recorded as sent when nothing was sent".
const DELIVERABLE_CHANNELS = new Set(["email"]);

export async function sendCommunication(params: SendEmailParams): Promise<SendResult> {
  const ctx = await getUserContext();
  if (!ctx) throw new Error("Not authenticated");

  const commId = crypto.randomUUID();
  const channel = params.channel || "email";

  // 1. Log in communications table as queued — never "sent" until the provider confirms.
  await insertMutation("communications", {
    id: commId,
    tenant_id: ctx.tenantId,
    direction: "outbound",
    channel,
    entity_type: params.entityType || null,
    entity_id: params.entityId || null,
    from_address: `noreply@${window.location.hostname}`,
    to_address: params.toAddress,
    subject: params.subject,
    body_preview: params.bodyPreview?.slice(0, 500),
    template_name: params.templateName || null,
    status: "queued",
    triggered_by: params.triggeredBy || "manual",
    triggered_by_id: params.triggeredById || null,
    metadata: params.metadata || {},
    created_by: ctx.userId,
  }, { tenantId: ctx.tenantId!, userId: ctx.userId! });

  // 2. Hand it to the email queue. A message without a template goes out as a plain staff message
  //    (the `staff-message` template) — there is no "mark sent without sending" path any more.
  let result: { outcome: SendOutcome; message: string };
  if (!DELIVERABLE_CHANNELS.has(channel)) {
    result = { outcome: "failed", message: `Nothing was sent: ${channel} messages cannot be sent from here.` };
  } else {
    const templateName = params.templateName || "staff-message";
    const templateData = params.templateName
      ? (params.templateData || {})
      : { subject: params.subject, body: params.bodyPreview || "" };
    try {
      const { data, error } = await supabase.functions.invoke("send-transactional-email", {
        body: {
          templateName,
          recipientEmail: params.toAddress,
          idempotencyKey: `comm-${commId}`,
          templateData,
        },
      });
      const errMsg = error || (data as { error?: string } | null)?.error
        ? await edgeFunctionMessage(error, data, "The email could not be queued")
        : null;
      result = classifySendReply(data as Parameters<typeof classifySendReply>[0], errMsg);
    } catch (sendErr) {
      result = { outcome: "failed", message: sendErr instanceof Error ? sendErr.message : String(sendErr) };
    }
  }

  // 3. Record the outcome truthfully. Queued stays "queued" (the email log tracks the provider).
  const metadata = {
    ...(params.metadata || {}),
    send_outcome: result.outcome,
    ...(result.outcome === "failed" ? { error: result.message } : {}),
    ...(result.outcome === "not_configured" ? { delivery_configured: false } : {}),
  };
  if (result.outcome === "failed") {
    await migrateMutation("communications", "update", { status: "failed", metadata }, { id: commId });
  } else if (result.outcome === "already_sent") {
    await migrateMutation("communications", "update", { status: "sent", sent_at: new Date().toISOString(), metadata }, { id: commId });
  } else {
    await migrateMutation("communications", "update", { metadata }, { id: commId });
  }

  // 4. Emit event for downstream processing (only for messages that actually entered the queue).
  if (result.outcome !== "failed") {
    emitEvent("communication_sent", {
      communication_id: commId,
      entity_type: params.entityType,
      entity_id: params.entityId,
      channel,
      to_address: params.toAddress,
      template_name: params.templateName,
      outcome: result.outcome,
    }, "communications");
  }

  return { id: commId, ...result };
}

export async function logInboundCommunication(params: {
  fromAddress: string;
  toAddress: string;
  subject: string;
  bodyPreview: string;
  entityType?: string;
  entityId?: string;
  messageId?: string;
  metadata?: Record<string, unknown>;
}) {
  const ctx = await getUserContext();
  if (!ctx) return;

  const commId = crypto.randomUUID();

  await insertMutation("communications", {
    id: commId,
    tenant_id: ctx.tenantId,
    direction: "inbound",
    channel: "email",
    entity_type: params.entityType || null,
    entity_id: params.entityId || null,
    from_address: params.fromAddress,
    to_address: params.toAddress,
    subject: params.subject,
    body_preview: params.bodyPreview?.slice(0, 500),
    status: "received",
    triggered_by: "system",
    message_id: params.messageId || null,
    metadata: params.metadata || {},
  }, { tenantId: ctx.tenantId!, userId: ctx.userId! });

  emitEvent("communication_received", {
    communication_id: commId,
    entity_type: params.entityType,
    entity_id: params.entityId,
    from_address: params.fromAddress,
  }, "communications");

  return commId;
}

export async function fetchCommunications(filters: {
  entityType?: string;
  entityId?: string;
  direction?: string;
  status?: string;
  search?: string;
  limit?: number;
  offset?: number;
}) {
  const ctx = await getUserContext();
  if (!ctx) throw new Error("Not signed in");

  let query = supabase
    .from("communications")
    .select("*", { count: "exact" })
    .eq("tenant_id", ctx.tenantId)
    .order("created_at", { ascending: false });

  if (filters.entityType) query = query.eq("entity_type", filters.entityType);
  if (filters.entityId) query = query.eq("entity_id", filters.entityId);
  if (filters.direction) query = query.eq("direction", filters.direction);
  if (filters.status) query = query.eq("status", filters.status);
  if (filters.search) query = query.or(`subject.ilike.%${filters.search}%,to_address.ilike.%${filters.search}%,from_address.ilike.%${filters.search}%`);

  const limit = filters.limit || 50;
  const offset = filters.offset || 0;
  query = query.range(offset, offset + limit - 1);

  const { data, count, error } = await query;
  if (error) throw error; // a failed load must not read as "no communications"
  return { data: data || [], count: count || 0 };
}

/** Label + explanation for a communications row's status, as the timeline and inbox show it. */
export function commStatusLabel(comm: { status?: string | null; metadata?: unknown }): { label: string; detail: string | null } {
  const meta = (comm.metadata ?? {}) as { error?: string; delivery_configured?: boolean; send_outcome?: string };
  switch (comm.status) {
    case "queued":
      return meta.delivery_configured === false || meta.send_outcome === "not_configured"
        ? { label: "queued — not delivered", detail: "Outbound email is not configured yet, so this message cannot leave the queue." }
        : { label: "queued", detail: "In the outbound queue. Queued does not mean delivered." };
    case "failed":
      return { label: "not sent", detail: meta.error ?? "The message was not sent." };
    default:
      return { label: comm.status ?? "unknown", detail: null };
  }
}

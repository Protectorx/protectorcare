import { supabase } from "@/integrations/supabase/client";
import { emitEvent } from "@/lib/event-bus";
import { getUserContext } from "@/lib/user-context";
import { insertMutation, migrateMutation } from "@/lib/migrate-mutation";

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

export async function sendCommunication(params: SendEmailParams) {
  const ctx = await getUserContext();
  if (!ctx) throw new Error("Not authenticated");

  const commId = crypto.randomUUID();

  // 1. Log in communications table
  await insertMutation("communications", {
    id: commId,
    tenant_id: ctx.tenantId,
    direction: "outbound",
    channel: params.channel || "email",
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

  // 2. Invoke send-transactional-email if template provided
  if (params.templateName) {
    try {
      await supabase.functions.invoke("send-transactional-email", {
        body: {
          templateName: params.templateName,
          recipientEmail: params.toAddress,
          idempotencyKey: `comm-${commId}`,
          templateData: params.templateData || {},
        },
      });

      // Mark as sent
      await migrateMutation("communications", "update", { status: "sent", sent_at: new Date().toISOString() }, { id: commId });
    } catch (sendErr) {
      await migrateMutation("communications", "update", { status: "failed", metadata: { error: String(sendErr) } }, { id: commId });
    }
  } else {
    // No template — mark sent (manual/preview mode)
    await migrateMutation("communications", "update", { status: "sent", sent_at: new Date().toISOString() }, { id: commId });
  }

  // 3. Emit event for downstream processing
  emitEvent("communication_sent", {
    communication_id: commId,
    entity_type: params.entityType,
    entity_id: params.entityId,
    channel: params.channel || "email",
    to_address: params.toAddress,
    template_name: params.templateName,
  }, "communications");

  return commId;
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
  if (!ctx) return { data: [], count: 0 };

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
  return { data: data || [], count: count || 0 };
}

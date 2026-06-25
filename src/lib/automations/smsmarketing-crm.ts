import { supabase } from "@/integrations/supabase/client";
import { logAuditAction } from "@/lib/audit-log";
import { triggerWorkflow } from "@/lib/workflow-trigger";
import { toast } from "sonner";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";

/**
 * SMS Marketing → CRM
 * SMS reply received → log CRM activity on contact.
 */
export async function onSmsReplyReceived(
  tenantId: string,
  userId: string,
  reply: {
    campaignId: string;
    campaignName: string;
    contactPhone: string;
    contactName: string;
    partnerId?: string;
    replyText: string;
  }
) {
  if (reply.partnerId) {
    const { data: deals } = await supabase
      .from("crm_deals")
      .select("id")
      .eq("tenant_id", tenantId)
      .eq("partner_id", reply.partnerId)
      .is("deleted_at", null)
      .in("stage", ["new", "qualified", "proposal", "negotiation"])
      .limit(1);

    const dealId = deals?.[0]?.id;

    if (dealId) {
      await insertMutation("crm_activities", {
        tenant_id: tenantId,
        deal_id: dealId,
        type: "note",
        note: `SMS reply from ${reply.contactName} (campaign: ${reply.campaignName}): "${reply.replyText}"`,
        created_by: userId,
      });
    }
  }

  // Log general activity
  await insertMutation("activities", {
    tenant_id: tenantId,
    entity_type: "sms_campaign",
    entity_id: reply.campaignId,
    activity_type: "note",
    summary: `SMS reply from ${reply.contactName}: "${reply.replyText.substring(0, 100)}"`,
    created_by: userId,
  });

  logAuditAction(tenantId, userId, "sms_reply", "campaign", reply.campaignId, null, {
    contact_name: reply.contactName,
  });

  triggerWorkflow("sms_reply_received", tenantId, reply, userId);
}

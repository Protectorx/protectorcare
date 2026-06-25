import { supabase } from "@/integrations/supabase/client";
import { logAuditAction } from "@/lib/audit-log";
import { triggerWorkflow } from "@/lib/workflow-trigger";
import { toast } from "sonner";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";

/**
 * Email Marketing → CRM
 * Campaign click/reply → create or update CRM lead activity.
 */
export async function onCampaignEngagement(
  tenantId: string,
  userId: string,
  engagement: {
    campaignId: string;
    campaignName: string;
    contactEmail: string;
    contactName: string;
    partnerId?: string;
    engagementType: "click" | "reply" | "open";
  }
) {
  // Find or create CRM contact
  let contactId: string | undefined;
  const { data: existing } = await supabase
    .from("crm_contacts")
    .select("id")
    .eq("tenant_id", tenantId)
    .eq("email", engagement.contactEmail)
    .is("deleted_at", null)
    .maybeSingle();

  if (existing) {
    contactId = existing.id;
  } else {
    const { data: newContact } = await supabase
      .from("crm_contacts")
      .insert({
        tenant_id: tenantId,
        name: engagement.contactName,
        email: engagement.contactEmail,
        created_by: userId,
      })
      .select("id")
      .single();
    contactId = newContact?.id;
  }

  // Create activity on existing deals for this partner, or create a new lead deal
  if (engagement.partnerId) {
    const { data: deals } = await supabase
      .from("crm_deals")
      .select("id")
      .eq("tenant_id", tenantId)
      .eq("partner_id", engagement.partnerId)
      .is("deleted_at", null)
      .in("stage", ["new", "qualified", "proposal"])
      .limit(1);

    const dealId = deals?.[0]?.id;

    if (dealId) {
      await insertMutation("crm_activities", {
        tenant_id: tenantId,
        deal_id: dealId,
        type: "email",
        note: `Email campaign "${engagement.campaignName}": ${engagement.engagementType} by ${engagement.contactName}`,
        created_by: userId,
      });
    }
  }

  logAuditAction(tenantId, userId, "campaign_engagement", "crm_contact", contactId, null, {
    campaign_id: engagement.campaignId,
    engagement_type: engagement.engagementType,
  });

  triggerWorkflow("campaign_engagement", tenantId, engagement, userId);
}

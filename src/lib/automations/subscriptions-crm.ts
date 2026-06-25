import { supabase } from "@/integrations/supabase/client";
import { logAuditAction } from "@/lib/audit-log";
import { triggerWorkflow } from "@/lib/workflow-trigger";
import { toast } from "sonner";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";

/**
 * Subscriptions → CRM
 * Failed renewal or cancellation creates a CRM activity for follow-up.
 */
export async function onSubscriptionChurnRisk(
  tenantId: string,
  userId: string,
  subscription: {
    id: string;
    customerName: string;
    partnerId?: string;
    reason: "failed_renewal" | "cancellation" | "downgrade";
    value?: number;
  }
) {
  // Create a CRM deal for retention if partner exists
  if (subscription.partnerId) {
    const { data: deal } = await supabase
      .from("crm_deals")
      .insert({
        tenant_id: tenantId,
        title: `Retention: ${subscription.customerName} (${subscription.reason})`,
        stage: "new",
        value: subscription.value ?? 0,
        probability: 50,
        partner_id: subscription.partnerId,
        assigned_to: userId,
      })
      .select("id")
      .single();

    if (deal) {
      await insertMutation("crm_activities", {
        tenant_id: tenantId,
        deal_id: deal.id,
        type: "note",
        note: `Churn risk: ${subscription.reason}. Subscription ID: ${subscription.id}. Follow up required.`,
        created_by: userId,
      });

      logAuditAction(tenantId, userId, "created", "crm_deal", deal.id, null, {
        source: "subscription_churn",
        subscription_id: subscription.id,
      });

      triggerWorkflow("deal_created", tenantId, { id: deal.id, source: "subscription_churn" }, userId);
    }
  }

  toast.info(`CRM follow-up created for ${subscription.customerName} (${subscription.reason})`, {
    action: { label: "View CRM", onClick: () => window.location.assign("/crm") },
  });
}

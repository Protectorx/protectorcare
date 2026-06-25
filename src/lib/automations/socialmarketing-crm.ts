import { supabase } from "@/integrations/supabase/client";
import { logAuditAction } from "@/lib/audit-log";
import { triggerWorkflow } from "@/lib/workflow-trigger";
import { toast } from "sonner";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";

/**
 * Social Marketing → CRM
 * Social engagement (form fill, DM) → create CRM lead.
 */
export async function onSocialLeadCaptured(
  tenantId: string,
  userId: string,
  lead: {
    name: string;
    email?: string;
    phone?: string;
    source: "facebook" | "instagram" | "linkedin" | "twitter" | "other";
    campaign?: string;
    notes?: string;
  }
) {
  // Check duplicate by email
  if (lead.email) {
    const { data: existing } = await supabase
      .from("crm_contacts")
      .select("id")
      .eq("tenant_id", tenantId)
      .eq("email", lead.email)
      .is("deleted_at", null)
      .maybeSingle();

    if (existing) {
      toast.info(`Contact ${lead.name} already exists in CRM`);
      return;
    }
  }

  const { data: contact, error } = await supabase
    .from("crm_contacts")
    .insert({
      tenant_id: tenantId,
      name: lead.name,
      email: lead.email || null,
      phone: lead.phone || null,
      company: `Social lead (${lead.source})`,
      created_by: userId,
    })
    .select("id")
    .single();

  if (error || !contact) {
    console.error("Failed to create social lead:", error);
    return;
  }

  // Create a deal for the lead
  const { data: deal } = await supabase
    .from("crm_deals")
    .insert({
      tenant_id: tenantId,
      title: `Social lead: ${lead.name} (${lead.source})`,
      stage: "new",
      value: 0,
      probability: 10,
      contact_id: contact.id,
      assigned_to: userId,
    })
    .select("id")
    .single();

  if (deal) {
    await insertMutation("crm_activities", {
      tenant_id: tenantId,
      deal_id: deal.id,
      type: "note",
      note: `Lead captured from ${lead.source}${lead.campaign ? ` (campaign: ${lead.campaign})` : ""}. ${lead.notes || ""}`,
      created_by: userId,
    });
  }

  logAuditAction(tenantId, userId, "created", "crm_contact", contact.id, null, {
    source: `social_${lead.source}`,
  });

  triggerWorkflow("lead_captured", tenantId, { contact_id: contact.id, source: lead.source }, userId);

  toast.success(`CRM lead created from ${lead.source}: ${lead.name}`, {
    action: { label: "View CRM", onClick: () => window.location.assign("/crm") },
  });
}

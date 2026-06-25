import { supabase } from "@/integrations/supabase/client";
import { triggerWorkflow } from "@/lib/workflow-trigger";
import { toast } from "sonner";

/**
 * LiveChat → CRM: When a chat session ends with visitor details,
 * auto-create a CRM contact/lead.
 */
export async function onChatSessionEnded(
  tenantId: string,
  userId: string,
  session: { id: string; visitor_name?: string | null; visitor_email?: string | null }
) {
  try {
    if (!session.visitor_email) return;

    const { data: existing } = await supabase
      .from("crm_contacts")
      .select("id")
      .eq("tenant_id", tenantId)
      .eq("email", session.visitor_email)
      .is("deleted_at", null)
      .limit(1);

    if (existing && existing.length > 0) return; // Already a contact

    const { data: contact } = await supabase
      .from("crm_contacts")
      .insert({
        tenant_id: tenantId,
        name: session.visitor_name || session.visitor_email,
        email: session.visitor_email,
        created_by: userId,
      })
      .select("id")
      .single();

    if (contact) {
      triggerWorkflow("contact_created", tenantId, {
        id: contact.id,
        source: "live_chat",
        session_id: session.id,
      }, userId);

      toast.success(`CRM contact created from chat visitor`);
    }
  } catch (err) {
    console.error("LiveChat→CRM automation failed:", err);
  }
}

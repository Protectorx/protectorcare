import { supabase } from "@/integrations/supabase/client";
import { triggerWorkflow } from "@/lib/workflow-trigger";
import { toast } from "sonner";

/**
 * Events → CRM: When an event registration occurs,
 * auto-create or find a CRM contact and create a deal.
 */
export async function onEventRegistration(
  tenantId: string,
  userId: string,
  registration: { event_id: string; event_name: string; attendee_name: string; attendee_email?: string | null; ticket_price: number }
) {
  try {
    // Find or create CRM contact
    let contactId: string | null = null;
    if (registration.attendee_email) {
      const { data: existing } = await supabase
        .from("crm_contacts")
        .select("id")
        .eq("tenant_id", tenantId)
        .eq("email", registration.attendee_email)
        .is("deleted_at", null)
        .limit(1);

      if (existing && existing.length > 0) {
        contactId = existing[0].id;
      } else {
        const { data: newContact } = await supabase
          .from("crm_contacts")
          .insert({
            tenant_id: tenantId,
            name: registration.attendee_name,
            email: registration.attendee_email,
            created_by: userId,
          })
          .select("id")
          .single();
        if (newContact) contactId = newContact.id;
      }
    }

    // Create a CRM deal for the event ticket sale
    if (registration.ticket_price > 0 && contactId) {
      const { data: deal } = await supabase
        .from("crm_deals")
        .insert({
          tenant_id: tenantId,
          title: `Event: ${registration.event_name} — ${registration.attendee_name}`,
          value: registration.ticket_price,
          stage: "won",
          contact_id: contactId,
          created_by: userId,
        } as any)
        .select("id")
        .single();

      if (deal) {
        triggerWorkflow("deal_created", tenantId, {
          id: deal.id,
          source: "event_registration",
          event_id: registration.event_id,
        }, userId);
      }
    }

    toast.success(`CRM contact created from event registration`);
  } catch (err) {
    console.error("Events→CRM automation failed:", err);
  }
}

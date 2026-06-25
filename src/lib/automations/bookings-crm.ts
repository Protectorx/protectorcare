import { supabase } from "@/integrations/supabase/client";
import { logAuditAction } from "@/lib/audit-log";
import { triggerWorkflow } from "@/lib/workflow-trigger";
import { toast } from "sonner";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";

/**
 * Appointments → CRM: When a booking is created, auto-create a CRM lead/deal.
 */
export async function onBookingCreated(
  tenantId: string,
  userId: string,
  booking: { id: string; booker_name: string; booker_email?: string | null; start_time: string }
) {
  try {
    // First, create or find a CRM contact
    let contactId: string | null = null;

    if (booking.booker_email) {
      const { data: existingContact } = await supabase
        .from("crm_contacts")
        .select("id")
        .eq("tenant_id", tenantId)
        .ilike("email", booking.booker_email)
        .is("deleted_at", null)
        .limit(1)
        .single();

      if (existingContact) {
        contactId = existingContact.id;
      } else {
        const { data: newContact } = await supabase
          .from("crm_contacts")
          .insert({
            tenant_id: tenantId,
            name: booking.booker_name,
            email: booking.booker_email,
            created_by: userId,
          })
          .select("id")
          .single();
        if (newContact) contactId = newContact.id;
      }
    }

    // Create a CRM deal from the booking
    const { data: deal, error } = await supabase
      .from("crm_deals")
      .insert({
        tenant_id: tenantId,
        title: `Booking: ${booking.booker_name}`,
        stage: "new",
        value: 0,
        probability: 25,
        contact_id: contactId,
        assigned_to: userId,
      } as any)
      .select("id, title")
      .single();

    if (error) {
      console.error("Failed to auto-create CRM deal from booking:", error);
      return;
    }

    // Create activity on the deal
    await insertMutation("crm_activities", {
      tenant_id: tenantId,
      deal_id: deal.id,
      type: "meeting",
      note: `Booking scheduled: ${booking.start_time}`,
      created_by: userId,
    });

    logAuditAction(tenantId, userId, "created", "crm_deal", deal.id, null, {
      source: "booking_automation",
      booking_id: booking.id,
    });

    triggerWorkflow("deal_created", tenantId, {
      id: deal.id,
      title: deal.title,
      source: "booking",
    }, userId);

    toast.success(`CRM lead created from booking: ${booking.booker_name}`, {
      action: { label: "View", onClick: () => (window.location.href = "/crm") },
    });
  } catch (err) {
    console.error("Bookings→CRM automation failed:", err);
  }
}

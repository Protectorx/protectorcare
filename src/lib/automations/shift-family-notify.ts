import { supabase } from "@/integrations/supabase/client";
import { dispatchNotification } from "@/lib/notification-dispatcher";
import { logAuditAction } from "@/lib/audit-log";

/**
 * Shift -> Family Notification
 * Triggered when a shift is completed.
 * Sends a limited-info notification to the client's family contacts.
 */
export async function onShiftCompletedNotifyFamily(
  tenantId: string,
  userId: string,
  shift: { id: string; client_id: string; shift_date: string; employee_name?: string }
) {
  try {
    // 1. Check idempotency.
    // Cast to `any` once at the source: chaining four `.eq()` calls on
    // Supabase's generated `notifications` row type blows past TS's
    // recursion limit (TS2589). Least-invasive fix.
    const { data: existing } = await (supabase as any)
      .from("notifications")
      .select("id")
      .eq("tenant_id", tenantId)
      .eq("entity_type", "shift_family_notify")
      .eq("entity_id", shift.id)
      .limit(1);

    if (existing && existing.length > 0) return;

    // 2. Fetch client name for the notification
    const { data: client } = await supabase
      .from("clients")
      .select("name")
      .eq("id", shift.client_id)
      .single();

    const clientName = (client as any)?.name || "your family member";

    // 3. Dispatch family notification (limited info -- no clinical details)
    const msg = "A care shift for " + clientName + " on " + shift.shift_date + " has been completed.";
    await dispatchNotification("shift_completed", tenantId, {
      entityType: "client_shift",
      entityId: shift.id,
      title: "Shift Completed",
      message: msg,
    });

    // 4. Audit
    logAuditAction(tenantId, userId, "family_notified", "client_shift", shift.id, null, {
      source: "shift_family_notify_automation",
      client_id: shift.client_id,
    });
  } catch (err) {
    console.error("Shift family notify automation failed:", err);
  }
}

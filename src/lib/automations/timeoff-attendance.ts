import { supabase } from "@/integrations/supabase/client";
import { triggerWorkflow } from "@/lib/workflow-trigger";
import { toast } from "sonner";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";

/**
 * TimeOff → Attendance/Payroll: When leave is approved,
 * log an activity and trigger workflow for payroll adjustment.
 */
export async function onLeaveApproved(
  tenantId: string,
  userId: string,
  leave: { id: string; employee_id: string; employee_name: string; type: string; start_date: string; end_date: string }
) {
  try {
    await insertMutation("activities", {
      tenant_id: tenantId,
      entity_type: "employee",
      entity_id: leave.employee_id,
      activity_type: "note",
      summary: `Leave approved: ${leave.type} from ${leave.start_date} to ${leave.end_date}`,
      created_by: userId,
    });

    triggerWorkflow("leave_approved", tenantId, {
      id: leave.id,
      employee_id: leave.employee_id,
      employee_name: leave.employee_name,
      type: leave.type,
      start_date: leave.start_date,
      end_date: leave.end_date,
    }, userId);
  } catch (err) {
    console.error("TimeOff→Attendance automation failed:", err);
  }
}

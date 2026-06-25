import { supabase } from "@/integrations/supabase/client";
import { triggerWorkflow } from "@/lib/workflow-trigger";
import { toast } from "sonner";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";

/**
 * Appraisals → HR: When an appraisal is marked as done,
 * log it as an activity on the employee record.
 */
export async function onAppraisalCompleted(
  tenantId: string,
  userId: string,
  appraisal: { id: string; employee_id: string; employee_name: string; rating: number }
) {
  try {
    await insertMutation("activities", {
      tenant_id: tenantId,
      entity_type: "employee",
      entity_id: appraisal.employee_id,
      activity_type: "note",
      summary: `Performance appraisal completed — Rating: ${appraisal.rating}/5`,
      created_by: userId,
    });

    triggerWorkflow("appraisal_completed", tenantId, {
      id: appraisal.id,
      employee_id: appraisal.employee_id,
      employee_name: appraisal.employee_name,
      rating: appraisal.rating,
    }, userId);

    toast.success(`Appraisal recorded for ${appraisal.employee_name}`);
  } catch (err) {
    console.error("Appraisals→HR automation failed:", err);
  }
}

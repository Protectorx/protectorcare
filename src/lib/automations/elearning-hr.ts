import { supabase } from "@/integrations/supabase/client";
import { triggerWorkflow } from "@/lib/workflow-trigger";
import { toast } from "sonner";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";

/**
 * eLearning → HR: When a course enrollment is completed,
 * log it as an activity on the employee record for training tracking.
 */
export async function onCourseCompleted(
  tenantId: string,
  userId: string,
  completion: { course_id: string; course_title: string; employee_id?: string | null; employee_name?: string | null }
) {
  try {
    if (!completion.employee_id) return;

    await insertMutation("activities", {
      tenant_id: tenantId,
      entity_type: "employee",
      entity_id: completion.employee_id,
      activity_type: "note",
      summary: `Completed training course: ${completion.course_title}`,
      created_by: userId,
    });

    triggerWorkflow("training_completed", tenantId, {
      course_id: completion.course_id,
      course_title: completion.course_title,
      employee_id: completion.employee_id,
      employee_name: completion.employee_name,
    }, userId);

    toast.success(`Training completion logged for ${completion.employee_name || "employee"}`);
  } catch (err) {
    console.error("eLearning→HR automation failed:", err);
  }
}

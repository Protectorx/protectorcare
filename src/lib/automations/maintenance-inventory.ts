import { triggerWorkflow } from "@/lib/workflow-trigger";
import { toast } from "sonner";

/**
 * Maintenance → Inventory: When a maintenance request is completed,
 * trigger a workflow for potential parts consumption tracking.
 */
export function onMaintenanceCompleted(
  tenantId: string,
  userId: string,
  request: { id: string; title: string; equipment_id?: string | null }
) {
  triggerWorkflow("maintenance_completed", tenantId, {
    id: request.id,
    title: request.title,
    equipment_id: request.equipment_id,
  }, userId);

  toast.success(`Maintenance "${request.title}" completed`);
}

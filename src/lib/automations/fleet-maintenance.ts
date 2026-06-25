import { supabase } from "@/integrations/supabase/client";
import { triggerWorkflow } from "@/lib/workflow-trigger";
import { toast } from "sonner";

/**
 * Fleet → Maintenance: When a vehicle cost of type 'maintenance' is logged,
 * auto-create a maintenance request for tracking.
 */
export async function onFleetMaintenanceCost(
  tenantId: string,
  userId: string,
  cost: { vehicle_id: string; vehicle_name: string; amount: number; description?: string | null }
) {
  try {
    const { data: req, error } = await supabase
      .from("maintenance_requests")
      .insert({
        tenant_id: tenantId,
        title: `Vehicle maintenance: ${cost.vehicle_name}`,
        description: cost.description || `Maintenance cost of $${cost.amount} recorded`,
        priority: "medium",
        request_type: "corrective",
        created_by: userId,
      })
      .select("id, title")
      .single();

    if (error) { console.error("Fleet→Maintenance failed:", error); return; }

    triggerWorkflow("maintenance_requested", tenantId, {
      id: req.id,
      title: req.title,
      vehicle_id: cost.vehicle_id,
      source: "fleet_cost",
    }, userId);

    toast.success(`Maintenance request created for ${cost.vehicle_name}`);
  } catch (err) {
    console.error("Fleet→Maintenance automation failed:", err);
  }
}

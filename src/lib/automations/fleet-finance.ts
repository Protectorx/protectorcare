import { orgToday } from "@/lib/org-date";
import { supabase } from "@/integrations/supabase/client";
import { logAuditAction } from "@/lib/audit-log";
import { triggerWorkflow } from "@/lib/workflow-trigger";
import { toast } from "sonner";

/**
 * Fleet → Finance
 * Vehicle fuel/service costs auto-create expense entries in Finance.
 */
export async function onFleetCostRecorded(
  tenantId: string,
  userId: string,
  cost: {
    vehicleId: string;
    vehicleName: string;
    costType: "fuel" | "service" | "insurance" | "toll" | "other";
    amount: number;
    description?: string;
    date?: string;
  }
) {
  const { data: expense, error } = await supabase
    .from("expenses")
    .insert({
      tenant_id: tenantId,
      description: `Fleet ${cost.costType}: ${cost.vehicleName}${cost.description ? " - " + cost.description : ""}`,
      amount: cost.amount,
      category: "travel" as const,
      expense_date: cost.date || orgToday(),
      created_by: userId,
    })
    .select("id")
    .single();

  if (error || !expense) {
    console.error("Failed to create fleet expense:", error);
    return;
  }

  logAuditAction(tenantId, userId, "created", "expense", expense.id, null, {
    source: "fleet",
    vehicle_id: cost.vehicleId,
    cost_type: cost.costType,
  });

  triggerWorkflow("expense_created", tenantId, { id: expense.id, source: "fleet" }, userId);

  toast.success(`Fleet expense $${cost.amount.toFixed(2)} recorded for ${cost.vehicleName}`, {
    action: { label: "View Expenses", onClick: () => window.location.assign("/expenses") },
  });
}

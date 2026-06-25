import { triggerWorkflow } from "@/lib/workflow-trigger";
import { toast } from "sonner";

/**
 * Manufacturing → Inventory: After completing a manufacturing order,
 * trigger workflow for stock updates (the DB func handles actual stock).
 */
export function onManufacturingOrderCompleted(
  tenantId: string,
  userId: string,
  result: { produced_qty?: number; components_consumed?: number },
  orderId: string,
  orderNumber: string
) {
  triggerWorkflow("stock_moved", tenantId, {
    id: orderId,
    order_number: orderNumber,
    produced_qty: result.produced_qty,
    components_consumed: result.components_consumed,
    source: "manufacturing_order",
    direction: "in",
  }, userId);

  toast.success(`MO ${orderNumber} completed — inventory updated`, {
    action: { label: "View Inventory", onClick: () => window.location.href = "/inventory" },
  });
}

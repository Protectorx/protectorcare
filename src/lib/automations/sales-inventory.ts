import { logAuditAction } from "@/lib/audit-log";
import { triggerWorkflow } from "@/lib/workflow-trigger";
import { toast } from "sonner";

/**
 * Sales → Inventory + Finance: After confirm_sales_order RPC succeeds,
 * fire workflow triggers for downstream automation.
 */
export function onSalesOrderConfirmed(
  tenantId: string,
  userId: string,
  result: { invoice_id?: string; invoice_number?: string; stock_movements_created?: number },
  orderId: string
) {
  // Trigger workflows for invoice creation
  if (result.invoice_id) {
    triggerWorkflow("invoice_created", tenantId, {
      id: result.invoice_id,
      invoice_number: result.invoice_number,
      source: "sales_order",
      order_id: orderId,
    }, userId);
  }

  // Trigger inventory movement workflow
  if (result.stock_movements_created && result.stock_movements_created > 0) {
    triggerWorkflow("stock_moved", tenantId, {
      order_id: orderId,
      movements: result.stock_movements_created,
      direction: "out",
    }, userId);
  }
}

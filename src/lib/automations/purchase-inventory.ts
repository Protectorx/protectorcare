import { triggerWorkflow } from "@/lib/workflow-trigger";
import { toast } from "sonner";

/**
 * Purchase → Inventory + Finance: After receive_purchase_order RPC succeeds,
 * fire workflow triggers for downstream automation.
 */
export function onPurchaseOrderReceived(
  tenantId: string,
  userId: string,
  result: { invoice_id?: string; invoice_number?: string; items_received?: number },
  orderId: string
) {
  if (result.invoice_id) {
    triggerWorkflow("invoice_created", tenantId, {
      id: result.invoice_id,
      invoice_number: result.invoice_number,
      source: "purchase_order",
      order_id: orderId,
      invoice_type: "vendor_bill",
    }, userId);
  }

  if (result.items_received && result.items_received > 0) {
    triggerWorkflow("stock_moved", tenantId, {
      order_id: orderId,
      items: result.items_received,
      direction: "in",
      source: "purchase_order",
    }, userId);
  }

  toast.success(`Purchase received — vendor bill & stock updated`, {
    action: { label: "View Finance", onClick: () => window.location.href = "/finance" },
  });
}

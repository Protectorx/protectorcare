import { supabase } from "@/integrations/supabase/client";
import { logAuditAction } from "@/lib/audit-log";
import { triggerWorkflow } from "@/lib/workflow-trigger";
import { toast } from "sonner";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";

/**
 * Sales → Purchase
 * When a sales order is confirmed but stock is insufficient for some items,
 * auto-create a purchase order for the shortfall.
 */
export async function onSalesOrderStockShortfall(
  tenantId: string,
  userId: string,
  salesOrderId: string,
  shortfallItems: Array<{ productId: string; productName: string; needed: number; available: number }>
) {
  if (!shortfallItems.length) return;

  const orderNumber = `PO-AUTO-${Date.now().toString(36).toUpperCase()}`;

  const { data: po, error: poErr } = await supabase
    .from("purchase_orders")
    .insert({
      tenant_id: tenantId,
      order_number: orderNumber,
      status: "draft",
      total: 0,
      created_by: userId,
      notes: `Auto-created from sales order shortfall (SO: ${salesOrderId})`,
    })
    .select("id")
    .single();

  if (poErr || !po) {
    console.error("Failed to create shortfall PO:", poErr);
    return;
  }

  let total = 0;
  for (const item of shortfallItems) {
    const qty = item.needed - item.available;
    const { data: product } = await supabase
      .from("products")
      .select("price")
      .eq("id", item.productId)
      .single();

    const unitPrice = product?.price ?? 0;
    const subtotal = unitPrice * qty;
    total += subtotal;

    await insertMutation("purchase_order_items", {
      order_id: po.id,
      product_id: item.productId,
      quantity: qty,
      unit_price: unitPrice,
      subtotal,
    });
  }

  await supabase
    .from("purchase_orders")
    .update({ total })
    .eq("id", po.id);

  logAuditAction(tenantId, userId, "created", "purchase_order", po.id, null, {
    order_number: orderNumber,
    source: "sales_order_shortfall",
    sales_order_id: salesOrderId,
  });

  triggerWorkflow("purchase_order_created", tenantId, { id: po.id, order_number: orderNumber }, userId);

  toast.success(`Purchase order ${orderNumber} created for stock shortfall`, {
    action: { label: "View", onClick: () => window.location.assign("/purchase") },
  });
}

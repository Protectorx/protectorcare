import { supabase } from "@/integrations/supabase/client";
import { logAuditAction } from "@/lib/audit-log";
import { triggerWorkflow } from "@/lib/workflow-trigger";
import { toast } from "sonner";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";

/**
 * Manufacturing → Purchase
 * When BOM materials are below threshold for a manufacturing order,
 * auto-create a purchase order for raw materials.
 */
export async function onManufacturingMaterialShortage(
  tenantId: string,
  userId: string,
  manufacturingOrderId: string,
  bomId: string,
  orderQuantity: number
) {
  // Get BOM items and check stock
  const { data: bomItems } = await supabase
    .from("bom_items")
    .select("product_id, quantity, products:product_id(name, price, stock_qty)")
    .eq("bom_id", bomId);

  if (!bomItems?.length) return;

  const shortfall: Array<{ productId: string; name: string; needed: number; price: number }> = [];

  for (const item of bomItems) {
    const needed = (item.quantity ?? 1) * orderQuantity;
    const product = item.products as unknown as { name: string; price: number; stock_qty: number } | null;
    const available = product?.stock_qty ?? 0;

    if (available < needed) {
      shortfall.push({
        productId: item.product_id,
        name: product?.name ?? "Unknown",
        needed: needed - available,
        price: product?.price ?? 0,
      });
    }
  }

  if (!shortfall.length) return;

  const orderNumber = `PO-MFG-${Date.now().toString(36).toUpperCase()}`;
  let total = 0;

  const { data: po, error } = await supabase
    .from("purchase_orders")
    .insert({
      tenant_id: tenantId,
      order_number: orderNumber,
      status: "draft",
      total: 0,
      created_by: userId,
      notes: `Auto-created for manufacturing order material shortage (MO: ${manufacturingOrderId})`,
    })
    .select("id")
    .single();

  if (error || !po) return;

  for (const item of shortfall) {
    const subtotal = item.price * item.needed;
    total += subtotal;
    await insertMutation("purchase_order_items", {
      order_id: po.id,
      product_id: item.productId,
      quantity: item.needed,
      unit_price: item.price,
      subtotal,
    });
  }

  await updateMutation("purchase_orders", po.id, { total });

  logAuditAction(tenantId, userId, "created", "purchase_order", po.id, null, {
    order_number: orderNumber,
    source: "manufacturing_shortage",
    manufacturing_order_id: manufacturingOrderId,
  });

  triggerWorkflow("purchase_order_created", tenantId, { id: po.id, source: "manufacturing" }, userId);

  toast.success(`Purchase order ${orderNumber} created for material shortage`, {
    action: { label: "View", onClick: () => window.location.assign("/purchase") },
  });
}

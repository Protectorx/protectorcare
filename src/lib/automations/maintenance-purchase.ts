import { supabase } from "@/integrations/supabase/client";
import { logAuditAction } from "@/lib/audit-log";
import { triggerWorkflow } from "@/lib/workflow-trigger";
import { toast } from "sonner";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";

/**
 * Maintenance → Purchase: When a maintenance request needs parts,
 * auto-create a purchase order for the required materials.
 */
export async function onMaintenanceNeedsParts(
  tenantId: string,
  userId: string,
  request: { id: string; title: string; parts: Array<{ product_id: string; name: string; quantity: number; unit_price: number }> }
) {
  try {
    if (!request.parts || request.parts.length === 0) return;

    const total = request.parts.reduce((s, p) => s + p.quantity * p.unit_price, 0);

    const { count } = await supabase
      .from("purchase_orders")
      .select("id", { count: "exact", head: true })
      .eq("tenant_id", tenantId)
      .is("deleted_at", null);

    const orderNumber = `MR-PO-${String((count || 0) + 1).padStart(4, "0")}`;

    const { data: order, error } = await supabase
      .from("purchase_orders")
      .insert({
        tenant_id: tenantId,
        order_number: orderNumber,
        status: "draft",
        total,
        created_by: userId,
        notes: `Auto-generated for maintenance: ${request.title}`,
      } as any)
      .select("id, order_number")
      .single();

    if (error) {
      console.error("Maintenance→Purchase order failed:", error);
      return;
    }

    // Create line items
    const items = request.parts.map(p => ({
      order_id: order.id,
      product_id: p.product_id,
      quantity: p.quantity,
      unit_price: p.unit_price,
      subtotal: p.quantity * p.unit_price,
    }));

    await insertMutation("purchase_order_items", items);

    logAuditAction(tenantId, userId, "created", "purchase_order", order.id, null, {
      source: "maintenance_parts_automation",
      maintenance_request_id: request.id,
    });

    triggerWorkflow("purchase_order_created", tenantId, {
      id: order.id,
      order_number: order.order_number,
      total,
      source: "maintenance",
    }, userId);

    toast.success(`Purchase order ${order.order_number} created for maintenance parts`, {
      action: { label: "View", onClick: () => (window.location.href = "/purchase") },
    });

    return order;
  } catch (err) {
    console.error("Maintenance→Purchase automation failed:", err);
  }
}

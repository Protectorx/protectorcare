import { supabase } from "@/integrations/supabase/client";
import { logAuditAction } from "@/lib/audit-log";
import { triggerWorkflow } from "@/lib/workflow-trigger";
import { toast } from "sonner";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";

/**
 * PLM → Manufacturing
 * Engineering change order approved → update active BOMs and log activity
 * on affected manufacturing orders.
 */
export async function onEngineeringChangeApproved(
  tenantId: string,
  userId: string,
  eco: {
    id: string;
    productId: string;
    changes: Array<{ bomItemProductId: string; newQuantity: number }>;
    description?: string;
  }
) {
  // Find active BOMs for this product
  const { data: boms } = await supabase
    .from("bill_of_materials")
    .select("id, name")
    .eq("tenant_id", tenantId)
    .eq("product_id", eco.productId)
    .eq("is_active", true);

  if (!boms?.length) return;

  for (const bom of boms) {
    for (const change of eco.changes) {
      await supabase
        .from("bom_items")
        .update({ quantity: change.newQuantity })
        .eq("bom_id", bom.id)
        .eq("product_id", change.bomItemProductId);
    }

    // Log activity on affected manufacturing orders
    const { data: mos } = await supabase
      .from("manufacturing_orders")
      .select("id, order_number")
      .eq("tenant_id", tenantId)
      .eq("bom_id", bom.id)
      .in("status", ["draft", "confirmed", "in_progress"]);

    for (const mo of mos || []) {
      await insertMutation("activities", {
        tenant_id: tenantId,
        entity_type: "manufacturing_order",
        entity_id: mo.id,
        activity_type: "note",
        summary: `BOM updated by ECO: ${eco.description || eco.id}. Review manufacturing order.`,
        created_by: userId,
      });
    }
  }

  logAuditAction(tenantId, userId, "eco_applied", "bill_of_materials", eco.productId, null, {
    eco_id: eco.id,
    boms_updated: boms.length,
  });

  triggerWorkflow("eco_applied", tenantId, { eco_id: eco.id, product_id: eco.productId }, userId);

  // No "/manufacturing" route exists in this care platform — drop the dead-end
  // toast action rather than navigate to a 404.
  toast.success(`Engineering change applied to ${boms.length} BOM(s)`);
}

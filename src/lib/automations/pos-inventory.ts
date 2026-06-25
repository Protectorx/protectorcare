import { supabase } from "@/integrations/supabase/client";
import { logAuditAction } from "@/lib/audit-log";
import { triggerWorkflow } from "@/lib/workflow-trigger";
import { toast } from "sonner";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";

/**
 * POS → Inventory
 * When a POS sale is recorded, deduct product stock and create stock movements.
 */
export async function onPosSaleRecorded(
  tenantId: string,
  userId: string,
  saleItems: Array<{ productId: string; quantity: number; reference?: string }>
) {
  for (const item of saleItems) {
    await insertMutation("stock_movements", {
      tenant_id: tenantId,
      product_id: item.productId,
      type: "out",
      quantity: item.quantity,
      reference: item.reference || "POS Sale",
      created_by: userId,
    });

    const { data: product } = await supabase
      .from("products")
      .select("stock_qty")
      .eq("id", item.productId)
      .single();

    if (product) {
      await supabase
        .from("products")
        .update({ stock_qty: Math.max(0, (product.stock_qty ?? 0) - item.quantity) })
        .eq("id", item.productId);
    }
  }

  logAuditAction(tenantId, userId, "pos_stock_deduction", "stock_movement", undefined, null, {
    items_count: saleItems.length,
  });

  triggerWorkflow("pos_stock_updated", tenantId, { items: saleItems.length }, userId);

  toast.success(`Stock updated for ${saleItems.length} POS item(s)`);
}

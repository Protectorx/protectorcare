import { supabase } from "@/integrations/supabase/client";
import { logAuditAction } from "@/lib/audit-log";
import { triggerWorkflow } from "@/lib/workflow-trigger";
import { toast } from "sonner";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";

/**
 * Rental → Inventory
 * Rental dispatch creates stock-out movement; return creates stock-in.
 */
export async function onRentalDispatched(
  tenantId: string,
  userId: string,
  rental: { id: string; productId: string; quantity: number; rentalNumber?: string }
) {
  await insertMutation("stock_movements", {
    tenant_id: tenantId,
    product_id: rental.productId,
    type: "out",
    quantity: rental.quantity,
    reference: `Rental dispatch: ${rental.rentalNumber || rental.id}`,
    created_by: userId,
  });

  // Decrement stock
  const { data: p } = await supabase.from("products").select("stock_qty").eq("id", rental.productId).single();
  if (p) {
    await supabase.from("products").update({ stock_qty: Math.max(0, (p.stock_qty ?? 0) - rental.quantity) }).eq("id", rental.productId);
  }

  logAuditAction(tenantId, userId, "rental_dispatch", "stock_movement", undefined, null, { rental_id: rental.id });
  triggerWorkflow("rental_dispatched", tenantId, rental, userId);
  toast.success(`Stock deducted for rental ${rental.rentalNumber || rental.id}`);
}

export async function onRentalReturned(
  tenantId: string,
  userId: string,
  rental: { id: string; productId: string; quantity: number; rentalNumber?: string }
) {
  await insertMutation("stock_movements", {
    tenant_id: tenantId,
    product_id: rental.productId,
    type: "in",
    quantity: rental.quantity,
    reference: `Rental return: ${rental.rentalNumber || rental.id}`,
    created_by: userId,
  });

  const { data: p } = await supabase.from("products").select("stock_qty").eq("id", rental.productId).single();
  if (p) {
    await supabase.from("products").update({ stock_qty: (p.stock_qty ?? 0) + rental.quantity }).eq("id", rental.productId);
  }

  logAuditAction(tenantId, userId, "rental_return", "stock_movement", undefined, null, { rental_id: rental.id });
  triggerWorkflow("rental_returned_stock", tenantId, rental, userId);
  toast.success(`Stock restored for rental return ${rental.rentalNumber || rental.id}`);
}

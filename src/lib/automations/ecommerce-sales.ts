import { supabase } from "@/integrations/supabase/client";
import { logAuditAction } from "@/lib/audit-log";
import { triggerWorkflow } from "@/lib/workflow-trigger";
import { toast } from "sonner";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";

/**
 * eCommerce → Sales + CRM
 * Online order creates a draft sales order and ensures a CRM contact exists.
 */
export async function onEcommerceOrderPlaced(
  tenantId: string,
  userId: string,
  order: {
    customerName: string;
    customerEmail: string;
    customerPhone?: string;
    items: Array<{ productId: string; quantity: number; unitPrice: number }>;
    total: number;
  }
) {
  // Ensure CRM contact exists
  const { data: existing } = await supabase
    .from("crm_contacts")
    .select("id")
    .eq("tenant_id", tenantId)
    .eq("email", order.customerEmail)
    .is("deleted_at", null)
    .maybeSingle();

  let contactId = existing?.id;

  if (!contactId) {
    const { data: newContact } = await supabase
      .from("crm_contacts")
      .insert({
        tenant_id: tenantId,
        name: order.customerName,
        email: order.customerEmail,
        phone: order.customerPhone || null,
        created_by: userId,
      })
      .select("id")
      .single();
    contactId = newContact?.id;
  }

  // Create draft sales order
  const orderNumber = `SO-WEB-${Date.now().toString(36).toUpperCase()}`;

  const { data: so, error } = await supabase
    .from("sales_orders")
    .insert({
      tenant_id: tenantId,
      order_number: orderNumber,
      status: "draft",
      total: order.total,
      created_by: userId,
      notes: `Auto-created from eCommerce order`,
    })
    .select("id")
    .single();

  if (error || !so) {
    console.error("Failed to create ecommerce sales order:", error);
    return;
  }

  for (const item of order.items) {
    await insertMutation("sales_order_items", {
      order_id: so.id,
      product_id: item.productId,
      quantity: item.quantity,
      unit_price: item.unitPrice,
      subtotal: item.unitPrice * item.quantity,
    });
  }

  logAuditAction(tenantId, userId, "created", "sales_order", so.id, null, {
    order_number: orderNumber,
    source: "ecommerce",
  });

  triggerWorkflow("sales_order_created", tenantId, { id: so.id, order_number: orderNumber, source: "ecommerce" }, userId);

  toast.success(`Sales order ${orderNumber} created from online order`, {
    action: { label: "View", onClick: () => window.location.assign("/sales") },
  });
}

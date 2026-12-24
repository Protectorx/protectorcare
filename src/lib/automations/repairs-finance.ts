import { orgDateOf } from "@/lib/org-date";
import { supabase } from "@/integrations/supabase/client";
import { logAuditAction } from "@/lib/audit-log";
import { triggerWorkflow } from "@/lib/workflow-trigger";
import { toast } from "sonner";

/**
 * Repairs → Finance: When a repair order is completed,
 * auto-generate an invoice for the quotation amount.
 */
export async function onRepairCompleted(
  tenantId: string,
  userId: string,
  repair: { id: string; order_number: string; quotation_amount: number; partner_id?: string | null }
) {
  try {
    if (!repair.quotation_amount || repair.quotation_amount <= 0) return;

    const { count } = await supabase
      .from("invoices")
      .select("id", { count: "exact", head: true })
      .eq("tenant_id", tenantId)
      .is("deleted_at", null);

    const invoiceNumber = `INV-${String((count || 0) + 1).padStart(4, "0")}`;

    const { data: invoice, error } = await supabase
      .from("invoices")
      .insert({
        tenant_id: tenantId,
        partner_id: repair.partner_id || null,
        invoice_number: invoiceNumber,
        subtotal: repair.quotation_amount,
        tax_amount: 0,
        total: repair.quotation_amount,
        due_date: orgDateOf(Date.now() + 30 * 86400000),
        created_by: userId,
        source_type: "repair_order" as any,
        source_id: repair.id,
        notes: `Repair ${repair.order_number}`,
      } as any)
      .select("id, invoice_number")
      .single();

    if (error) { console.error("Repair invoice failed:", error); return; }

    logAuditAction(tenantId, userId, "created", "invoice", invoice.id, null, {
      invoice_number: invoice.invoice_number,
      source: "repair_completion_automation",
    });

    triggerWorkflow("invoice_created", tenantId, {
      id: invoice.id,
      invoice_number: invoice.invoice_number,
      source: "repair_order",
    }, userId);

    toast.success(`Invoice ${invoice.invoice_number} created from completed repair`);
  } catch (err) {
    console.error("Repairs→Finance automation failed:", err);
  }
}

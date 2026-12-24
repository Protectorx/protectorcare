import { orgDateOf } from "@/lib/org-date";
import { supabase } from "@/integrations/supabase/client";
import { logAuditAction } from "@/lib/audit-log";
import { triggerWorkflow } from "@/lib/workflow-trigger";
import { toast } from "sonner";

/**
 * Field Service → Finance: When a field task is completed,
 * auto-generate an invoice if there's a billable amount.
 */
export async function onFieldTaskCompleted(
  tenantId: string,
  userId: string,
  task: { id: string; title: string; billable_amount?: number; partner_id?: string | null }
) {
  try {
    const amount = task.billable_amount || 0;
    if (amount <= 0) return;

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
        partner_id: task.partner_id || null,
        invoice_number: invoiceNumber,
        subtotal: amount,
        tax_amount: 0,
        total: amount,
        due_date: orgDateOf(Date.now() + 30 * 86400000),
        created_by: userId,
        source_type: "field_task" as any,
        source_id: task.id,
        notes: `Field service: ${task.title}`,
      } as any)
      .select("id, invoice_number")
      .single();

    if (error) { console.error("FieldService invoice failed:", error); return; }

    logAuditAction(tenantId, userId, "created", "invoice", invoice.id, null, {
      invoice_number: invoice.invoice_number,
      source: "field_service_automation",
    });

    triggerWorkflow("invoice_created", tenantId, {
      id: invoice.id,
      invoice_number: invoice.invoice_number,
      source: "field_task",
    }, userId);

    toast.success(`Invoice ${invoice.invoice_number} created from completed field task`);
  } catch (err) {
    console.error("FieldService→Finance automation failed:", err);
  }
}

import { supabase } from "@/integrations/supabase/client";
import { logAuditAction } from "@/lib/audit-log";
import { triggerWorkflow } from "@/lib/workflow-trigger";
import { toast } from "sonner";

/**
 * Rental → Finance: When a rental order is returned/completed,
 * auto-generate an invoice based on rental days × daily rate.
 */
export async function onRentalReturned(
  tenantId: string,
  userId: string,
  rental: { id: string; order_number: string; start_date: string; end_date: string | null; daily_rate: number; partner_id?: string | null }
) {
  try {
    const end = rental.end_date || new Date().toISOString().split("T")[0];
    const days = Math.max(1, Math.ceil((new Date(end).getTime() - new Date(rental.start_date).getTime()) / 86400000));
    const total = Math.round(days * rental.daily_rate * 100) / 100;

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
        partner_id: rental.partner_id || null,
        invoice_number: invoiceNumber,
        subtotal: total,
        tax_amount: 0,
        total,
        due_date: new Date(Date.now() + 30 * 86400000).toISOString().split("T")[0],
        created_by: userId,
        source_type: "rental_order" as any,
        source_id: rental.id,
        notes: `Rental ${rental.order_number}: ${days} days × $${rental.daily_rate}/day`,
      } as any)
      .select("id, invoice_number")
      .single();

    if (error) { console.error("Rental invoice failed:", error); return; }

    logAuditAction(tenantId, userId, "created", "invoice", invoice.id, null, {
      invoice_number: invoice.invoice_number,
      source: "rental_return_automation",
      rental_id: rental.id,
    });

    triggerWorkflow("invoice_created", tenantId, {
      id: invoice.id,
      invoice_number: invoice.invoice_number,
      source: "rental_order",
      total,
    }, userId);

    toast.success(`Invoice ${invoice.invoice_number} created from rental return`, {
      action: { label: "View", onClick: () => window.location.href = "/finance" },
    });
  } catch (err) {
    console.error("Rental→Finance automation failed:", err);
  }
}

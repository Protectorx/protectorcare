import { orgDateOf } from "@/lib/org-date";
import { supabase } from "@/integrations/supabase/client";
import { logAuditAction } from "@/lib/audit-log";
import { triggerWorkflow } from "@/lib/workflow-trigger";
import { toast } from "sonner";
import { dbUntyped } from "@/integrations/supabase/db";

/**
 * Subscriptions → Finance: Generate recurring invoices for active subscriptions.
 */
export async function generateSubscriptionInvoices(
  tenantId: string,
  userId: string,
  subscriptionIds?: string[]
) {
  try {
    let query = dbUntyped
      .from("subscriptions")
      .select("*")
      .eq("tenant_id", tenantId)
      .eq("status", "active")
      .eq("is_platform_billing", false) // never invoice the tenant's own PRTCAS plan row
      .is("deleted_at", null);

    if (subscriptionIds && subscriptionIds.length > 0) {
      query = query.in("id", subscriptionIds);
    }

    const { data: subs, error } = await query;
    if (!subs || subs.length === 0) {
      toast.info("No active subscriptions to invoice");
      return [];
    }

    const invoices: any[] = [];

    for (const sub of subs) {
      // Check if invoice already exists for this period
      const periodKey = new Date().toISOString().slice(0, 7); // YYYY-MM
      const { data: existing } = await (dbUntyped
        .from("invoices"))
        .select("id")
        .eq("tenant_id", tenantId)
        .eq("source_type", "subscription")
        .eq("source_id", sub.id)
        .gte("created_at", `${periodKey}-01`)
        .is("deleted_at", null)
        .limit(1);

      if (existing && existing.length > 0) continue; // Already invoiced this period

      const { count } = await supabase
        .from("invoices")
        .select("id", { count: "exact", head: true })
        .eq("tenant_id", tenantId)
        .is("deleted_at", null);

      const invoiceNumber = `SUB-${String((count || 0) + 1).padStart(4, "0")}`;
      const amount = Number(sub.recurring_amount || 0);

      const { data: invoice, error: invError } = await supabase
        .from("invoices")
        .insert({
          tenant_id: tenantId,
          invoice_number: invoiceNumber,
          partner_id: (sub as any).partner_id || null,
          subtotal: amount,
          tax_amount: 0,
          total: amount,
          status: "draft",
          due_date: orgDateOf(Date.now() + 14 * 86400000),
          created_by: userId,
          source_type: "subscription",
          source_id: sub.id,
          notes: `Recurring invoice: ${sub.name} (${sub.recurring_interval})`,
        } as any)
        .select("id, invoice_number")
        .single();

      if (invError) {
        console.error("Failed to create subscription invoice:", invError);
        continue;
      }

      logAuditAction(tenantId, userId, "created", "invoice", invoice.id, null, {
        source: "subscription_automation",
        subscription_id: sub.id,
        interval: sub.recurring_interval,
      });

      triggerWorkflow("invoice_created", tenantId, {
        id: invoice.id,
        invoice_number: invoice.invoice_number,
        total: amount,
        source: "subscription",
      }, userId);

      invoices.push(invoice);
    }

    if (invoices.length > 0) {
      toast.success(`${invoices.length} subscription invoice(s) generated`, {
        action: { label: "View", onClick: () => (window.location.href = "/finance") },
      });
    } else {
      toast.info("All active subscriptions already invoiced for this period");
    }

    return invoices;
  } catch (err) {
    console.error("Subscriptions→Finance automation failed:", err);
    throw err;
  }
}

import { orgToday } from "@/lib/org-date";
import { supabase } from "@/integrations/supabase/client";
import { logAuditAction } from "@/lib/audit-log";
import { triggerWorkflow } from "@/lib/workflow-trigger";
import { toast } from "sonner";
import { dbUntyped } from "@/integrations/supabase/db";

/**
 * POS → Finance: When a POS session is closed,
 * auto-create a sales revenue entry (invoice) in Finance for the session total.
 */
export async function onPosSessionClosed(
  tenantId: string,
  userId: string,
  session: { id: string; name: string; closing_balance: number; opening_balance: number }
) {
  try {
    const revenue = (session.closing_balance || 0) - (session.opening_balance || 0);
    if (revenue <= 0) return;

    // Check if already linked
    const { data: existing } = await (dbUntyped
      .from("invoices"))
      .select("id")
      .eq("tenant_id", tenantId)
      .eq("source_type", "pos_session")
      .eq("source_id", session.id)
      .is("deleted_at", null)
      .limit(1);

    if (existing && existing.length > 0) return;

    const { count } = await supabase
      .from("invoices")
      .select("id", { count: "exact", head: true })
      .eq("tenant_id", tenantId)
      .is("deleted_at", null);

    const invoiceNumber = `POS-${String((count || 0) + 1).padStart(4, "0")}`;

    const { data: invoice, error } = await supabase
      .from("invoices")
      .insert({
        tenant_id: tenantId,
        invoice_number: invoiceNumber,
        subtotal: revenue,
        tax_amount: 0,
        total: revenue,
        status: "paid",
        due_date: orgToday(),
        created_by: userId,
        source_type: "pos_session",
        source_id: session.id,
        notes: `POS Session: ${session.name} — Cash sales revenue`,
      } as any)
      .select("id, invoice_number")
      .single();

    if (error) {
      console.error("POS→Finance invoice failed:", error);
      return;
    }

    logAuditAction(tenantId, userId, "created", "invoice", invoice.id, null, {
      source: "pos_session_automation",
      session_id: session.id,
      revenue,
    });

    triggerWorkflow("invoice_created", tenantId, {
      id: invoice.id,
      invoice_number: invoice.invoice_number,
      total: revenue,
      source: "pos_session",
    }, userId);

    toast.success(`Revenue entry ${invoice.invoice_number} created from POS session`);
  } catch (err) {
    console.error("POS→Finance automation failed:", err);
  }
}

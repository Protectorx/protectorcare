import { orgToday } from "@/lib/org-date";
import { supabase } from "@/integrations/supabase/client";
import { logAuditAction } from "@/lib/audit-log";
import { triggerWorkflow } from "@/lib/workflow-trigger";
import { toast } from "sonner";
import { dbUntyped } from "@/integrations/supabase/db";

/**
 * Expenses → Finance: When an expense is approved, auto-create a vendor bill in Finance.
 */
export async function onExpenseApproved(
  tenantId: string,
  userId: string,
  expense: { id: string; description: string; amount: number; employee_id?: string | null; category?: string }
) {
  try {
    // Check if a bill already exists for this expense
    const { data: existing } = await (dbUntyped
      .from("invoices"))
      .select("id")
      .eq("tenant_id", tenantId)
      .eq("source_type", "expense")
      .eq("source_id", expense.id)
      .is("deleted_at", null)
      .limit(1);

    if (existing && existing.length > 0) return;

    // Generate bill number
    const { count } = await supabase
      .from("invoices")
      .select("id", { count: "exact", head: true })
      .eq("tenant_id", tenantId)
      .is("deleted_at", null);

    const billNumber = `EXP-${String((count || 0) + 1).padStart(4, "0")}`;

    const { data: bill, error } = await supabase
      .from("invoices")
      .insert({
        tenant_id: tenantId,
        invoice_number: billNumber,
        subtotal: expense.amount,
        tax_amount: 0,
        total: expense.amount,
        status: "draft",
        invoice_type: "vendor_bill",
        due_date: orgToday(),
        created_by: userId,
        source_type: "expense",
        source_id: expense.id,
        notes: `Auto-generated from approved expense: ${expense.description} (${expense.category || "general"})`,
      } as any)
      .select("id, invoice_number")
      .single();

    if (error) {
      console.error("Failed to auto-create expense bill:", error);
      return;
    }

    logAuditAction(tenantId, userId, "created", "invoice", bill.id, null, {
      source: "expense_approved_automation",
      expense_id: expense.id,
      invoice_number: bill.invoice_number,
    });

    triggerWorkflow("invoice_created", tenantId, {
      id: bill.id,
      invoice_number: bill.invoice_number,
      total: expense.amount,
      source: "expense",
    }, userId);

    toast.success(`Expense bill ${bill.invoice_number} auto-created`, {
      action: { label: "View", onClick: () => (window.location.href = "/finance") },
    });
  } catch (err) {
    console.error("Expenses→Finance automation failed:", err);
  }
}

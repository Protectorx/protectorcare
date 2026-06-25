import { supabase } from "@/integrations/supabase/client";
import { logAuditAction } from "@/lib/audit-log";
import { triggerWorkflow } from "@/lib/workflow-trigger";
import { toast } from "sonner";

/**
 * Projects → Finance
 * Project marked complete → generate final invoice from unbilled time + expenses.
 */
export async function onProjectCompleted(
  tenantId: string,
  userId: string,
  project: {
    id: string;
    name: string;
    partnerId?: string;
    unbilledHours: number;
    hourlyRate: number;
    unbilledExpenses: number;
  }
) {
  const laborTotal = project.unbilledHours * project.hourlyRate;
  const subtotal = laborTotal + project.unbilledExpenses;

  if (subtotal <= 0) {
    toast.info(`No unbilled items for project ${project.name}`);
    return;
  }

  const { data: inv } = await supabase
    .from("invoices")
    .select("id")
    .eq("tenant_id", tenantId)
    .eq("source_type", "project")
    .eq("source_id", project.id)
    .is("deleted_at", null)
    .maybeSingle();

  if (inv) {
    toast.info(`Invoice already exists for project ${project.name}`);
    return;
  }

  const { data: count } = await supabase
    .from("invoices")
    .select("id", { count: "exact", head: true })
    .eq("tenant_id", tenantId);

  const invoiceNumber = `INV-PROJ-${String((count as unknown as number) || 0 + 1).padStart(4, "0")}`;

  const { data: invoice, error } = await supabase
    .from("invoices")
    .insert({
      tenant_id: tenantId,
      invoice_number: invoiceNumber,
      partner_id: project.partnerId || null,
      subtotal,
      tax_amount: 0,
      total: subtotal,
      due_date: new Date(Date.now() + 30 * 86400000).toISOString().split("T")[0],
      created_by: userId,
      source_type: "project",
      source_id: project.id,
      notes: `Final invoice for project: ${project.name}. Labor: ${project.unbilledHours}h × $${project.hourlyRate}/h = $${laborTotal.toFixed(2)}. Expenses: $${project.unbilledExpenses.toFixed(2)}.`,
    })
    .select("id")
    .single();

  if (error || !invoice) {
    console.error("Failed to create project invoice:", error);
    return;
  }

  logAuditAction(tenantId, userId, "created", "invoice", invoice.id, null, {
    invoice_number: invoiceNumber,
    source: "project_completion",
    project_id: project.id,
  });

  triggerWorkflow("invoice_created", tenantId, { id: invoice.id, source: "project" }, userId);

  toast.success(`Invoice ${invoiceNumber} created for project ${project.name}`, {
    action: { label: "View", onClick: () => window.location.assign("/finance") },
  });
}

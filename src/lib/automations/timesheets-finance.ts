import { supabase } from "@/integrations/supabase/client";
import { logAuditAction } from "@/lib/audit-log";
import { triggerWorkflow } from "@/lib/workflow-trigger";
import { toast } from "sonner";

/**
 * Timesheets → Finance: Generate invoices from billable timesheet entries.
 * Groups by project, creates one invoice per project.
 */
export async function generateInvoicesFromTimesheets(
  tenantId: string,
  userId: string,
  entryIds: string[],
  hourlyRate: number = 50
) {
  try {
    // Fetch selected billable timesheet entries
    const { data: entries, error } = await supabase
      .from("timesheets")
      .select("*, projects(name)")
      .in("id", entryIds)
      .eq("is_billable", true);
    if (!entries || entries.length === 0) {
      toast.error("No billable entries selected");
      return [];
    }

    // Group by project
    const byProject: Record<string, { projectName: string; partnerId: string | null; totalHours: number; entries: any[] }> = {};

    for (const e of entries) {
      const projectId = e.project_id || "no-project";
      if (!byProject[projectId]) {
        byProject[projectId] = {
          projectName: (e as any).projects?.name || "Unbilled Time",
          // projects has no partner_id column; no partner linkage from a project.
          partnerId: null as string | null,
          totalHours: 0,
          entries: [],
        };
      }
      byProject[projectId].totalHours += Number(e.hours || 0);
      byProject[projectId].entries.push(e);
    }

    const invoices: any[] = [];

    for (const [projectId, group] of Object.entries(byProject)) {
      const total = Math.round(group.totalHours * hourlyRate * 100) / 100;

      const { count } = await supabase
        .from("invoices")
        .select("id", { count: "exact", head: true })
        .eq("tenant_id", tenantId)
        .is("deleted_at", null);

      const invoiceNumber = `TS-${String((count || 0) + 1).padStart(4, "0")}`;

      const { data: invoice, error: invError } = await supabase
        .from("invoices")
        .insert({
          tenant_id: tenantId,
          invoice_number: invoiceNumber,
          partner_id: group.partnerId,
          subtotal: total,
          tax_amount: 0,
          total,
          status: "draft",
          due_date: new Date(Date.now() + 30 * 86400000).toISOString().split("T")[0],
          created_by: userId,
          source_type: "timesheet",
          source_id: projectId !== "no-project" ? projectId : null,
          notes: `Billable hours: ${group.totalHours}h @ $${hourlyRate}/h — ${group.projectName}`,
        } as any)
        .select("id, invoice_number")
        .single();

      if (invError) {
        console.error("Failed to create timesheet invoice:", invError);
        continue;
      }

      // Mark timesheet entries as invoiced (timesheets has an `invoiced`
      // boolean; there is no `notes` column — that was the wiring bug).
      await supabase
        .from("timesheets")
        .update({ invoiced: true } as any)
        .in("id", group.entries.map((e: any) => e.id));

      logAuditAction(tenantId, userId, "created", "invoice", invoice.id, null, {
        source: "timesheet_automation",
        hours: group.totalHours,
        rate: hourlyRate,
      });

      triggerWorkflow("invoice_created", tenantId, {
        id: invoice.id,
        invoice_number: invoice.invoice_number,
        total,
        source: "timesheet",
      }, userId);

      invoices.push(invoice);
    }

    if (invoices.length > 0) {
      toast.success(`${invoices.length} invoice(s) created from timesheets`, {
        action: { label: "View", onClick: () => (window.location.href = "/finance") },
      });
    }

    return invoices;
  } catch (err) {
    console.error("Timesheets→Finance automation failed:", err);
    throw err;
  }
}

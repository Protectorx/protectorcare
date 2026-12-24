import { orgDateOf } from "@/lib/org-date";
import { supabase } from "@/integrations/supabase/client";
import { dbRpc } from "@/integrations/supabase/db";
import { logAuditAction } from "@/lib/audit-log";
import { triggerWorkflow } from "@/lib/workflow-trigger";

export interface TimesheetInvoiceResult {
  created: Array<{ id: string; invoice_number: string; projectName: string; hours: number; total: number }>;
  failed: Array<{ projectName: string; hours: number; error: string }>;
  skippedAlreadyInvoiced: number;
}

/**
 * Timesheets → Finance: invoice billable, not-yet-invoiced timesheet entries at the rate the
 * operator entered. One invoice per project (entries without a project form their own group).
 *
 * Every invoice is keyed to a real row (source_type 'timesheet', source_id = the group's first
 * entry), which the invoice source-integrity trigger requires and which is unique per invoice.
 * Numbers come from the per-tenant counter, entries are marked invoiced only after their invoice
 * exists, and failures are returned rather than logged-and-skipped, so the caller can only report
 * success for invoices that really exist.
 */
export async function generateInvoicesFromTimesheets(
  tenantId: string,
  userId: string,
  entryIds: string[],
  hourlyRate: number,
): Promise<TimesheetInvoiceResult> {
  if (!(Number.isFinite(hourlyRate) && hourlyRate > 0)) {
    throw new Error("Enter the hourly rate to bill — there is no default rate.");
  }
  const result: TimesheetInvoiceResult = { created: [], failed: [], skippedAlreadyInvoiced: 0 };
  if (entryIds.length === 0) return result;

  const { data: entries, error } = await supabase
    .from("timesheets")
    .select("*, projects(name)")
    .in("id", entryIds)
    .eq("is_billable", true);
  if (error) throw new Error(`Couldn't load timesheet entries: ${error.message}`);

  const open = (entries ?? []).filter((e: any) => !e.invoiced);
  result.skippedAlreadyInvoiced = (entries ?? []).length - open.length;

  const byProject: Record<string, { projectName: string; totalHours: number; entries: any[] }> = {};
  for (const e of open) {
    const key = e.project_id || "no-project";
    if (!byProject[key]) {
      byProject[key] = { projectName: (e as any).projects?.name || "Time without a project", totalHours: 0, entries: [] };
    }
    byProject[key].totalHours += Number(e.hours || 0);
    byProject[key].entries.push(e);
  }

  for (const group of Object.values(byProject)) {
    const hours = Math.round(group.totalHours * 100) / 100;
    const total = Math.round(hours * hourlyRate * 100) / 100;
    const anchor = [...group.entries].map((e) => e.id as string).sort()[0];
    try {
      const { data: invoiceNumber, error: numErr } = await dbRpc<string>("next_invoice_number", { _tenant: tenantId, _prefix: "TS" });
      if (numErr || !invoiceNumber) throw new Error(numErr?.message || "no invoice number");

      const { data: invoice, error: invError } = await supabase
        .from("invoices")
        .insert({
          tenant_id: tenantId,
          invoice_number: invoiceNumber,
          partner_id: null,
          subtotal: total,
          tax_amount: 0,
          total,
          status: "draft",
          due_date: orgDateOf(Date.now() + 30 * 86400000),
          created_by: userId,
          source_type: "timesheet",
          source_id: anchor,
          notes: `Billable hours: ${hours}h @ $${hourlyRate}/h — ${group.projectName} (${group.entries.length} entr${group.entries.length === 1 ? "y" : "ies"})`,
        } as any)
        .select("id, invoice_number")
        .single();
      if (invError || !invoice) throw new Error(invError?.message || "invoice not created");

      const { data: marked, error: markErr } = await supabase
        .from("timesheets")
        .update({ invoiced: true } as any)
        .in("id", group.entries.map((e: any) => e.id))
        .select("id");
      if (markErr || (marked ?? []).length !== group.entries.length) {
        throw new Error(`invoice ${invoice.invoice_number} was created but its entries could not all be marked invoiced${markErr ? `: ${markErr.message}` : ""} — check them before invoicing again`);
      }

      logAuditAction(tenantId, userId, "created", "invoice", invoice.id, null, {
        source: "timesheet_automation", hours, rate: hourlyRate, entries: group.entries.length,
      });
      triggerWorkflow("invoice_created", tenantId, {
        id: invoice.id, invoice_number: invoice.invoice_number, total, source: "timesheet",
      }, userId);
      result.created.push({ id: invoice.id, invoice_number: invoice.invoice_number, projectName: group.projectName, hours, total });
    } catch (e) {
      result.failed.push({ projectName: group.projectName, hours, error: (e as Error).message });
    }
  }
  return result;
}

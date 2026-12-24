import { orgDateOf } from "@/lib/org-date";
import { supabase } from "@/integrations/supabase/client";
import { dbRpc } from "@/integrations/supabase/db";
import { logAuditAction } from "@/lib/audit-log";
import { triggerWorkflow } from "@/lib/workflow-trigger";

export interface TimesheetInvoiceResult {
  created: Array<{ id: string; invoice_number: string; projectName: string; hours: number; total: number }>;
  failed: Array<{ projectName: string; hours: number; error: string }>;
  skippedAlreadyInvoiced: number;
  /** Entries given but left for the next run (more than ENTRIES_PER_RUN were given). */
  remaining: number;
}

/** How many entry ids one read asks for: well under the row cap, and a short enough address. */
const ID_BATCH = 200;
/** The most entries one run bills for a project: they are marked invoiced in one request, whose address must stay
 *  short (SEC4). A project with more open entries gets one invoice a run, for its first this many by id; the rest
 *  wait for the next run (`remaining`). Not several invoices in one run: each invoice is de-duplicated by its first
 *  entry, and parts of one backlog would shift whenever an entry is added or removed, so a re-run after a failed mark
 *  could bill a part again (SEC18 moves the invoice and its marks into one server-side transaction). */
export const ENTRIES_PER_INVOICE = 200;
/** The most entries one run looks at (in id order); the rest wait for the next run (`remaining`), so a backlog of
 *  thousands is not read and invoiced in one go, past the API's request limits. Give a run the entries still open:
 *  one already invoiced counts toward this too (the Timesheets screen reads the open ones again after each run). */
export const ENTRIES_PER_RUN = 2000;

/**
 * Timesheets → Finance: invoice billable, not-yet-invoiced timesheet entries at the rate the
 * operator entered. One invoice per project a run (entries without a project form their own group), for at most
 * ENTRIES_PER_INVOICE of its entries.
 *
 * Every invoice is keyed to a real row (source_type 'timesheet', source_id = the project's first open
 * entry by id), which the invoice source-integrity trigger requires and which is unique per invoice.
 * Numbers come from the per-tenant counter, entries are marked invoiced only after their invoice
 * exists, in one request per invoice and only while not yet invoiced, and failures are returned rather than
 * logged-and-skipped, so the caller can only report success for invoices that really exist.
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
  const result: TimesheetInvoiceResult = { created: [], failed: [], skippedAlreadyInvoiced: 0, remaining: 0 };
  if (entryIds.length === 0) return result;
  const ids = [...new Set(entryIds)].sort();
  const thisRun = ids.slice(0, ENTRIES_PER_RUN);
  result.remaining = ids.length - thisRun.length;

  // A batch of ids at a time: one request for thousands would pass the data API's row cap (1,000) and make an address
  // too long to send (SEC4).
  const entries: any[] = [];
  for (let i = 0; i < thisRun.length; i += ID_BATCH) {
    const { data, error } = await supabase
      .from("timesheets")
      .select("*, projects(name)")
      .in("id", thisRun.slice(i, i + ID_BATCH))
      .eq("is_billable", true);
    if (error) throw new Error(`Couldn't load timesheet entries: ${error.message}`);
    entries.push(...(data ?? []));
  }

  const open = entries.filter((e: any) => !e.invoiced);
  result.skippedAlreadyInvoiced = entries.length - open.length;

  const byProject: Record<string, { projectName: string; entries: any[] }> = {};
  for (const e of open) {
    const key = e.project_id || "no-project";
    if (!byProject[key]) {
      byProject[key] = { projectName: (e as any).projects?.name || "Time without a project", entries: [] };
    }
    byProject[key].entries.push(e);
  }

  for (const group of Object.values(byProject)) {
    const sorted = [...group.entries].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    // one invoice a run, for the project's first ENTRIES_PER_INVOICE open entries; the rest wait for the next run
    const part = sorted.slice(0, ENTRIES_PER_INVOICE);
    result.remaining += sorted.length - part.length;
    {
      const projectName = group.projectName;
      const hours = Math.round(part.reduce((sum, e) => sum + Number(e.hours || 0), 0) * 100) / 100;
      const total = Math.round(hours * hourlyRate * 100) / 100;
      const anchor = part[0].id as string;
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
            notes: `Billable hours: ${hours}h @ $${hourlyRate}/h — ${projectName} (${part.length} entr${part.length === 1 ? "y" : "ies"})`,
          } as any)
          .select("id, invoice_number")
          .single();
        if (invError || !invoice) throw new Error(invError?.message || "invoice not created");

        // One request for the whole part (at most ENTRIES_PER_INVOICE ids), and only entries not yet invoiced: if
        // another run got to one first, the count falls short and this invoice is reported for checking.
        const { data: marked, error: markErr } = await supabase
          .from("timesheets")
          .update({ invoiced: true } as any)
          .in("id", part.map((e: any) => e.id))
          .eq("invoiced", false)
          .select("id");
        if (markErr || (marked ?? []).length !== part.length) {
          throw new Error(`invoice ${invoice.invoice_number} was created but its entries could not all be marked invoiced${markErr ? `: ${markErr.message}` : ""} — check them before invoicing again`);
        }

        logAuditAction(tenantId, userId, "created", "invoice", invoice.id, null, {
          source: "timesheet_automation", hours, rate: hourlyRate, entries: part.length,
        });
        triggerWorkflow("invoice_created", tenantId, {
          id: invoice.id, invoice_number: invoice.invoice_number, total, source: "timesheet",
        }, userId);
        result.created.push({ id: invoice.id, invoice_number: invoice.invoice_number, projectName, hours, total });
      } catch (e) {
        result.failed.push({ projectName, hours, error: (e as Error).message });
      }
    }
  }
  return result;
}

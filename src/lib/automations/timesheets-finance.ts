import { dbRpc } from "@/integrations/supabase/db";
import { logAuditAction } from "@/lib/audit-log";

export interface TimesheetInvoiceResult {
  created: Array<{ id: string; invoice_number: string; projectName: string; hours: number; total: number }>;
  /** Entries given but left for the next run (more than ENTRIES_PER_RUN were given). */
  remaining: number;
}

/** The most entries one run bills, in id order; the rest wait for the next run (`remaining`). The server function
 *  refuses more than this in one call (public.invoice_timesheet_entries, SEC18), so a backlog of thousands is not
 *  billed in one request, past the API's request limits (SEC4). Give a run the entries still open: the function
 *  refuses the whole run if any of them is already invoiced (the Timesheets screen reads the open ones again after
 *  each run). */
export const ENTRIES_PER_RUN = 2000;

interface ServerInvoice { id: string; invoice_number: string; project_name: string; hours: number | string; total: number | string; entries: number }

/**
 * Timesheets → Finance: invoice billable, not-yet-invoiced timesheet entries at the rate the operator entered. One
 * draft invoice per project (entries without a project form their own group), for all of the run's entries of that
 * project.
 *
 * It is one call to public.invoice_timesheet_entries (SEC18), which does it all in one database transaction: it
 * locks the entries, refuses the whole run if any is not the caller's organisation's, not billable, has negative
 * hours, is already invoiced or is already the key of a live timesheet invoice, and only then numbers, inserts and
 * marks. So an invoice exists only together with the marks on exactly
 * its entries, and a second run with any of the same entries (another tab, the automation) is refused rather than
 * billing them again. A refusal throws with the server's reason; nothing was invoiced. The invoice_created workflow
 * event is queued by the database when each invoice is inserted (tg_workflow_event), so none is sent from here.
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
  const result: TimesheetInvoiceResult = { created: [], remaining: 0 };
  const ids = [...new Set(entryIds.filter(Boolean))].sort();
  if (ids.length === 0) return result;
  const thisRun = ids.slice(0, ENTRIES_PER_RUN);
  result.remaining = ids.length - thisRun.length;

  const { data, error } = await dbRpc<{ created?: ServerInvoice[] }>("invoice_timesheet_entries", {
    _entry_ids: thisRun,
    _hourly_rate: hourlyRate,
  });
  // A refusal says itself that nothing was invoiced. A network failure or a timeout may come after the server
  // committed: the screen reads the entries again either way, and a retry of billed entries is refused.
  if (error) throw new Error(`Timesheet invoicing failed: ${error.message}`);

  for (const c of data?.created ?? []) {
    const hours = Number(c.hours);
    const total = Number(c.total);
    logAuditAction(tenantId, userId, "created", "invoice", c.id, null, {
      source: "timesheet_automation", hours, rate: hourlyRate, entries: c.entries,
    });
    result.created.push({ id: c.id, invoice_number: c.invoice_number, projectName: c.project_name, hours, total });
  }
  return result;
}

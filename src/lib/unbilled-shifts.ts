// The shifts Finance → From Shifts offers to bill: completed, delivered on or before today, and not on
// a live invoice. This is the server's own rule: bill_completed_shift / bill_selected_shifts bill any
// completed shift that public.shift_invoice_id() does not already place on an invoice, the hourly
// sweeper (bill_unbilled_completed_shifts) does the same, and Billing Ops counts those shifts as
// "Delivered, not yet billed" and links here.
//
// It deliberately does NOT filter on client_shifts.compliance_status. Only the web completion wizard
// sets that to 'completed'; the worker app's clock-out (worker_mobile_clock_out /
// worker_mobile_complete_shift) completes and bills a shift without touching it. Filtering on it hid
// every app-completed shift the server had not billed (e.g. one refused for a missing price), and
// the tab then said "Every completed shift is on an invoice" while Billing Ops listed them as
// unbilled (E2E #12 follow-up).
//
// It scans newest first in pages, so already-billed shifts never crowd an older unbilled one out of
// a fixed window. `complete` is false only when the scan stopped at `maxScan` with older shifts left
// unchecked; the caller must then not claim that everything is invoiced.
import { dbUntyped } from "@/integrations/supabase/db";
import { fetchShiftInvoiceMap } from "@/lib/billing-week";

export const UNBILLED_PAGE_SIZE = 500; // under PostgREST's default 1000-row cap
export const UNBILLED_MAX_SCAN = 5000;

export type UnbilledScan<T> = { shifts: T[]; complete: boolean; scanned: number };

export async function fetchUnbilledCompletedShifts<T extends { id: string } = { id: string } & Record<string, unknown>>(
  tenantId: string,
  today: string,
  { pageSize = UNBILLED_PAGE_SIZE, maxScan = UNBILLED_MAX_SCAN }: { pageSize?: number; maxScan?: number } = {},
): Promise<UnbilledScan<T>> {
  const shifts: T[] = [];
  let scanned = 0;
  for (;;) {
    const { data, error } = await dbUntyped
      .from("client_shifts")
      .select("*, employees(full_name), clients(name, email)")
      .eq("tenant_id", tenantId)
      .eq("status", "completed")
      .lte("shift_date", today) // F-022: never invoice future-dated shifts
      .order("shift_date", { ascending: false })
      .order("id", { ascending: true }) // a total order, so pages never skip or repeat a shift
      .range(scanned, scanned + pageSize - 1);
    if (error) throw new Error(error.message);
    const page = (data ?? []) as T[];
    scanned += page.length;
    if (page.length > 0) {
      // Throws on a failed lookup: an unknown billing state is an error, never "not billed".
      const billed = await fetchShiftInvoiceMap(tenantId, page.map((s) => s.id));
      for (const s of page) if (!billed.has(s.id)) shifts.push(s);
    }
    if (page.length < pageSize) return { shifts, complete: true, scanned };
    if (scanned >= maxScan) return { shifts, complete: false, scanned };
  }
}

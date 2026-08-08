import { dbRpc } from "@/integrations/supabase/db";

/**
 * Next invoice number for a tenant + prefix, from the server-side counter.
 *
 * This replaces three copies of a count(*)-based generator that all carried the same
 * destructuring bug — `const { data: count }` on a head-only query, where `data` is always
 * null — so every invoice they ever produced was numbered `-0001`. Nothing collided only
 * because no UNIQUE constraint existed; that constraint exists now, so a recurrence of the
 * bug fails loudly instead of silently corrupting claim reconciliation.
 *
 * The counter (`invoice_counters` + `next_invoice_number()`) is shared with server-side
 * billing (`bill_completed_shift`), so browser-billed and server-billed invoices draw from
 * one sequence and can never collide with each other. A count(*) approach could not offer
 * that, and also races against itself across two open tabs; the counter row-locks.
 *
 * If the RPC is unreachable, billing must not be blocked over a label: fall back to a
 * timestamp-unique number that still satisfies the UNIQUE constraint.
 */
export async function nextInvoiceNumber(tenantId: string, prefix: string): Promise<string> {
  try {
    const { data, error } = await dbRpc<string>("next_invoice_number", {
      _tenant: tenantId,
      _prefix: prefix,
    });
    if (!error && typeof data === "string" && data.startsWith(prefix)) return data;
  } catch {
    /* fall through to the timestamp fallback */
  }
  return `${prefix}-T${Date.now()}`;
}

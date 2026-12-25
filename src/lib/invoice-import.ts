import { supabase } from "@/integrations/supabase/client";
import { dbRpc } from "@/integrations/supabase/db";
import { insertMutation } from "@/lib/migrate-mutation";

/**
 * CSV invoices, imported the way the server allows (20261224220400_invoices_payments_server.sql): created
 * as a manual draft with one line for the imported total (a manual invoice's amounts come from its lines),
 * then given the CSV's status, and a paid one settled by a recorded payment for what is still owed.
 */

const ISSUED = ["sent", "approved", "overdue", "disputed", "hold"];

/** The one line an imported invoice carries, so the server's total is the CSV's. */
export async function addImportedInvoiceLine(tenantId: string, invoiceId: string, total: number): Promise<void> {
  await insertMutation("invoice_line_items", {
    tenant_id: tenantId, invoice_id: invoiceId, description: "Imported invoice total",
    quantity: 1, unit_price: total, tax_rate: 0, sort_order: 0,
  });
}

/**
 * Gives an imported invoice its CSV status. Returns a note when that could not be done; the invoice itself
 * is in (as a draft or issued), and importing the row again (update duplicates) finishes it.
 */
export async function applyImportedInvoiceStatus(id: string, status: string): Promise<string | null> {
  const s = status.trim().toLowerCase();
  if (!s || s === "draft") return null;
  const target = s === "paid" ? "sent" : s;
  if (![...ISSUED, "cancelled", "rejected"].includes(target)) {
    return `imported as a draft: "${status}" is not a status the app knows`;
  }
  const { data: current, error: readError } = await supabase.from("invoices").select("status").eq("id", id).single();
  if (readError) return `imported, but its status couldn't be read: ${readError.message}`;
  let now = (current as { status?: string } | null)?.status ?? "draft";
  if (now === "draft") {
    const { error } = await supabase.from("invoices").update({ status: target as never }).eq("id", id);
    if (error) return `imported as a draft; it couldn't be marked ${target}: ${error.message}`;
    now = target;
  }
  if (s !== "paid" || !ISSUED.includes(now)) return null;
  const { data: owed, error: owedError } = await dbRpc<number>("invoice_outstanding", { _invoice_id: id });
  if (owedError) return `issued, but what is owed couldn't be read: ${owedError.message}`;
  if (!(Number(owed) > 0)) return "issued; nothing is owed on it, so it was not marked paid";
  const { error: payError } = await dbRpc("record_payment", {
    _invoice_id: id, _amount: Number(owed), _method: "other", _reference: "Imported (data migration)", _idempotency_key: `import:${id}`,
  });
  return payError ? `issued, but its payment couldn't be recorded: ${payError.message}` : null;
}

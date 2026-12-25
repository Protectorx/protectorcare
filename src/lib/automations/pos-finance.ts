import { orgToday } from "@/lib/org-date";
import { supabase } from "@/integrations/supabase/client";
import { logAuditAction } from "@/lib/audit-log";
import { triggerWorkflow } from "@/lib/workflow-trigger";
import { toast } from "sonner";
import { dbRpc, dbUntyped } from "@/integrations/supabase/db";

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

    // Already linked: finish it if an earlier run stopped part-way (still a draft, or issued but unpaid).
    const { data: existing } = await (dbUntyped
      .from("invoices"))
      .select("id, invoice_number, status")
      .eq("tenant_id", tenantId)
      .eq("source_type", "pos_session")
      .eq("source_id", session.id)
      .is("deleted_at", null)
      .limit(1);

    let invoice: { id: string; invoice_number: string; status: string } | null = existing?.[0] ?? null;
    const created = !invoice;
    if (!invoice) {
      const { count } = await supabase
        .from("invoices")
        .select("id", { count: "exact", head: true })
        .eq("tenant_id", tenantId)
        .is("deleted_at", null);

      const invoiceNumber = `POS-${String((count || 0) + 1).padStart(4, "0")}`;

      const { data, error } = await supabase
        .from("invoices")
        .insert({
          tenant_id: tenantId,
          invoice_number: invoiceNumber,
          subtotal: revenue,
          tax_amount: 0,
          total: revenue,
          // Created as a draft, issued, then paid by a recorded cash payment (the server marks it paid).
          status: "draft",
          due_date: orgToday(),
          created_by: userId,
          source_type: "pos_session",
          source_id: session.id,
          notes: `POS Session: ${session.name} — Cash sales revenue`,
        } as any)
        .select("id, invoice_number")
        .single();

      if (error || !data) {
        console.error("POS→Finance invoice failed:", error);
        toast.error(`The POS session's revenue invoice wasn't created: ${error?.message ?? "no row returned"}`);
        return;
      }
      invoice = { ...(data as { id: string; invoice_number: string }), status: "draft" };
    }
    if (invoice.status === "paid" || invoice.status === "cancelled") return;

    // Issue it and record the session's cash takings against it: the server marks it paid when the
    // payment covers it (record_payment; the key makes a re-run record it once). A re-run finishes an
    // invoice an earlier run left part-way.
    const { error: issueError } = invoice.status === "draft"
      ? await supabase.from("invoices").update({ status: "sent" } as any).eq("id", invoice.id)
      : { error: null };
    const { error: payError } = issueError ? { error: issueError } : await dbRpc("record_payment", {
      _invoice_id: invoice.id, _amount: revenue, _method: "cash", _reference: `POS session ${session.name}`,
      _idempotency_key: `pos-session:${session.id}`,
    });
    if (payError) {
      console.error("POS→Finance payment failed:", payError);
      toast.error(`POS invoice ${invoice.invoice_number}: its cash payment wasn't recorded (${payError.message}). Record it in Finance${issueError ? " after sending the invoice (it is still a draft)" : ""}.`);
      return;
    }
    if (!created) return;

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

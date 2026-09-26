// F3.2 — approve a draft coordination billing entry: create the invoice + line item,
// debit the participant's Coordination funding bucket, draft the NDIS 0106 claim, and
// mark the entry billed. Human-in-the-loop: entries stay 'draft' until a coordinator
// approves here.
import { supabase } from "@/integrations/supabase/client";
import { dbUntyped, dbRpc } from "@/integrations/supabase/db";
import { logAuditAction } from "@/lib/audit-log";
import { checkFunding, spendFunding } from "@/lib/funding-engine";
import { insertMutation } from "@/lib/migrate-mutation";

export async function approveCoordinationBilling(
  entryId: string,
  tenantId: string,
  userId: string,
): Promise<{ ok: boolean; error?: string }> {
  const { data: entry } = await dbUntyped
    .from("coordinator_billing_entries")
    .select("id, client_id, segment, support_item_number, duration_minutes, unit_price, total_amount, status")
    .eq("id", entryId)
    .single();

  if (!entry) return { ok: false, error: "not_found" };
  if (entry.status !== "draft") return { ok: false, error: "not_draft" };
  const total = Number(entry.total_amount) || 0;
  if (!(total > 0)) return { ok: false, error: "unpriced" };

  const hours = Math.round((Number(entry.duration_minutes) / 60) * 100) / 100;

  // Per-tenant counter, not count(*)+1: a count collides with the live-number unique index as soon
  // as any invoice has been deleted or numbered by another path.
  const { data: invoiceNumber, error: numErr } = await dbRpc<string>("next_invoice_number", { _tenant: tenantId, _prefix: "INV-COORD" });
  if (numErr || !invoiceNumber) return { ok: false, error: `invoice number: ${numErr?.message ?? "none returned"}` };

  const { data: invoice, error } = await supabase.from("invoices").insert({
    tenant_id: tenantId,
    invoice_number: invoiceNumber,
    subtotal: total, tax_amount: 0, total,
    due_date: new Date(Date.now() + 14 * 86400000).toISOString().split("T")[0],
    created_by: userId,
    source_type: "coordination", source_id: entry.id,
    notes: `Support Coordination (0106): ${entry.duration_minutes} min.`,
  } as never).select("id").single();

  if (error || !invoice) return { ok: false, error: `invoice not created: ${error?.message ?? "no row returned"}` };

  await insertMutation("invoice_line_items", {
    tenant_id: tenantId, invoice_id: invoice.id,
    description: `NDIS ${entry.support_item_number}: Support Coordination (${entry.duration_minutes} min)`,
    quantity: hours, unit_price: Number(entry.unit_price) || 0, tax_rate: 0,
    service_date: new Date().toISOString().slice(0, 10), sort_order: 1,
  });

  // Debit the Coordination funding bucket (Stage E: coordination category).
  try {
    const fc = await checkFunding(entry.client_id, entry.segment || "ndis", "coordination", 0);
    if (fc.bucketId) await spendFunding(fc.bucketId, total, tenantId, userId, { type: "invoice", id: invoice.id });
  } catch (e) {
    console.warn("Coordination budget debit failed (non-fatal):", e);
  }

  // Draft the NDIS claim (PRTCAS lodges).
  try {
    await dbUntyped.from("ndis_claims").insert({
      tenant_id: tenantId, client_id: entry.client_id,
      support_item_number: entry.support_item_number,
      quantity: hours, unit_price: Number(entry.unit_price) || 0, total,
      claim_date: new Date().toISOString().slice(0, 10),
      status: "draft", invoice_id: invoice.id,
      notes: "Auto-generated from approved coordination time.",
    });
  } catch (e) {
    console.warn("Coordination NDIS claim draft failed (non-fatal):", e);
  }

  const { data: marked, error: markErr } = await dbUntyped.from("coordinator_billing_entries").update({
    status: "billed", invoice_id: invoice.id, updated_at: new Date().toISOString(),
  }).eq("id", entryId).select("id");
  if (markErr || !marked || marked.length === 0) {
    return { ok: false, error: `invoice ${invoiceNumber} was created but the entry could not be marked billed${markErr ? `: ${markErr.message}` : ""}` };
  }

  logAuditAction(tenantId, userId, "coordination_billed", "coordinator_billing_entries", entryId, null, {
    invoice_id: invoice.id, total, client_id: entry.client_id,
  });
  return { ok: true };
}

import { supabase } from "@/integrations/supabase/client";
import { logAuditAction } from "@/lib/audit-log";
import { triggerWorkflow } from "@/lib/workflow-trigger";
import { resolveBillingPartner } from "@/lib/automations/billing-partner-lookup";
import { toast } from "sonner";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";
import { dbUntyped } from "@/integrations/supabase/db";

/**
 * Aged Care (HCP) → Finance
 * Completed Aged Care shift → auto-create invoice using HCP subsidy rates.
 * Kept fully separate from NDIS billing logic.
 */
export async function onAgedCareShiftCompleted(
  tenantId: string,
  userId: string,
  shift: {
    id: string;
    clientId: string;
    clientName: string;
    employeeId: string;
    workedHours: number;
    hourlyRate: number;
    shiftDate: string;
  }
) {
  // Look up the shift to determine segment and HCP pricing
  const { data: shiftRecord } = await dbUntyped.from("client_shifts")
    .select("segment, unit_price, hcp_level, notes")
    .eq("id", shift.id)
    .single();

  // Only process aged care / HCP shifts
  if (shiftRecord?.segment && shiftRecord.segment !== "aged_care") return;

  // Try to get HCP rate for the client's care plan level
  let effectiveRate = shift.hourlyRate;
  if (shiftRecord?.hcp_level) {
    const { data: hcpRate } = await dbUntyped.from("hcp_price_guide")
      .select("government_subsidy_rate, client_contribution")
      .eq("hcp_level", shiftRecord.hcp_level)
      .maybeSingle();
    if (hcpRate) {
      effectiveRate = Number(hcpRate.government_subsidy_rate) + Number(hcpRate.client_contribution || 0);
    }
  }

  // Fall back to shift-level unit_price if set
  if (shiftRecord && Number(shiftRecord.unit_price) > 0) {
    effectiveRate = Number(shiftRecord.unit_price);
  }

  const total = shift.workedHours * effectiveRate;
  if (total <= 0) return;

  // Check for existing invoice
  const { data: existing } = await supabase
    .from("invoices")
    .select("id")
    .eq("tenant_id", tenantId)
    .eq("source_type", "client_shift")
    .eq("source_id", shift.id)
    .is("deleted_at", null)
    .maybeSingle();

  if (existing) return;

  const { data: count } = await supabase
    .from("invoices")
    .select("id", { count: "exact", head: true })
    .eq("tenant_id", tenantId);

  const hcpLabel = shiftRecord?.hcp_level ? ` [HCP L${shiftRecord.hcp_level}]` : "";
  const invoiceNumber = `INV-HCP-${String(((count as unknown as number) || 0) + 1).padStart(4, "0")}`;

  // Resolve billing partner (plan manager / support coordinator) from care plan
  const billingPartnerId = await resolveBillingPartner(tenantId, shift.clientId, userId, "aged_care");

  const { data: invoice, error } = await supabase
    .from("invoices")
    .insert({
      tenant_id: tenantId,
      invoice_number: invoiceNumber,
      subtotal: total,
      tax_amount: 0,
      total,
      due_date: new Date(Date.now() + 14 * 86400000).toISOString().split("T")[0],
      created_by: userId,
      source_type: "client_shift",
      source_id: shift.id,
      partner_id: billingPartnerId,
      reference: shift.clientName,
      notes: `Aged Care shift${hcpLabel}: ${shift.clientName} on ${shift.shiftDate}. ${shift.workedHours}h × $${effectiveRate.toFixed(2)}/h = $${total.toFixed(2)}.`,
    })
    .select("id")
    .single();

  if (error || !invoice) {
    console.error("Failed to create HCP shift invoice:", error);
    return;
  }

  // Legacy invoice_items
  await insertMutation("invoice_items", {
    invoice_id: invoice.id,
    description: `HCP Care shift${hcpLabel}: ${shift.clientName} — ${shift.shiftDate} (${shift.workedHours}h)`,
    quantity: shift.workedHours,
    unit_price: effectiveRate,
    total,
  });

  // Structured invoice_line_items with service_date
  await insertMutation("invoice_line_items", {
    tenant_id: tenantId,
    invoice_id: invoice.id,
    description: `HCP Care shift${hcpLabel}: ${shift.clientName} (${shift.workedHours}h)`,
    quantity: shift.workedHours,
    unit_price: effectiveRate,
    tax_rate: 0,
    service_date: shift.shiftDate,
    sort_order: 1,
  });

  logAuditAction(tenantId, userId, "created", "invoice", invoice.id, null, {
    invoice_number: invoiceNumber,
    source: "client_shift_hcp",
    shift_id: shift.id,
    hcp_level: shiftRecord?.hcp_level || null,
    rate_source: "hcp_price_guide",
  });

  triggerWorkflow("invoice_created", tenantId, { id: invoice.id, source: "client_shift_hcp" }, userId);

  toast.success(`Invoice ${invoiceNumber} created for ${shift.clientName} (Aged Care)`, {
    description: `$${total.toFixed(2)} — HCP rate: $${effectiveRate.toFixed(2)}/h`,
    action: { label: "View", onClick: () => window.location.assign("/finance") },
  });
}

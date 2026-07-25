import { supabase } from "@/integrations/supabase/client";
import { logAuditAction } from "@/lib/audit-log";
import { triggerWorkflow } from "@/lib/workflow-trigger";
import { resolveBillingPartner } from "@/lib/automations/billing-partner-lookup";
import { resolveAgedCareRate } from "@/lib/automations/agedcare-rate-resolver";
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
  // Look up the shift to determine segment (client_shifts has segment + notes;
  // it has no unit_price/hcp_level columns — HCP level lives on the care plan).
  const { data: shiftRecord } = await dbUntyped.from("client_shifts")
    .select("segment, notes, service_type")
    .eq("id", shift.id)
    .single();

  // Only process aged care / HCP shifts
  if (shiftRecord?.segment && shiftRecord.segment !== "aged_care") return;

  // HCP level comes from the client's active aged-care care plan.
  const { data: carePlan } = await dbUntyped.from("care_plans")
    .select("hcp_level")
    .eq("tenant_id", tenantId)
    .eq("client_id", shift.clientId)
    .eq("segment", "aged_care")
    .eq("status", "active")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  const hcpLevel = carePlan?.hcp_level ?? null;

  // Aged-care pricing MUST come from the published rate tables, never a fabricated hourly rate.
  // The shared resolver tries Support at Home (current program) first, then legacy HCP, and
  // returns null if neither is loaded — in which case we skip billing loudly.
  const resolved = await resolveAgedCareRate({ tenantId, serviceType: shiftRecord?.service_type ?? null, hcpLevel });
  const effectiveRate = resolved?.ratePerHour ?? 0;

  if (!(effectiveRate > 0)) {
    console.error(`[agedcare-finance] No aged-care rate for shift ${shift.id} (service_type=${shiftRecord?.service_type ?? "—"}, hcp_level=${hcpLevel}); invoice skipped (load Support at Home caps / HCP rates).`);
    toast.error(`Invoice not created for ${shift.clientName}: no aged-care rate configured.`, {
      description: "Load Support at Home price caps (or HCP subsidy rates) for this service.",
    });
    logAuditAction(tenantId, userId, "invoice_skipped_no_rate", "client_shift", shift.id, null, {
      reason: "no_agedcare_rate", hcp_level: hcpLevel, service_type: shiftRecord?.service_type ?? null, client: shift.clientName,
    });
    return;
  }
  const rateLabel = resolved?.label ?? "";
  const rateSource = resolved?.source ?? "hcp_price_guide";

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

  const hcpLabel = rateLabel ? ` [${rateLabel}]` : "";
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
    source: "client_shift_agedcare",
    shift_id: shift.id,
    hcp_level: hcpLevel,
    rate_source: rateSource,
  });

  triggerWorkflow("invoice_created", tenantId, { id: invoice.id, source: "client_shift_hcp" }, userId);

  toast.success(`Invoice ${invoiceNumber} created for ${shift.clientName} (Aged Care)`, {
    description: `$${total.toFixed(2)} — HCP rate: $${effectiveRate.toFixed(2)}/h`,
    action: { label: "View", onClick: () => window.location.assign("/finance") },
  });
}

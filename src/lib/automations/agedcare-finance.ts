import { supabase } from "@/integrations/supabase/client";
import { logAuditAction } from "@/lib/audit-log";
import { triggerWorkflow } from "@/lib/workflow-trigger";
import { resolveBillingPartner } from "@/lib/automations/billing-partner-lookup";
import { resolveAgedCareRate } from "@/lib/automations/agedcare-rate-resolver";
import { resolveUmbrellaFee, buildFeeSchedule } from "@/lib/umbrella-fee";
import { toast } from "sonner";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";
import { dbUntyped } from "@/integrations/supabase/db";
import { nextInvoiceNumber } from "@/lib/invoice-number";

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
    .select("segment, notes, service_type, employee_id, authorization_status")
    .eq("id", shift.id)
    .single();

  // Only process aged care / HCP shifts
  if (shiftRecord?.segment && shiftRecord.segment !== "aged_care") return;

  // Subcontractor authorization gate (same firewall as the NDIS path): a shift delivered by a
  // subcontractor worker (employees.provider_id set) is billable only after PRTCAS authorization.
  // Unauthorized subcontractor delivery = the subcontractor wears the cost — no invoice or remittance.
  let shiftProviderId: string | null = null;
  if (shiftRecord?.employee_id) {
    const { data: emp } = await dbUntyped.from("employees").select("provider_id").eq("id", shiftRecord.employee_id).single();
    shiftProviderId = (emp as { provider_id?: string | null } | null)?.provider_id ?? null;
    if (shiftProviderId && shiftRecord.authorization_status !== "authorized") {
      await dbUntyped.from("client_shifts").update({ subcontractor_liability: true, updated_at: new Date().toISOString() }).eq("id", shift.id);
      try {
        await (supabase.rpc as unknown as (fn: string, a: Record<string, unknown>) => Promise<unknown>)(
          "record_contractor_fault",
          { _tenant: tenantId, _provider: shiftProviderId, _type: "unauthorized_delivery",
            _detail: `Aged-care shift on ${shift.shiftDate} delivered without PRTCAS authorization`,
            _shift: shift.id, _employee: shiftRecord.employee_id });
      } catch { /* non-fatal */ }
      logAuditAction(tenantId, userId, "subcontractor_liability_unauthorized", "client_shift", shift.id, null, {
        client: shift.clientName, authorization_status: shiftRecord.authorization_status, segment: "aged_care",
      });
      toast.warning(`${shift.clientName}: aged-care shift not authorized — not billed to the funder.`, {
        description: "Subcontractor bears the cost until PRTCAS authorizes it.",
      });
      return;
    }
  }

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

  const hcpLabel = rateLabel ? ` [${rateLabel}]` : "";
  const invoiceNumber = await nextInvoiceNumber(tenantId, "SAH");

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
    // Audit H2 (aged-care twin): loud on screen + managers escalated, never a silent return.
    console.error("Failed to create HCP shift invoice:", error);
    toast.error(`Invoice was NOT created for ${shift.clientName}'s shift.`, {
      description: error?.message ?? "Unknown error. Managers have been notified; billing will need to be re-run.",
    });
    const { escalateFailure } = await import("@/lib/escalation-engine");
    await escalateFailure(tenantId, shift.id, "invoice", error);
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

  // Subcontractor remittance + umbrella fee — the SAME umbrella chain as NDIS (subcontractor → PRTCAS)
  // and now the SAME rate: a flat 18%, identical for aged care and NDIS. Aged-care shifts carry no NDIS
  // support item, so the recorded tier falls back to 'direct' unless an explicit service_type is set —
  // that label is descriptive only and does not change the fee.
  if (shiftProviderId) {
    let feeSchedule = buildFeeSchedule(null, null);
    let isComplex = false;
    try {
      const { data: tRow } = await dbUntyped.from("tenants").select("umbrella_fee_percent, umbrella_fee_schedule").eq("id", tenantId).single();
      const t = tRow as { umbrella_fee_percent?: number; umbrella_fee_schedule?: unknown } | null;
      feeSchedule = buildFeeSchedule(t?.umbrella_fee_schedule, t?.umbrella_fee_percent);
    } catch { /* defaults */ }
    try {
      const { data: cRow } = await dbUntyped.from("clients").select("is_complex").eq("id", shift.clientId).single();
      isComplex = (cRow as { is_complex?: boolean } | null)?.is_complex === true;
    } catch { /* default not complex */ }
    const { tier, feeFraction } = resolveUmbrellaFee({
      itemNumber: null,
      description: shiftRecord?.notes ?? null,
      explicitTier: shiftRecord?.service_type ?? null,
      schedule: feeSchedule,
      isComplex,
    });
    const feePct = Math.round(feeFraction * 10000) / 100;
    const feeAmount = Math.round(total * feeFraction * 100) / 100;
    const remitAmount = Math.round((total - feeAmount) * 100) / 100;
    let remitStatus = "pending";
    try {
      const { data: onHold } = await (supabase.rpc as unknown as (fn: string, a: Record<string, unknown>) => Promise<{ data: unknown }>)(
        "contractor_on_hold", { _provider: shiftProviderId });
      if (onHold === true) remitStatus = "held";
    } catch { /* default pending */ }
    try {
      await dbUntyped.from("provider_remittances").insert({
        tenant_id: tenantId, provider_id: shiftProviderId, client_id: shift.clientId, shift_id: shift.id,
        invoice_id: invoice.id, gross_amount: total, platform_fee_pct: feePct, platform_fee_amount: feeAmount,
        remittance_amount: remitAmount, fee_tier: tier, status: remitStatus, created_by: userId,
      });
      logAuditAction(tenantId, userId, "provider_remittance_created", "provider_remittances", invoice.id, null, {
        provider_id: shiftProviderId, gross: total, fee_pct: feePct, fee: feeAmount, remittance: remitAmount, fee_tier: tier, segment: "aged_care",
      });
    } catch (e) {
      // Audit H4 (aged-care twin): a dropped remittance is real money — surface it.
      console.warn("Aged-care provider remittance record failed (non-fatal):", e);
      toast.error("Invoice created, but the subcontractor remittance was NOT recorded.", {
        description: "The provider will not be paid for this shift until this is fixed. Managers have been notified.",
      });
      try {
        const { dbRpc } = await import("@/integrations/supabase/db");
        await dbRpc("notify_tenant_managers", {
          _title: "Subcontractor remittance failed",
          _message: `Aged-care shift ${shift.id.slice(0, 8)} (${shift.clientName}) was invoiced but the provider remittance could not be recorded: ${e instanceof Error ? e.message : String(e)}`,
          _type: "error",
          _link: "/admin/subcontractor-claims",
        });
      } catch { /* notification is best-effort */ }
    }
  }

  toast.success(`Invoice ${invoiceNumber} created for ${shift.clientName} (Aged Care)`, {
    description: `$${total.toFixed(2)} — HCP rate: $${effectiveRate.toFixed(2)}/h`,
    action: { label: "View", onClick: () => window.location.assign("/finance") },
  });
}

import { supabase } from "@/integrations/supabase/client";
import { logAuditAction } from "@/lib/audit-log";
import { triggerWorkflow } from "@/lib/workflow-trigger";
import { resolveBillingPartner } from "@/lib/automations/billing-partner-lookup";
import { toast } from "sonner";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";
import { dbUntyped, dbRpc } from "@/integrations/supabase/db";
import { checkFunding, spendFunding } from "@/lib/funding-engine";
import { normalizeCategory } from "@/lib/budget-consumption";
import { buildFeeSchedule, resolveUmbrellaFee } from "@/lib/umbrella-fee";
import { nextInvoiceNumber } from "@/lib/invoice-number";
import { RATES, type RateWindow } from "@/lib/rates-engine";
import { computeSleepoverActiveBandsByDate, getDayType } from "@/lib/schads-engine";
import { fetchHolidayDates, jurisdictionFromTimezone } from "@/lib/holidays";
import { deriveGstCode } from "@/lib/claim-rejection-map";
import { segmentOf, billingItemSourceFor, shiftBillingCode } from "@/lib/segment-config";

// Helper: lock shift + notify on invoice creation
async function lockShiftAndNotify(tenantId: string, userId: string, shiftId: string, invoiceId: string, clientName: string) {
  try {
    // Lock the shift
    await dbUntyped.from("client_shifts").update({
      is_locked: true,
      locked_at: new Date().toISOString(),
    }).eq("id", shiftId);

    // Lock the invoice
    await supabase.from("invoices").update({
      is_locked: true,
      locked_at: new Date().toISOString(),
    } as any).eq("id", invoiceId);

    // Notify family portal users
    const { data: familyUsers } = await dbUntyped.from("family_portal_users")
      .select("id")
      .eq("client_id", (await supabase.from("client_shifts").select("client_id").eq("id", shiftId).single()).data?.client_id)
      .eq("is_active", true);

    if (familyUsers?.length) {
      await insertMutation("notifications", {
        tenant_id: tenantId,
        user_id: userId,
        title: "Invoice Generated",
        message: `Invoice created for ${clientName}`,
        type: "info",
        link: "/finance",
      });
    }
  } catch (e) {
    console.error("Post-invoice actions failed:", e);
  }
}

/**
 * Client Management → Finance
 * Completed NDIS/care shift → auto-create invoice using NDIS price guide rates.
 */
export async function onClientShiftCompleted(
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
  // Look up the shift to get NDIS support item, unit_price and authorization state
  const { data: shiftRecord } = await dbUntyped.from("client_shifts")
    .select("ndis_support_item_number, unit_price, segment, employee_id, authorization_status, notes, service_type, is_sleepover")
    .eq("id", shift.id)
    .single();

  // F2: a shift delivered by a SUBCONTRACTOR worker (employees.provider_id set) is billable
  // to the participant only after SC + PRTCAS authorization. Unauthorized subcontractor
  // delivery = the subcontractor wears the cost — no invoice, claim, or budget debit.
  let shiftProviderId: string | null = null;
  if (shiftRecord?.employee_id) {
    const { data: emp } = await dbUntyped.from("employees")
      .select("provider_id").eq("id", shiftRecord.employee_id).single();
    shiftProviderId = (emp as { provider_id?: string | null } | null)?.provider_id ?? null;
    if (shiftProviderId && shiftRecord.authorization_status !== "authorized") {
      await dbUntyped.from("client_shifts")
        .update({ subcontractor_liability: true, updated_at: new Date().toISOString() })
        .eq("id", shift.id);
      // Two-strike (#2): unauthorized subcontractor delivery is a compliance fault.
      try {
        await (supabase.rpc as unknown as (fn: string, a: Record<string, unknown>) => Promise<unknown>)(
          "record_contractor_fault",
          { _tenant: tenantId, _provider: shiftProviderId, _type: "unauthorized_delivery",
            _detail: `Shift on ${shift.shiftDate} delivered without SC+PRTCAS authorization`,
            _shift: shift.id, _employee: shiftRecord.employee_id });
      } catch { /* non-fatal */ }
      logAuditAction(tenantId, userId, "subcontractor_liability_unauthorized", "client_shift", shift.id, null, {
        client: shift.clientName, authorization_status: shiftRecord.authorization_status,
      });
      toast.warning(`${shift.clientName}: shift not authorized — not billed to the participant.`, {
        description: "Subcontractor bears the cost until the support coordinator + PRTCAS authorize it.",
      });
      return;
    }
  }

  // NDIS pricing MUST come from the shift's snapshotted unit_price (sourced
  // from the NDIS price guide at shift creation). We do NOT fall back to a
  // fabricated hourly rate: billing/claiming an unpriced shift at a made-up
  // rate is a claim-integrity risk. Fail loudly instead.
  const unitPrice = shiftRecord ? Number(shiftRecord.unit_price) : 0;
  if (!(unitPrice > 0)) {
    console.error(`[clientmgmt-finance] No NDIS unit_price on shift ${shift.id}; invoice skipped (needs pricing).`);
    toast.error(`Invoice not created for ${shift.clientName}: no price set for this shift.`, {
      description: "Load the NDIS price guide / set the support-item price, then re-generate.",
    });
    logAuditAction(tenantId, userId, "invoice_skipped_no_rate", "client_shift", shift.id, null, {
      reason: "no_ndis_unit_price", client: shift.clientName,
    });
    return;
  }
  const effectiveRate = unitPrice;

  // Unit of measure — hours x price is only right for HOURLY items. A
  // per-occurrence item (sleepover $311.79 Each) must bill ONE occurrence per
  // completed shift, never hours x price. ndis_item_unit() is the same seam
  // bill_completed_shift uses (global catalogue), with the tenant price guide
  // as fallback, so the browser and server doors agree about the same shift.
  let itemUnit: string | null = null;
  let gstCode: string | null = null;
  if (shiftRecord?.ndis_support_item_number) {
    try {
      const { data: u } = await dbRpc("ndis_item_unit", {
        _item: shiftRecord.ndis_support_item_number, _on: shift.shiftDate,
      });
      itemUnit = (u as string | null) ?? null;
    } catch { /* fall through to the price guide */ }
    const { data: pgRow } = await dbUntyped.from("ndis_price_guide")
      .select("unit, gst_treatment")
      .eq("tenant_id", tenantId)
      .eq("support_item_number", shiftRecord.ndis_support_item_number)
      .order("effective_from", { ascending: false })
      .limit(1).maybeSingle();
    if (!itemUnit) itemUnit = (pgRow as { unit?: string | null } | null)?.unit ?? null;
    // Phase E: gst_treatment drives the BPR P-code wherever the guide carries
    // one; the shared mapper keeps this door and the Claims Manager agreeing.
    gstCode = deriveGstCode((pgRow as { gst_treatment?: string | null } | null)?.gst_treatment);
  }
  // A sleepover whose unit could not be resolved bills ONE occurrence, never
  // workedHours × price (sleepovers commonly log 0 worked hours — the old
  // hourly default silently billed $0 and dropped the whole shift).
  const isSleepoverShift = Boolean((shiftRecord as { is_sleepover?: boolean } | null)?.is_sleepover);
  const isHourlyItem = isSleepoverShift && !itemUnit
    ? false
    : (!itemUnit || itemUnit === "H" || itemUnit === "Hour");
  const billedQuantity = isHourlyItem ? shift.workedHours : 1;
  const total = billedQuantity * effectiveRate;

  // Phase E7: a completed SLEEPOVER shift bills its per-occurrence item above;
  // its device-logged ACTIVE time bills separately at the hourly item for the
  // band the activity fell in — split at midnight so each piece takes ITS OWN
  // date's rate type, the same treatment the SIL reconciliation applies.
  // Only when the shift's own item is PER-OCCURRENCE: an hourly-itemised
  // sleepover already bills its span hourly, and adding active lines on top
  // would bill the same hours twice.
  type ActiveLine = { item: string; window: RateWindow; hours: number; unitPrice: number; total: number; onDate: string };
  const activeLines: ActiveLine[] = [];
  if (isSleepoverShift && !isHourlyItem) {
    try {
      const { data: periods } = await dbUntyped.from("sleepover_periods")
        .select("start_ts, end_ts").eq("shift_id", shift.id);
      const bandsByDate = computeSleepoverActiveBandsByDate(periods ?? []);
      if (bandsByDate.size > 0) {
        const { data: tRow } = await supabase.from("tenants").select("timezone").eq("id", tenantId).maybeSingle();
        const dates = [...bandsByDate.keys()].sort();
        const holidays = await fetchHolidayDates(
          jurisdictionFromTimezone((tRow as { timezone?: string } | null)?.timezone),
          dates[0], dates[dates.length - 1],
        );
        for (const [bandDate, bands] of bandsByDate) {
          const dayType = getDayType(bandDate, holidays);
          const bandMap: Array<{ window: RateWindow; hours: number }> =
            dayType === "saturday" ? [{ window: "sat", hours: bands.totalHours }]
            : dayType === "sunday" ? [{ window: "sun", hours: bands.totalHours }]
            : dayType === "public_holiday" ? [{ window: "ph", hours: bands.totalHours }]
            : [
                { window: "night" as RateWindow, hours: bands.nightHours },
                { window: "eve" as RateWindow, hours: bands.eveningHours },
                { window: "wd" as RateWindow, hours: bands.normalHours },
              ].filter((b) => b.hours > 0);
          for (const b of bandMap) {
            const item = RATES.ndis.items[b.window];
            let bandPrice = RATES.ndis.hourly[b.window];
            const { data: pg } = await dbUntyped.from("ndis_price_guide")
              .select("price_national").eq("tenant_id", tenantId)
              .eq("support_item_number", item)
              .lte("effective_from", bandDate)
              .order("effective_from", { ascending: false }).limit(1).maybeSingle();
            const pgPrice = Number((pg as { price_national?: number } | null)?.price_national);
            if (pgPrice > 0) bandPrice = pgPrice;
            const hours = Math.round(b.hours * 100) / 100;
            if (hours <= 0) continue;
            activeLines.push({
              item, window: b.window, hours, unitPrice: bandPrice,
              total: Math.round(hours * bandPrice * 100) / 100, onDate: bandDate,
            });
          }
        }
      }
    } catch (e) {
      console.warn("[clientmgmt-finance] sleepover active-hours lookup failed — billing the occurrence only:", e);
    }
  }
  const activeTotal = Math.round(activeLines.reduce((a, l) => a + l.total, 0) * 100) / 100;
  const grandTotal = Math.round((total + activeTotal) * 100) / 100;

  // Gate on the GRAND total: a shift whose occurrence priced at zero but whose
  // active time is billable must not silently drop everything.
  if (grandTotal <= 0) return;

  // Check for existing invoice from this shift
  const { data: existing } = await supabase
    .from("invoices")
    .select("id")
    .eq("tenant_id", tenantId)
    .eq("source_type", "client_shift")
    .eq("source_id", shift.id)
    .is("deleted_at", null)
    .maybeSingle();

  if (existing) return;

  const supportItemLabel = shiftRecord?.ndis_support_item_number
    ? ` [${shiftRecord.ndis_support_item_number}]`
    : "";

  const invoiceNumber = await nextInvoiceNumber(tenantId, "NDIS");

  // Resolve billing partner (plan manager / support coordinator) from care plan
  const billingPartnerId = await resolveBillingPartner(tenantId, shift.clientId, userId, shiftRecord?.segment || "ndis");

  const { data: invoice, error } = await supabase
    .from("invoices")
    .insert({
      tenant_id: tenantId,
      invoice_number: invoiceNumber,
      subtotal: grandTotal,
      tax_amount: 0, // NDIS is GST-free
      total: grandTotal,
      due_date: new Date(Date.now() + 14 * 86400000).toISOString().split("T")[0],
      created_by: userId,
      source_type: "client_shift",
      source_id: shift.id,
      partner_id: billingPartnerId,
      reference: shift.clientName,
      notes: `NDIS Care shift${supportItemLabel}: ${shift.clientName} on ${shift.shiftDate}. ${shift.workedHours}h × $${effectiveRate.toFixed(2)}/h = $${total.toFixed(2)}.`
        + (activeLines.length > 0 ? ` Sleepover active time: ${activeLines.map((l) => `${l.hours}h @ $${l.unitPrice.toFixed(2)} [${l.item}]`).join(", ")} = $${activeTotal.toFixed(2)}.` : ""),
    })
    .select("id")
    .single();

  if (error || !invoice) {
    // Audit H2: this used to be console.error + return — the worker saw "Shift completed with
    // full compliance" while the service was never billed and nobody was told. Now it's loud on
    // screen AND escalates to managers (escalateFailure notifies them via notify_tenant_managers).
    console.error("Failed to create client shift invoice:", error);
    toast.error(`Invoice was NOT created for ${shift.clientName}'s shift.`, {
      description: error?.message ?? "Unknown error. Managers have been notified; billing will need to be re-run.",
    });
    const { escalateFailure } = await import("@/lib/escalation-engine");
    await escalateFailure(tenantId, shift.id, "invoice", error);
    return;
  }

  // Fairness: if this participant has an engaged plan manager, queue the invoice for PM review
  // (resolves participant/PM entity/provider/affiliation server-side). Best-effort — a participant
  // who self-manages or agency-manages simply has no PM engaged, and this is a no-op.
  // request_pm_invoice_review checks the caller is staff of the invoice's tenant. A failure does not
  // undo the invoice, but it must be visible: the plan manager would otherwise never see it.
  {
    const { error: pmErr } = await dbRpc("request_pm_invoice_review", { _invoice_id: invoice.id });
    if (pmErr) {
      console.error("[clientmgmt-finance] PM review queue failed", pmErr);
      toast.warning(`Invoice created, but it couldn't be queued for plan-manager review: ${pmErr.message}`);
    }
  }

  // Create invoice line items for the shift's own charge (skipped entirely
  // when the occurrence priced to zero — the active lines then carry the bill).
  if (total > 0) {
    await insertMutation("invoice_items", {
      invoice_id: invoice.id,
      description: shiftRecord?.ndis_support_item_number
        ? `NDIS ${shiftRecord.ndis_support_item_number}: ${shift.clientName} — ${shift.shiftDate} (${shift.workedHours}h)`
        : `Care shift: ${shift.clientName} — ${shift.shiftDate} (${shift.workedHours}h)`,
      quantity: billedQuantity,
      unit_price: effectiveRate,
      total: total,
    });

    await insertMutation("invoice_line_items", {
      tenant_id: tenantId,
      invoice_id: invoice.id,
      description: shiftRecord?.ndis_support_item_number
        ? `NDIS ${shiftRecord.ndis_support_item_number}: ${shift.clientName} (${shift.workedHours}h)`
        : `Care shift: ${shift.clientName} (${shift.workedHours}h)`,
      quantity: billedQuantity,
      unit_price: effectiveRate,
      tax_rate: 0,
      service_date: shift.shiftDate,
      sort_order: 1,
    });
  }

  // Sleepover active time: one line per band, on the band's own hourly item,
  // dated to the day the activity ACTUALLY fell on.
  for (const [i, line] of activeLines.entries()) {
    await insertMutation("invoice_line_items", {
      tenant_id: tenantId,
      invoice_id: invoice.id,
      description: `NDIS ${line.item}: sleepover active time (${line.hours}h, ${line.window})`,
      quantity: line.hours,
      unit_price: line.unitPrice,
      tax_rate: 0,
      service_date: line.onDate,
      sort_order: 2 + i,
    });
    await insertMutation("invoice_items", {
      invoice_id: invoice.id,
      description: `NDIS ${line.item}: sleepover active time — ${line.hours}h`,
      quantity: line.hours,
      unit_price: line.unitPrice,
      total: line.total,
    });
  }

  // Auto-create NDIS claim for completed shift if it has a support item.
  // Tracked so the audit log records what ACTUALLY happened, not what was attempted.
  let ndisClaimCreated = false;
  if (shiftRecord?.ndis_support_item_number && shiftRecord?.segment === "ndis") {
    const { data: existingClaim } = await dbUntyped.from("ndis_claims")
      .select("id")
      .eq("tenant_id", tenantId)
      .eq("shift_id", shift.id)
      .limit(1)              // a shift can now carry several claims (active lines)
      .maybeSingle();

    if (!existingClaim) {
      // Complete claim rows at INSERT: without supports_delivered_from the
      // claim-window gate never fired on this path, and without hours the BPR
      // Hours column exported blank on every hourly line. A zero-total main
      // charge (occurrence priced to zero, active time carrying the bill)
      // skips the main claim without blocking the active-time claims.
      let claimErr: { message?: string } | null = null;
      if (total > 0) {
        ({ error: claimErr } = await dbUntyped.from("ndis_claims").insert({
          tenant_id: tenantId,
          client_id: shift.clientId,
          support_item_number: shiftRecord.ndis_support_item_number,
          quantity: billedQuantity,
          unit_price: effectiveRate,
          total: total,
          claim_date: shift.shiftDate,
          supports_delivered_from: shift.shiftDate,
          supports_delivered_to: shift.shiftDate,
          hours: isHourlyItem ? shift.workedHours : null,
          gst_code: gstCode ?? "P2",
          status: "draft",
          invoice_id: invoice.id,
          shift_id: shift.id,
          notes: `Auto-generated from completed shift on ${shift.shiftDate}`,
        }));
      }
      // This insert was previously unchecked, which hid a real refusal. A BEFORE INSERT trigger
      // (enforce_claim_registration) rejects the claim unless the tenant is a VERIFIED registered
      // provider for NDIS — so an unregistered tenant got an invoice and silently no claim, with
      // nothing on screen. The service is delivered and billed but never claimable, and nobody
      // finds out until someone reconciles. Surface it; the invoice itself still stands.
      if (claimErr) {
        const registrationRefused = /not a verified|insufficient_privilege|registration/i.test(
          claimErr.message ?? "",
        );
        toast.error(
          registrationRefused
            ? "Invoice created, but no NDIS claim: this business isn't a verified registered provider yet, so claims must go through your umbrella provider."
            : `Invoice created, but the NDIS claim couldn't be drafted: ${claimErr.message}`,
        );
        console.error("[clientmgmt-finance] ndis_claims insert failed", claimErr);
      } else {
        if (total > 0) ndisClaimCreated = true;
        // Sleepover active time claims on the band's hourly items (E7), each
        // dated to the day the activity actually fell on — same gates apply.
        for (const line of activeLines) {
          const { error: alErr } = await dbUntyped.from("ndis_claims").insert({
            tenant_id: tenantId,
            client_id: shift.clientId,
            support_item_number: line.item,
            quantity: line.hours,
            unit_price: line.unitPrice,
            total: line.total,
            claim_date: line.onDate,
            supports_delivered_from: line.onDate,
            supports_delivered_to: line.onDate,
            hours: line.hours,
            gst_code: "P2",
            status: "draft",
            invoice_id: invoice.id,
            shift_id: shift.id,
            notes: `Sleepover active time (${line.window}) on ${line.onDate}`,
          });
          if (alErr) {
            toast.error(`Sleepover active-time claim (${line.hours}h) couldn't be drafted: ${alErr.message}`);
            console.error("[clientmgmt-finance] active-time claim insert failed", alErr);
          }
        }
      }
    } else {
      ndisClaimCreated = true; // already drafted by an earlier run
    }
  }

  // The audit trail must name the price table the rate ACTUALLY came from. An
  // aged-care shift is priced from sah_price_guide, so stamping "ndis_price_guide"
  // on every priced shift made the audit log lie about the source of the money.
  const auditSegment = segmentOf(shiftRecord as { segment?: string | null } | null);
  logAuditAction(tenantId, userId, "created", "invoice", invoice.id, null, {
    invoice_number: invoiceNumber,
    source: "client_shift",
    shift_id: shift.id,
    segment: auditSegment,
    billing_item: shiftRecord ? shiftBillingCode(shiftRecord) : null,
    ndis_support_item: shiftRecord?.ndis_support_item_number || null,
    rate_source: Number(shiftRecord?.unit_price) > 0 ? billingItemSourceFor(auditSegment).table : "manual",
    ndis_claim_created: ndisClaimCreated,
  });

  // Stage E: debit the client's funding bucket (converts the roster-time commit → spent).
  // Best-effort — a debit failure must not block the invoice/claim that already succeeded.
  try {
    const code = normalizeCategory(null, shiftRecord?.ndis_support_item_number);
    const fc = await checkFunding(shift.clientId, shiftRecord?.segment || "ndis", code, 0);
    // Idempotency-keyed on the INVOICE: whatever path bills this shift (completion here, or later via
    // the Claims Manager), the same invoice debits the budget exactly once — no double-debit.
    // grandTotal so sleepover active-time revenue debits the plan too.
    if (fc.bucketId) await spendFunding(fc.bucketId, grandTotal, tenantId, userId, { type: "invoice", id: invoice.id });
  } catch (e) {
    // Audit M9: a silent debit failure means the participant's budget quietly over-runs.
    console.warn("Budget debit failed (non-fatal):", e);
    toast.warning(`Invoice created, but ${shift.clientName}'s budget was not debited.`, {
      description: "The plan balance will overstate what's left until this is reconciled.",
    });
    logAuditAction(tenantId, userId, "budget_debit_failed", "client_shift", shift.id, null, {
      error: e instanceof Error ? e.message : String(e),
    });
  }

  // F7: subcontractor remittance. For an authorized subcontractor shift, PRTCAS retains the
  // umbrella platform fee and remits the balance to the delivering subcontractor. The fee is a
  // FLAT 18% (see src/lib/umbrella-fee.ts) — no service-type tiering and no complexity uplift.
  // The tier is still derived and recorded on the remittance for reporting/dispute history only.
  // NOTE: the tenant fee columns and clients.is_complex are still read below but no longer affect
  // the rate; resolveUmbrellaFee ignores them. Retained so historical rows stay interpretable.
  if (shiftProviderId) {
    let feeSchedule = buildFeeSchedule(null, null);
    let isComplex = false;
    try {
      const { data: tRow } = await dbUntyped.from("tenants")
        .select("umbrella_fee_percent, umbrella_fee_schedule").eq("id", tenantId).single();
      const t = tRow as { umbrella_fee_percent?: number; umbrella_fee_schedule?: unknown } | null;
      feeSchedule = buildFeeSchedule(t?.umbrella_fee_schedule, t?.umbrella_fee_percent);
    } catch { /* defaults */ }
    try {
      const { data: cRow } = await dbUntyped.from("clients").select("is_complex").eq("id", shift.clientId).single();
      isComplex = (cRow as { is_complex?: boolean } | null)?.is_complex === true;
    } catch { /* default not complex */ }
    const { tier, feeFraction } = resolveUmbrellaFee({
      itemNumber: shiftRecord?.ndis_support_item_number,
      description: (shiftRecord as { notes?: string | null } | null)?.notes ?? null,
      explicitTier: (shiftRecord as { service_type?: string | null } | null)?.service_type ?? null,
      schedule: feeSchedule,
      isComplex,
    });
    const feePct = Math.round(feeFraction * 10000) / 100; // e.g. 17 or 22
    // The umbrella fee applies to everything billed for the shift, active time included.
    const feeAmount = Math.round(grandTotal * feeFraction * 100) / 100;
    const remitAmount = Math.round((grandTotal - feeAmount) * 100) / 100;
    // Two-strike (#2): if the contractor is on hold (>=2 unresolved faults in 90d), the
    // remittance is created 'held' — released on remediation, never forfeited.
    let remitStatus = "pending";
    try {
      const { data: onHold } = await (supabase.rpc as unknown as (fn: string, a: Record<string, unknown>) => Promise<{ data: unknown }>)(
        "contractor_on_hold", { _provider: shiftProviderId });
      if (onHold === true) remitStatus = "held";
    } catch { /* default pending */ }
    try {
      await dbUntyped.from("provider_remittances").insert({
        tenant_id: tenantId,
        provider_id: shiftProviderId,
        client_id: shift.clientId,
        shift_id: shift.id,
        invoice_id: invoice.id,
        gross_amount: grandTotal,
        platform_fee_pct: feePct,
        platform_fee_amount: feeAmount,
        remittance_amount: remitAmount,
        fee_tier: tier,
        status: remitStatus,
        created_by: userId,
      });
      logAuditAction(tenantId, userId, "provider_remittance_created", "provider_remittances", invoice.id, null, {
        provider_id: shiftProviderId, gross: grandTotal, fee_pct: feePct, fee: feeAmount, remittance: remitAmount, fee_tier: tier,
      });
    } catch (e) {
      // Audit H4: the invoice/claim/debit stand but the subcontractor was never queued for
      // payment — real money silently dropped. Loud on screen + managers notified.
      console.warn("Provider remittance record failed (non-fatal):", e);
      toast.error("Invoice created, but the subcontractor remittance was NOT recorded.", {
        description: "The provider will not be paid for this shift until this is fixed. Managers have been notified.",
      });
      try {
        await dbRpc("notify_tenant_managers", {
          _title: "Subcontractor remittance failed",
          _message: `Shift ${shift.id.slice(0, 8)} (${shift.clientName}, ${shift.shiftDate}) was invoiced but the provider remittance could not be recorded: ${e instanceof Error ? e.message : String(e)}`,
          _type: "error",
          _link: "/admin/subcontractor-claims",
        });
      } catch { /* notification is best-effort */ }
      logAuditAction(tenantId, userId, "provider_remittance_failed", "client_shift", shift.id, null, {
        error: e instanceof Error ? e.message : String(e),
      });
    }
  }

  // Post-invoice: lock shift, notify family
  lockShiftAndNotify(tenantId, userId, shift.id, invoice.id, shift.clientName);

  triggerWorkflow("invoice_created", tenantId, { id: invoice.id, source: "client_shift" }, userId);

  toast.success(`Invoice ${invoiceNumber} created for ${shift.clientName} shift`, {
    // Audit M8: gate the "Claim created" claim on what ACTUALLY happened, not on whether a
    // support item was present — a refused claim used to show an error toast AND this success.
    description: `$${total.toFixed(2)} — NDIS rate: $${effectiveRate.toFixed(2)}/h${ndisClaimCreated ? " · Claim created" : ""}`,
    action: { label: "View", onClick: () => window.location.assign("/finance") },
  });
}

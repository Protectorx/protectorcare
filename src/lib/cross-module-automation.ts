import { supabase } from "@/integrations/supabase/client";
import { logAuditAction } from "@/lib/audit-log";
import { triggerWorkflow } from "@/lib/workflow-trigger";
import { toast } from "sonner";
import { dbUntyped } from "@/integrations/supabase/db";

/**
 * CRM → Sales: Auto-create a sales order when a deal is won.
 */
export async function onDealWon(
  tenantId: string,
  userId: string,
  deal: { id: string; title: string; value: number; partner_id: string | null }
) {
  try {
    // Check if a sales order already exists for this deal
    const { data: existing } = await (dbUntyped
      .from("sales_orders"))
      .select("id")
      .eq("tenant_id", tenantId)
      .eq("deal_id", deal.id)
      .is("deleted_at", null)
      .limit(1);

    if (existing && existing.length > 0) return; // Already created

    // Generate order number
    const { count } = await supabase
      .from("sales_orders")
      .select("id", { count: "exact", head: true })
      .eq("tenant_id", tenantId)
      .is("deleted_at", null);

    const orderNumber = `SO-${String((count || 0) + 1).padStart(4, "0")}`;

    const { data: order, error } = await supabase
      .from("sales_orders")
      .insert({
        tenant_id: tenantId,
        partner_id: deal.partner_id,
        order_number: orderNumber,
        status: "draft",
        total: deal.value,
        created_by: userId,
        deal_id: deal.id,
        notes: `Auto-generated from won deal: ${deal.title}`,
      } as any)
      .select("id, order_number")
      .single();

    if (error) {
      console.error("Failed to auto-create sales order:", error);
      return;
    }

    logAuditAction(tenantId, userId, "created", "sales_order", order.id, null, {
      order_number: order.order_number,
      source: "deal_won_automation",
      deal_id: deal.id,
    });

    triggerWorkflow("order_created", tenantId, {
      id: order.id,
      order_number: order.order_number,
      deal_id: deal.id,
      total: deal.value,
    }, userId);

    toast.success(`Sales Order ${order.order_number} auto-created from won deal`, {
      action: {
        label: "View",
        onClick: () => window.location.href = "/sales",
      },
    });
  } catch (err) {
    console.error("Deal-won automation failed:", err);
  }
}

/**
 * HR → Payroll: Generate payroll summary from attendance records for a period.
 */
export async function generatePayrollFromAttendance(
  tenantId: string,
  userId: string,
  periodStart: string,
  periodEnd: string,
  hourlyRate: number = 30
) {
  try {
    // Fetch attendance records for the period
    const { data: records, error } = await supabase
      .from("attendances")
      .select("*, employees(full_name, department)")
      .eq("tenant_id", tenantId)
      .gte("check_in", periodStart)
      .lte("check_in", periodEnd)
      .not("check_out", "is", null);
    if (!records || records.length === 0) return { entries: [], total: 0 };

    // Group by employee
    const byEmployee: Record<string, {
      employeeId: string;
      name: string;
      department: string;
      totalHours: number;
      shifts: number;
    }> = {};

    for (const r of records) {
      const key = r.employee_id;
      if (!byEmployee[key]) {
        byEmployee[key] = {
          employeeId: key,
          name: (r as any).employees?.full_name || "Unknown",
          department: (r as any).employees?.department || "—",
          totalHours: 0,
          shifts: 0,
        };
      }
      byEmployee[key].totalHours += Number(r.worked_hours || 0);
      byEmployee[key].shifts += 1;
    }

    const entries = Object.values(byEmployee).map(e => ({
      ...e,
      grossPay: Math.round(e.totalHours * hourlyRate * 100) / 100,
    }));

    const total = entries.reduce((s, e) => s + e.grossPay, 0);

    return { entries, total, periodStart, periodEnd };
  } catch (err) {
    console.error("Payroll generation failed:", err);
    throw err;
  }
}

/**
 * Invoice → Delivery: Send invoice to client via email and/or WhatsApp
 */
export async function sendInvoiceToClient(
  tenantId: string,
  userId: string,
  invoiceId: string
) {
  try {
    // Fetch invoice with partner details
    const { data: invoice, error } = await supabase
      .from("invoices")
      .select("*, partners(name, email, phone)")
      .eq("id", invoiceId)
      .single();
    if (error || !invoice) throw new Error(error?.message || "Invoice not found");
    // An open weekly participant invoice is still collecting the week's shifts and has no real number
    // yet: never send it (it is numbered and issued after the week closes).
    if ((invoice as any).source_type === "participant_week" && invoice.status === "draft" && (invoice as any).reopened_at) {
      throw new Error("This weekly invoice is back in draft after a dispute. Re-issue it first, then send the re-issued invoice.");
    }
    if ((invoice as any).source_type === "participant_week" && invoice.status === "draft") {
      throw new Error("This weekly invoice is still collecting shifts for its week. Issue it first (after the week closes), then send it.");
    }
    // Fetch tenant-specific invoice settings for branding
    const { data: invoiceSettings } = await supabase
      .from("invoice_settings")
      .select("company_name, company_phone, company_email")
      .eq("tenant_id", tenantId)
      .maybeSingle();

    // Fetch tenant settings for currency
    const { data: tenantSettings } = await supabase
      .from("tenant_settings")
      .select("settings")
      .eq("tenant_id", tenantId)
      .maybeSingle();

    const companyName = (invoiceSettings as any)?.company_name || "";
    const companyPhone = (invoiceSettings as any)?.company_phone || "";
    const companyEmail = (invoiceSettings as any)?.company_email || "";
    const currencySymbol = (tenantSettings as any)?.settings?.currency_symbol || "$";

    const partnerEmail = (invoice as any).partners?.email;
    const partnerPhone = (invoice as any).partners?.phone;
    const partnerName = (invoice as any).partners?.name || "Client";

    const results: string[] = [];

    // Send email if email available
    if (partnerEmail) {
      try {
        await supabase.functions.invoke("send-transactional-email", {
          body: {
            templateName: "invoice-notification",
            recipientEmail: partnerEmail,
            idempotencyKey: `invoice-${invoiceId}`,
            templateData: {
              clientName: partnerName,
              invoiceNumber: invoice.invoice_number,
              total: invoice.total,
              dueDate: invoice.due_date,
              companyName,
              companyPhone,
              companyEmail,
              currencySymbol,
            },
          },
        });
        results.push("email");
      } catch (emailErr) {
        console.error("Invoice email failed:", emailErr);
      }
    }

    // Send WhatsApp/SMS if phone available
    if (partnerPhone) {
      try {
        await supabase.functions.invoke("send-sms", {
          body: {
            to: partnerPhone,
            message: `Hi ${partnerName}, invoice ${invoice.invoice_number} for $${invoice.total} is ready. Due: ${invoice.due_date || "on receipt"}. Thank you!`,
            tenant_id: tenantId,
            triggered_by: "invoice_delivery",
          },
        });
        results.push("sms");
      } catch (smsErr) {
        console.error("Invoice SMS failed:", smsErr);
      }
    }

    // Update invoice status to 'sent'
    if (results.length > 0) {
      await supabase.from("invoices").update({
        status: "sent" as any,
        updated_at: new Date().toISOString(),
      }).eq("id", invoiceId);

      logAuditAction(tenantId, userId, "sent", "invoice", invoiceId, null, {
        channels: results,
        recipient_email: partnerEmail,
        recipient_phone: partnerPhone,
      });
    }

    return results;
  } catch (err) {
    console.error("Invoice delivery failed:", err);
    throw err;
  }
}

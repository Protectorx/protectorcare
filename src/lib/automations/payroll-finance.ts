import { supabase } from "@/integrations/supabase/client";
import { logAuditAction } from "@/lib/audit-log";
import { triggerWorkflow } from "@/lib/workflow-trigger";
import { toast } from "sonner";
import { dbUntyped } from "@/integrations/supabase/db";

/**
 * Payroll → Finance: When a payroll run is approved,
 * auto-create wage expense bills in Finance for accounting.
 * Creates one consolidated vendor bill for the payroll run.
 */
export async function onPayrollApproved(
  tenantId: string,
  userId: string,
  payrollRun: { id: string; run_number: string; total_gross: number; total_tax: number; total_super: number; total_net: number; period_start: string; period_end: string }
) {
  try {
    // Check if bills already exist for this payroll run
    const { data: existing } = await (dbUntyped
      .from("invoices"))
      .select("id")
      .eq("tenant_id", tenantId)
      .eq("source_type", "payroll")
      .eq("source_id", payrollRun.id)
      .is("deleted_at", null)
      .limit(1);

    if (existing && existing.length > 0) {
      toast.info("Finance entries already exist for this payroll run");
      return;
    }

    const bills: any[] = [];

    // 1. Wage expense bill (gross pay)
    const { count: c1 } = await supabase
      .from("invoices")
      .select("id", { count: "exact", head: true })
      .eq("tenant_id", tenantId)
      .is("deleted_at", null);

    const wageNumber = `WAGE-${String((c1 || 0) + 1).padStart(4, "0")}`;

    const { data: wageBill, error: wageErr } = await supabase
      .from("invoices")
      .insert({
        tenant_id: tenantId,
        invoice_number: wageNumber,
        subtotal: payrollRun.total_gross,
        tax_amount: 0,
        total: payrollRun.total_gross,
        status: "draft",
        invoice_type: "vendor_bill",
        due_date: payrollRun.period_end,
        created_by: userId,
        source_type: "payroll",
        source_id: payrollRun.id,
        notes: `Wages: ${payrollRun.run_number} (${payrollRun.period_start} – ${payrollRun.period_end})`,
      } as any)
      .select("id, invoice_number")
      .single();

    if (wageErr) {
      console.error("Failed to create wage bill:", wageErr);
      return;
    }
    bills.push(wageBill);

    // 2. Tax liability bill (PAYG / income tax withheld)
    if (payrollRun.total_tax > 0) {
      const { count: c2 } = await supabase
        .from("invoices")
        .select("id", { count: "exact", head: true })
        .eq("tenant_id", tenantId)
        .is("deleted_at", null);

      const taxNumber = `TAX-${String((c2 || 0) + 1).padStart(4, "0")}`;

      const { data: taxBill } = await supabase
        .from("invoices")
        .insert({
          tenant_id: tenantId,
          invoice_number: taxNumber,
          subtotal: payrollRun.total_tax,
          tax_amount: 0,
          total: payrollRun.total_tax,
          status: "draft",
          invoice_type: "vendor_bill",
          due_date: new Date(new Date(payrollRun.period_end).getTime() + 28 * 86400000).toISOString().split("T")[0],
          created_by: userId,
          source_type: "payroll_tax",
          source_id: payrollRun.id,
          notes: `PAYG Tax: ${payrollRun.run_number}`,
        } as any)
        .select("id, invoice_number")
        .single();

      if (taxBill) bills.push(taxBill);
    }

    // 3. Superannuation liability bill
    if (payrollRun.total_super > 0) {
      const { count: c3 } = await supabase
        .from("invoices")
        .select("id", { count: "exact", head: true })
        .eq("tenant_id", tenantId)
        .is("deleted_at", null);

      const superNumber = `SUPER-${String((c3 || 0) + 1).padStart(4, "0")}`;

      const { data: superBill } = await supabase
        .from("invoices")
        .insert({
          tenant_id: tenantId,
          invoice_number: superNumber,
          subtotal: payrollRun.total_super,
          tax_amount: 0,
          total: payrollRun.total_super,
          status: "draft",
          invoice_type: "vendor_bill",
          due_date: new Date(new Date(payrollRun.period_end).getTime() + 28 * 86400000).toISOString().split("T")[0],
          created_by: userId,
          source_type: "payroll_super",
          source_id: payrollRun.id,
          notes: `Superannuation: ${payrollRun.run_number}`,
        } as any)
        .select("id, invoice_number")
        .single();

      if (superBill) bills.push(superBill);
    }

    // Update payroll run status
    await supabase
      .from("payroll_runs")
      .update({ status: "approved", updated_at: new Date().toISOString() } as any)
      .eq("id", payrollRun.id);

    // Audit & workflow for each bill
    for (const bill of bills) {
      logAuditAction(tenantId, userId, "created", "invoice", bill.id, null, {
        source: "payroll_finance_automation",
        payroll_run: payrollRun.run_number,
      });

      triggerWorkflow("invoice_created", tenantId, {
        id: bill.id,
        invoice_number: bill.invoice_number,
        source: "payroll",
      }, userId);
    }

    toast.success(`${bills.length} finance entries created from ${payrollRun.run_number}`, {
      action: { label: "View", onClick: () => (window.location.href = "/finance") },
    });

    return bills;
  } catch (err) {
    console.error("Payroll→Finance automation failed:", err);
  }
}

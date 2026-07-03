import { createClient } from "https://esm.sh/@supabase/supabase-js@2.98.0";
import { serveWithSentry } from "../_shared/sentry-edge.ts";
import { logger, getOrCreateRequestId } from "../_shared/log.ts";

// CORS — inlined; the previous `@supabase/supabase-js@2.98.0/cors`
// subpath does not exist as a real export and was a latent
// cold-start failure waiting for esm.sh to stop being lenient.
const corsHeaders = {
  "Access-Control-Allow-Origin": Deno.env.get("PUBLIC_SITE_ORIGIN") ?? "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  Vary: "Origin",
};

// HTML escape for everything that flows from a DB column into the
// payslip HTML/PDF/email pipeline. Without this, a worker named
// `<script>fetch('//evil')</script>` ships an XSS payload into the
// inbox of every payroll admin and finance partner that ever opens
// this payslip.
function escapeHtml(s: unknown): string {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

serveWithSentry("generate-payslip", async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const supabaseKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const supabase = createClient(supabaseUrl, supabaseKey);

    const token = authHeader.replace("Bearer ", "");
    const { data: { user }, error: authError } = await supabase.auth.getUser(token);
    if (authError || !user) {
      return new Response(JSON.stringify({ error: "Invalid token" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const { payroll_entry_id } = await req.json();
    if (!payroll_entry_id) {
      return new Response(JSON.stringify({ error: "payroll_entry_id required" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const { data: entry, error: entryErr } = await supabase
      .from("payroll_entries")
      .select("*, employees(full_name, department, schads_level), payroll_runs(run_number, period_start, period_end, status)")
      .eq("id", payroll_entry_id)
      .single();

    if (entryErr || !entry) {
      return new Response(JSON.stringify({ error: "Payroll entry not found" }), {
        status: 404,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Refuse to generate payslips for runs that haven't been
    // approved/finalised yet. A draft payslip is just a preview, and
    // accidentally distributing one creates a paper trail for figures
    // that may still change.
    const runStatus = (entry.payroll_runs as { status?: string } | null)?.status;
    if (!runStatus || !["approved", "paid", "finalised"].includes(runStatus)) {
      return new Response(JSON.stringify({ error: "payroll_run_not_finalised" }), {
        status: 409,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const { data: profile } = await supabase
      .from("profiles")
      .select("tenant_id")
      .eq("id", user.id)
      .single();

    if (!profile || profile.tenant_id !== entry.tenant_id) {
      return new Response(JSON.stringify({ error: "Access denied" }), {
        status: 403,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Payroll data is sensitive. Same-tenant membership is NOT enough — without
    // this gate any authenticated tenant member (e.g. a support worker) could
    // enumerate payroll_entry_id and read colleagues' gross/net pay, tax, super
    // and SCHADS level (BOLA/IDOR). Allow only an admin/manager role in the
    // entry's tenant, or the employee whose own payslip this is.
    const [{ data: roles }, { data: selfEmp }] = await Promise.all([
      supabase.from("user_roles").select("role, tenant_id").eq("user_id", user.id),
      supabase
        .from("employees")
        .select("id")
        .eq("user_id", user.id)
        .eq("tenant_id", entry.tenant_id)
        .maybeSingle(),
    ]);
    const isPayrollAdmin = (roles ?? []).some(
      (r: { role: string; tenant_id: string | null }) =>
        (r.tenant_id === entry.tenant_id || r.tenant_id == null) &&
        ["platform_admin", "company_admin", "manager"].includes(r.role),
    );
    const isOwnPayslip = !!selfEmp && selfEmp.id === entry.employee_id;
    if (!isPayrollAdmin && !isOwnPayslip) {
      return new Response(JSON.stringify({ error: "Access denied" }), {
        status: 403,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const { data: tenantData } = await supabase
      .from("tenants")
      .select("name")
      .eq("id", entry.tenant_id)
      .single();

    const tenantName = tenantData?.name || "ProtectorCare";
    const empName = entry.employees?.full_name || "Employee";
    const empDept = entry.employees?.department || "";
    const schadsLevel = entry.employees?.schads_level || (entry.breakdown_json as any)?.schadsLevel || "-";
    const run = entry.payroll_runs || {};
    const breakdown = (entry.breakdown_json as any) || {};

    const html = buildPayslipHtml({
      tenantName,
      empName,
      empDept,
      schadsLevel,
      runNumber: run.run_number || "-",
      periodStart: run.period_start || "",
      periodEnd: run.period_end || "",
      totalHours: Number(entry.total_hours),
      overtimeHours: Number(entry.overtime_hours),
      grossPay: Number(entry.gross_pay),
      taxAmount: Number(entry.tax_amount),
      superAmount: Number(entry.super_amount),
      netPay: Number(entry.net_pay),
      taxRate: breakdown.taxRate || 0.20,
      superRate: breakdown.superRate || 0.12,
      shifts: breakdown.shifts || [],
    });

    await supabase.from("audit_logs").insert({
      tenant_id: entry.tenant_id,
      user_id: user.id,
      action: "payslip_generated",
      entity_type: "payroll_entry",
      entity_id: payroll_entry_id,
    });

    return new Response(JSON.stringify({ html, employee_name: empName, run_number: run.run_number }), {
      status: 200,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (err) {
    console.error("Payslip generation error:", err);
    return new Response(JSON.stringify({ error: "Internal server error" }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});

interface PayslipData {
  tenantName: string;
  empName: string;
  empDept: string;
  schadsLevel: number | string;
  runNumber: string;
  periodStart: string;
  periodEnd: string;
  totalHours: number;
  overtimeHours: number;
  grossPay: number;
  taxAmount: number;
  superAmount: number;
  netPay: number;
  taxRate: number;
  superRate: number;
  shifts: any[];
}

function buildPayslipHtml(d: PayslipData): string {
  const fmt = (n: number) => "$" + n.toFixed(2);
  const e = escapeHtml;
  const shiftRows = d.shifts.slice(0, 20).map((s: any) =>
    "<tr>" +
      "<td style=\"padding:4px 8px;border-bottom:1px solid #eee\">" + e(s.date || "-") + "</td>" +
      "<td style=\"padding:4px 8px;border-bottom:1px solid #eee\">" + Number(s.hours).toFixed(1) + "h</td>" +
      "<td style=\"padding:4px 8px;border-bottom:1px solid #eee\">" + e(s.dayType || "weekday") + "</td>" +
      "<td style=\"padding:4px 8px;border-bottom:1px solid #eee\">" + (s.baseRate ? fmt(s.baseRate) : s.rate ? fmt(s.rate) : "-") + "/hr</td>" +
      "<td style=\"padding:4px 8px;border-bottom:1px solid #eee;text-align:right;font-weight:600\">" + fmt(s.total) + "</td>" +
    "</tr>"
  ).join("");

  const emptyShiftRow = "<tr><td colspan=\"5\" style=\"padding:8px;text-align:center;color:#9ca3af\">No detailed shift data available</td></tr>";

  return [
    "<!DOCTYPE html>",
    "<html>",
    "<head>",
    "<meta charset=\"utf-8\">",
    "<style>",
    "  body { font-family: Arial, Helvetica, sans-serif; color: #1a1a1a; margin: 0; padding: 20px; font-size: 13px; }",
    "  .header { display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 24px; border-bottom: 3px solid #2563eb; padding-bottom: 16px; }",
    "  .company { font-size: 20px; font-weight: 700; color: #2563eb; }",
    "  .badge { background: #dbeafe; color: #2563eb; padding: 3px 10px; border-radius: 12px; font-size: 11px; font-weight: 600; }",
    "  .section { margin-bottom: 16px; }",
    "  .section-title { font-weight: 700; font-size: 14px; color: #374151; border-bottom: 1px solid #e5e7eb; padding-bottom: 4px; margin-bottom: 8px; }",
    "  .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }",
    "  .field-label { font-size: 11px; color: #6b7280; text-transform: uppercase; letter-spacing: 0.5px; }",
    "  .field-value { font-weight: 600; font-size: 14px; }",
    "  table { width: 100%; border-collapse: collapse; }",
    "  th { background: #f3f4f6; padding: 6px 8px; text-align: left; font-size: 11px; text-transform: uppercase; color: #6b7280; }",
    "  .summary { background: #f0f9ff; border: 1px solid #bae6fd; border-radius: 8px; padding: 16px; margin-top: 16px; }",
    "  .summary-grid { display: grid; grid-template-columns: 1fr 1fr 1fr 1fr; gap: 12px; text-align: center; }",
    "  .summary-value { font-size: 18px; font-weight: 700; }",
    "  .net-pay { color: #059669; font-size: 22px; }",
    "  .footer { margin-top: 24px; padding-top: 12px; border-top: 1px solid #e5e7eb; font-size: 11px; color: #9ca3af; text-align: center; }",
    "</style>",
    "</head>",
    "<body>",
    "  <div class=\"header\">",
    "    <div>",
    "      <div class=\"company\">" + e(d.tenantName) + "</div>",
    "      <div style=\"color:#6b7280;margin-top:4px\">Pay Statement</div>",
    "    </div>",
    "    <div style=\"text-align:right\">",
    "      <div class=\"badge\">PAYSLIP</div>",
    "      <div style=\"margin-top:8px;font-size:12px;color:#6b7280\">" + e(d.runNumber) + "</div>",
    "    </div>",
    "  </div>",
    "  <div class=\"section\">",
    "    <div class=\"section-title\">Employee Details</div>",
    "    <div class=\"grid\">",
    "      <div class=\"field\"><div class=\"field-label\">Name</div><div class=\"field-value\">" + e(d.empName) + "</div></div>",
    "      <div class=\"field\"><div class=\"field-label\">Department</div><div class=\"field-value\">" + e(d.empDept || "-") + "</div></div>",
    "      <div class=\"field\"><div class=\"field-label\">SCHADS Level</div><div class=\"field-value\">Level " + e(d.schadsLevel) + "</div></div>",
    "      <div class=\"field\"><div class=\"field-label\">Pay Period</div><div class=\"field-value\">" + e(d.periodStart) + " to " + e(d.periodEnd) + "</div></div>",
    "    </div>",
    "  </div>",
    "  <div class=\"section\">",
    "    <div class=\"section-title\">Shift Breakdown</div>",
    "    <table>",
    "      <thead><tr><th>Date</th><th>Hours</th><th>Day Type</th><th>Rate</th><th style=\"text-align:right\">Amount</th></tr></thead>",
    "      <tbody>" + (shiftRows || emptyShiftRow) + "</tbody>",
    "    </table>",
    "  </div>",
    "  <div class=\"section\">",
    "    <div class=\"section-title\">Hours Summary</div>",
    "    <div class=\"grid\">",
    "      <div class=\"field\"><div class=\"field-label\">Total Hours</div><div class=\"field-value\">" + d.totalHours.toFixed(1) + "h</div></div>",
    "      <div class=\"field\"><div class=\"field-label\">Overtime Hours</div><div class=\"field-value\">" + d.overtimeHours.toFixed(1) + "h</div></div>",
    "    </div>",
    "  </div>",
    "  <div class=\"summary\">",
    "    <div class=\"section-title\" style=\"border:none;margin:0 0 12px 0\">Pay Summary</div>",
    "    <div class=\"summary-grid\">",
    "      <div>",
    "        <div class=\"field-label\">Gross Pay</div>",
    "        <div class=\"summary-value\">" + fmt(d.grossPay) + "</div>",
    "      </div>",
    "      <div>",
    "        <div class=\"field-label\">Tax (PAYG " + (d.taxRate * 100).toFixed(0) + "%)</div>",
    "        <div class=\"summary-value\" style=\"color:#dc2626\">-" + fmt(d.taxAmount) + "</div>",
    "      </div>",
    "      <div>",
    "        <div class=\"field-label\">Super (SG " + (d.superRate * 100).toFixed(1) + "%)</div>",
    "        <div class=\"summary-value\" style=\"color:#6b7280\">" + fmt(d.superAmount) + "</div>",
    "      </div>",
    "      <div>",
    "        <div class=\"field-label\">Net Pay</div>",
    "        <div class=\"summary-value net-pay\">" + fmt(d.netPay) + "</div>",
    "      </div>",
    "    </div>",
    "  </div>",
    "  <div class=\"footer\">",
    "    This payslip was generated by " + e(d.tenantName) + " on " + new Date().toLocaleDateString("en-AU") + ".<br>",
    "    Superannuation is paid in addition to net pay. Tax amounts are indicative - refer to your annual PAYG summary for final figures.",
    "  </div>",
    "</body>",
    "</html>",
  ].join("\n");
}

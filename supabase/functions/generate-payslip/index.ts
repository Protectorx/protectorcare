import { createClient } from "https://esm.sh/@supabase/supabase-js@2.98.0";
import { serveWithSentry } from "../_shared/sentry-edge.ts";
import { logger, getOrCreateRequestId } from "../_shared/log.ts";
import { buildPayslipHtml } from "../_shared/payslip.ts";

// CORS — inlined; the previous `@supabase/supabase-js@2.98.0/cors`
// subpath does not exist as a real export and was a latent
// cold-start failure waiting for esm.sh to stop being lenient.
const corsHeaders = {
  "Access-Control-Allow-Origin": "*", // bearer-token auth; a pinned origin blocked every non-prod host (QA 2026-09-24)
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  Vary: "Origin",
};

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

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.98.0";
import { serveWithSentry } from "../_shared/sentry-edge.ts";
import { logger, getOrCreateRequestId } from "../_shared/log.ts";
import { buildPayslipHtml, payslipDataFromEntry } from "../_shared/payslip.ts";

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
    const json = (status: number, payload: unknown) =>
      new Response(JSON.stringify(payload), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const supabaseKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const supabase = createClient(supabaseUrl, supabaseKey);

    const body = await req.json().catch(() => ({}));
    const { payroll_entry_id, worker_session_token } = body as { payroll_entry_id?: string; worker_session_token?: string };
    if (!payroll_entry_id) return json(400, { error: "payroll_entry_id required" });

    const { data: entry, error: entryErr } = await supabase
      .from("payroll_entries")
      .select("*, employees(full_name, department, schads_level, super_fund_name), payroll_runs(run_number, period_start, period_end, status, approved_at, payment_date)")
      .eq("id", payroll_entry_id)
      .single();
    if (entryErr || !entry) return json(404, { error: "Payroll entry not found" });

    // Refuse to generate payslips for runs that haven't been
    // approved/finalised yet. A draft payslip is just a preview, and
    // accidentally distributing one creates a paper trail for figures
    // that may still change.
    const runStatus = (entry.payroll_runs as { status?: string } | null)?.status;
    if (!runStatus || !["approved", "paid", "finalised"].includes(runStatus)) {
      return json(409, { error: "payroll_run_not_finalised" });
    }

    // Who is asking. Payroll data is sensitive: same-tenant membership is NOT enough (a support
    // worker could enumerate payroll_entry_id and read colleagues' pay). Allowed: an admin/manager
    // in the entry's tenant, or the employee whose payslip it is — signed in on the web, or through
    // the mobile app's PIN session (validated here; the app has no Supabase login).
    let auditUserId: string | null = null;
    if (typeof worker_session_token === "string" && worker_session_token) {
      const { data: rows } = await supabase.rpc("worker_mobile_validate_session", { _session_token: worker_session_token });
      const row = Array.isArray(rows) ? rows[0] : null;
      if (!row?.employee_id || row.tenant_id !== entry.tenant_id || row.employee_id !== entry.employee_id) {
        return json(403, { error: "Access denied" });
      }
      const { data: emp } = await supabase.from("employees").select("user_id").eq("id", row.employee_id).maybeSingle();
      auditUserId = emp?.user_id ?? null;
    } else {
      const authHeader = req.headers.get("Authorization");
      if (!authHeader) return json(401, { error: "Unauthorized" });
      const { data: { user }, error: authError } = await supabase.auth.getUser(authHeader.replace("Bearer ", ""));
      if (authError || !user) return json(401, { error: "Invalid token" });

      const { data: profile } = await supabase.from("profiles").select("tenant_id").eq("id", user.id).single();
      if (!profile || profile.tenant_id !== entry.tenant_id) return json(403, { error: "Access denied" });

      const [{ data: roles }, { data: selfEmp }] = await Promise.all([
        supabase.from("user_roles").select("role, tenant_id").eq("user_id", user.id),
        supabase.from("employees").select("id").eq("user_id", user.id).eq("tenant_id", entry.tenant_id).maybeSingle(),
      ]);
      const isPayrollAdmin = (roles ?? []).some(
        (r: { role: string; tenant_id: string | null }) =>
          (r.tenant_id === entry.tenant_id || r.tenant_id == null) &&
          ["platform_admin", "company_admin", "manager"].includes(r.role),
      );
      const isOwnPayslip = !!selfEmp && selfEmp.id === entry.employee_id;
      if (!isPayrollAdmin && !isOwnPayslip) return json(403, { error: "Access denied" });
      auditUserId = user.id;
    }

    // SEC6: payslips come from the payroll module; only while the organisation's payroll records are readable
    // (switched on, in its plan, and not past the 30-day read-only window after its subscription ended), as its
    // tables require. Opening a payslip is a read, so it still works in that window.
    const { data: payrollOn, error: moduleErr } = await supabase.rpc("module_readable_for_tenant", { _tenant_id: entry.tenant_id, _module_id: "payroll" });
    if (moduleErr) return json(500, { error: "entitlement_check_failed" });
    if (payrollOn !== true) return json(403, { error: "module_not_enabled" });

    const { data: tenantData } = await supabase.from("tenants").select("name, legal_name, abn").eq("id", entry.tenant_id).single();
    // The logo is decoration: if branding can't be read the slip prints without it (and says nothing false).
    const { data: branding, error: brandErr } = await supabase.rpc("_tenant_branding", { _tenant: entry.tenant_id });
    if (brandErr) console.error("payslip branding unavailable", brandErr.message);
    const data = payslipDataFromEntry({ entry, run: entry.payroll_runs, tenant: tenantData, employee: entry.employees, branding: brandErr ? null : branding });
    const html = buildPayslipHtml(data);
    const empName = data.empName;
    const run = (entry.payroll_runs as { run_number?: string } | null) || {};

    await supabase.from("audit_logs").insert({
      tenant_id: entry.tenant_id,
      user_id: auditUserId,
      action: "payslip_generated",
      entity_type: "payroll_entry",
      entity_id: payroll_entry_id,
    });

    return json(200, { html, employee_name: empName, run_number: run.run_number });
  } catch (err) {
    console.error("Payslip generation error:", err);
    return new Response(JSON.stringify({ error: "Internal server error" }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});

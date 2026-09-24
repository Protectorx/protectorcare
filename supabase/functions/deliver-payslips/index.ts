// Deliver payslips for a finalised payroll run: build each employee's payslip
// and enqueue an email to them. Called when a run is marked paid (and from a
// "Send payslips" action). Idempotent per entry via the email idempotency key.
//
// NOTE: actual delivery depends on the transactional email pipeline
// (process-email-queue → AWS SES). Until SES is configured, payslips are
// enqueued but not sent.
import { createClient } from "npm:@supabase/supabase-js@2";
import { buildPayslipHtml } from "../_shared/payslip.ts";
import { serveWithSentry } from "../_shared/sentry-edge.ts";

const SENDER_DOMAIN = "notify.prtcas.com.au";
const corsHeaders = {
  "Access-Control-Allow-Origin": "*", // bearer-token auth; a pinned origin blocked every non-prod host (QA 2026-09-24)
  "Vary": "Origin",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...corsHeaders, "Content-Type": "application/json" } });

serveWithSentry("deliver-payslips", async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const authHeader = req.headers.get("Authorization") || "";
  const bearer = authHeader.toLowerCase().startsWith("bearer ") ? authHeader.slice(7).trim() : "";
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY") || "";
  if (!bearer || bearer === anonKey) return json({ error: "Authentication required" }, 401);

  const { data: { user }, error: authErr } = await admin.auth.getUser(bearer);
  if (authErr || !user) return json({ error: "Unauthorized" }, 401);

  const isAdmin =
    (await admin.rpc("has_role", { _user_id: user.id, _role: "company_admin" })).data === true ||
    (await admin.rpc("has_role", { _user_id: user.id, _role: "platform_admin" })).data === true ||
    (await admin.rpc("has_role", { _user_id: user.id, _role: "manager" })).data === true;
  if (!isAdmin) return json({ error: "Admin/manager only" }, 403);

  const { data: tenantId } = await admin.rpc("get_user_tenant_id", { _user_id: user.id });
  if (!tenantId) return json({ error: "No tenant" }, 403);

  let body: { run_id?: string };
  try { body = await req.json(); } catch { return json({ error: "Invalid JSON" }, 400); }
  const runId = String(body.run_id || "");
  if (!runId) return json({ error: "run_id required" }, 400);

  const { data: run } = await admin
    .from("payroll_runs")
    .select("id, tenant_id, run_number, period_start, period_end")
    .eq("id", runId)
    .eq("tenant_id", tenantId)
    .maybeSingle();
  if (!run) return json({ error: "run_not_found" }, 404);

  const { data: tenant } = await admin.from("tenants").select("name").eq("id", tenantId).maybeSingle();
  const tenantName = tenant?.name || "ProtectorCare";

  const { data: entries } = await admin
    .from("payroll_entries")
    .select("id, total_hours, overtime_hours, gross_pay, tax_amount, super_amount, net_pay, breakdown_json, employees(full_name, email, department, schads_level)")
    .eq("payroll_run_id", runId)
    .eq("tenant_id", tenantId);

  let enqueued = 0, skippedNoEmail = 0, failed = 0;
  for (const e of entries ?? []) {
    const emp = (e as any).employees;
    const email = emp?.email as string | undefined;
    if (!email) { skippedNoEmail++; continue; }
    const breakdown = (e.breakdown_json as any) || {};
    const html = buildPayslipHtml({
      tenantName,
      empName: emp.full_name || "Employee",
      empDept: emp.department || "",
      schadsLevel: emp.schads_level ?? breakdown.schadsLevel ?? "-",
      runNumber: run.run_number || "-",
      periodStart: run.period_start || "",
      periodEnd: run.period_end || "",
      totalHours: Number(e.total_hours),
      overtimeHours: Number(e.overtime_hours),
      grossPay: Number(e.gross_pay),
      taxAmount: Number(e.tax_amount),
      superAmount: Number(e.super_amount),
      netPay: Number(e.net_pay),
      taxRate: breakdown.taxRate || 0.20,
      superRate: breakdown.superRate || 0.12,
      shifts: breakdown.shifts || [],
    });
    const messageId = crypto.randomUUID();
    const idempotencyKey = `payslip-${e.id}`;
    const { error: enqErr } = await admin.rpc("enqueue_email", {
      queue_name: "transactional_emails",
      payload: {
        message_id: messageId,
        to: email,
        from: `${tenantName} <noreply@${SENDER_DOMAIN}>`,
        sender_domain: SENDER_DOMAIN,
        subject: `Your payslip — ${run.run_number} (${run.period_start} to ${run.period_end})`,
        html,
        text: `Your payslip for ${run.run_number} is attached. Net pay: $${Number(e.net_pay).toFixed(2)}.`,
        purpose: "transactional",
        label: "payslip",
        idempotency_key: idempotencyKey,
        queued_at: new Date().toISOString(),
      },
    });
    if (enqErr) { failed++; console.error("payslip enqueue failed", e.id, enqErr.message); }
    else enqueued++;
  }

  return json({ ok: true, run_id: runId, enqueued, skipped_no_email: skippedNoEmail, failed });
});

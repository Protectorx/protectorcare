// Deliver payslips for a finalised payroll run: build each employee's payslip
// and enqueue an email to them. Called when a run is marked paid (automatic), and from the per-entry
// "Resend" action on the Payroll page.
//
//   automatic ({run_id})                         → one email per entry, ever: key payslip-<entry>.
//                                                  An entry already sent / still queued is reported
//                                                  as such, not enqueued again.
//   resend    ({run_id, entry_ids, resend:true}) → a deliberate new email per listed entry: the key
//                                                  carries a fresh nonce, so the #37 dedupe (which
//                                                  exists to stop AUTOMATIC duplicates) lets it through.
// Every request writes a pending email_send_log row tagged {ref_type:'payroll_entry', ref_id}, so the
// page shows the real status (queued / sent / failed) via email_delivery_status().
//
// NOTE: actual delivery depends on the transactional email pipeline
// (process-email-queue → AWS SES). Until SES is configured, payslips are
// enqueued but not sent.
import { createClient } from "npm:@supabase/supabase-js@2";
import { buildPayslipHtml, payslipDataFromEntry } from "../_shared/payslip.ts";
import { serveWithSentry } from "../_shared/sentry-edge.ts";
import { emailDeliveryConfigured, enqueueTrackedEmail, priorTrackedEmail, recentTrackedRequest, trackedEmailKey } from "../_shared/tracked-email.ts";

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

  // Payroll must be switched on, in the plan and paid up (SEC6), before any payroll row is read.
  const { data: payrollOn, error: entErr } = await admin.rpc("module_active_for_tenant", { _tenant_id: tenantId, _module_id: "payroll" });
  if (entErr) return json({ error: "entitlement_check_failed" }, 500);
  if (payrollOn !== true) return json({ error: "module_not_enabled", module: "payroll" }, 403);

  let body: { run_id?: string; entry_ids?: unknown; resend?: unknown };
  try { body = await req.json(); } catch { return json({ error: "Invalid JSON" }, 400); }
  const runId = String(body.run_id || "");
  if (!runId) return json({ error: "run_id required" }, 400);
  const resend = body.resend === true;
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  let entryIds: string[] | null = null;
  if (body.entry_ids !== undefined) {
    if (!Array.isArray(body.entry_ids) || body.entry_ids.length === 0 || body.entry_ids.length > 500 ||
        !body.entry_ids.every((x) => typeof x === "string" && UUID_RE.test(x))) {
      return json({ error: "entry_ids must be 1–500 payroll entry ids" }, 400);
    }
    entryIds = Array.from(new Set(body.entry_ids as string[]));
  }
  // A re-send is always explicit about who gets it.
  if (resend && !entryIds) return json({ error: "entry_ids required to resend" }, 400);

  const { data: run } = await admin
    .from("payroll_runs")
    .select("id, tenant_id, run_number, period_start, period_end, status, approved_at, payment_date")
    .eq("id", runId)
    .eq("tenant_id", tenantId)
    .maybeSingle();
  if (!run) return json({ error: "run_not_found" }, 404);
  // Same rule as generate-payslip: never send a payslip for a run whose figures can still change.
  if (!["approved", "paid", "finalised"].includes(String(run.status)) || !run.approved_at) {
    return json({ error: "payroll_run_not_finalised" }, 409);
  }

  const { data: tenant } = await admin.from("tenants").select("name, legal_name, abn").eq("id", tenantId).maybeSingle();
  const tenantName = tenant?.name || "ProtectorCare";
  const { data: branding, error: brandErr } = await admin.rpc("_tenant_branding", { _tenant: tenantId });
  if (brandErr) console.error("payslip branding unavailable", brandErr.message);

  let entriesQuery = admin
    .from("payroll_entries")
    .select("id, total_hours, overtime_hours, gross_pay, tax_amount, super_amount, net_pay, breakdown_json, employees(full_name, email, department, schads_level, super_fund_name)")
    .eq("payroll_run_id", runId)
    .eq("tenant_id", tenantId);
  if (entryIds) entriesQuery = entriesQuery.in("id", entryIds);
  const { data: entries, error: entriesErr } = await entriesQuery;
  if (entriesErr) return json({ error: "entries_unavailable", detail: entriesErr.message }, 500);
  if (entryIds && (entries ?? []).length !== entryIds.length) {
    return json({ error: "entry_not_in_run" }, 404);
  }

  type Outcome = { entry_id: string; status: "queued" | "already_sent" | "already_queued" | "no_email" | "failed"; message_id?: string | null; error?: string };
  const results: Outcome[] = [];
  for (const e of entries ?? []) {
    const emp = (e as any).employees;
    const email = emp?.email as string | undefined;
    if (!email) { results.push({ entry_id: e.id, status: "no_email" }); continue; }

    const baseKey = `payslip-${e.id}`;
    if (!resend) {
      const prior = await priorTrackedEmail(admin, baseKey);
      if ("error" in prior) { results.push({ entry_id: e.id, status: "failed", error: `could not check for an earlier send: ${prior.error}` }); continue; }
      if (prior.status === "sent") { results.push({ entry_id: e.id, status: "already_sent", message_id: prior.messageId }); continue; }
      if (prior.status === "in_flight") { results.push({ entry_id: e.id, status: "already_queued", message_id: prior.messageId }); continue; }
    } else {
      // A re-send seconds after another request for this entry (double click, second tab) is not a
      // new decision to email again: report that request instead of queueing a copy.
      const recent = await recentTrackedRequest(admin, "payroll_entry", e.id, String(tenantId));
      if ("error" in recent) { results.push({ entry_id: e.id, status: "failed", error: `could not check for a recent send: ${recent.error}` }); continue; }
      if (recent.status === "sent") { results.push({ entry_id: e.id, status: "already_sent", message_id: recent.messageId }); continue; }
      if (recent.status === "in_flight") { results.push({ entry_id: e.id, status: "already_queued", message_id: recent.messageId }); continue; }
    }

    const html = buildPayslipHtml(payslipDataFromEntry({ entry: e, run, tenant, employee: emp, branding: brandErr ? null : branding }));
    const r = await enqueueTrackedEmail(admin, {
      to: email,
      from: `${tenantName} <noreply@${SENDER_DOMAIN}>`,
      senderDomain: SENDER_DOMAIN,
      subject: `Your payslip — ${run.run_number} (${run.period_start} to ${run.period_end})`,
      html,
      text: `Your payslip for ${run.run_number} is attached. Net pay: $${Number(e.net_pay).toFixed(2)}.`,
      label: "payslip",
      idempotencyKey: trackedEmailKey(baseKey, resend ? crypto.randomUUID() : null),
      ref: { type: "payroll_entry", id: e.id, tenantId: String(tenantId), resend, requestedBy: user.id, extra: { run_id: runId } },
    });
    if (!r.ok) { console.error("payslip enqueue failed", e.id, r.error); results.push({ entry_id: e.id, status: "failed", error: r.error }); }
    else results.push({ entry_id: e.id, status: "queued", message_id: r.messageId });
  }

  const count = (st: Outcome["status"]) => results.filter((x) => x.status === st).length;
  const failed = count("failed");
  const body200 = {
    ok: failed === 0,
    run_id: runId,
    resend,
    enqueued: count("queued"),
    already_sent: count("already_sent"),
    already_queued: count("already_queued"),
    skipped_no_email: count("no_email"),
    failed,
    // Queued mail only leaves once SES is configured; the UI must not call it sent.
    delivery_configured: emailDeliveryConfigured(),
    results,
  };
  // Some or all failed to queue: not a success, and the caller must say so.
  if (failed > 0) return json({ ...body200, error: `${failed} payslip email(s) could not be queued` }, 502);
  return json(body200);
});

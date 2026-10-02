// Statement re-send from the care app (Desktop design → Portal Requests "Statement re-send — July",
// auto-completed). The participant or a full-access family contact asks for a month's statement:
//   1. mportal_request_statement_resend (as the caller — same consent rules as the in-app statement)
//      files the portal request and returns the statement lines and the caller's login email.
//   2. The statement is queued as a tracked email to that address.
//   3. statement_resend_outcome records how it went: queued with delivery set up → the request is
//      auto-completed; otherwise it stays pending and the care team is told to send it another way.
// The response says exactly which of those happened — queued is not "sent".
import { createClient } from "npm:@supabase/supabase-js@2";
import { serveWithSentry } from "../_shared/sentry-edge.ts";
import { emailDeliveryConfigured, enqueueTrackedEmail, trackedEmailKey } from "../_shared/tracked-email.ts";
import { statementEmail, type StatementEmailRow } from "../_shared/statement-email.ts";

const SENDER_DOMAIN = "notify.prtcas.com.au";
const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...corsHeaders, "Content-Type": "application/json" } });
// RPC errors that are the caller's to fix, passed back as-is (the app words them).
const CALLER_ERRORS = new Set(["invalid_month", "no_statement_for_month", "request_already_open", "no_email_on_login",
  "family_access_care_only", "not_a_portal_user", "unauthenticated"]);

interface Filed { id: string; month: string; label: string; email: string; tenant_id: string; person: string | null; provider: string; funding: string; rows: StatementEmailRow[] }

serveWithSentry("mportal-statement-resend", async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  const url = Deno.env.get("SUPABASE_URL")!;
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
  const auth = req.headers.get("Authorization") || "";
  const bearer = auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : "";
  if (!bearer || bearer === anonKey) return json({ error: "unauthenticated" }, 401);

  let body: { month?: unknown };
  try { body = await req.json(); } catch { return json({ error: "invalid_json" }, 400); }
  const month = String(body.month ?? "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(month)) return json({ error: "invalid_month" }, 400);

  const userClient = createClient(url, anonKey, { global: { headers: { Authorization: `Bearer ${bearer}` } }, auth: { persistSession: false } });
  const { data: userRes } = await userClient.auth.getUser();
  const uid = userRes?.user?.id;
  if (!uid) return json({ error: "unauthenticated" }, 401);

  const { data, error } = await userClient.rpc("mportal_request_statement_resend", { _month: month });
  if (error) {
    if (CALLER_ERRORS.has(error.message)) return json({ error: error.message }, 400);
    console.error("[mportal-statement-resend] filing failed", error.message);
    return json({ error: "request_failed" }, 500);
  }
  const f = data as Filed;
  const admin = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  const monthLabel = new Date(`${f.month}T00:00:00Z`).toLocaleDateString("en-AU", { month: "long", year: "numeric", timeZone: "UTC" });
  const mail = statementEmail({ rows: f.rows ?? [], funding: f.funding, label: f.label, monthLabel, provider: f.provider, person: f.person ?? "" });

  const r = await enqueueTrackedEmail(admin, {
    to: f.email,
    from: `${f.provider} <noreply@${SENDER_DOMAIN}>`,
    senderDomain: SENDER_DOMAIN,
    subject: mail.subject,
    html: mail.html,
    text: mail.text,
    label: "statement-resend",
    idempotencyKey: trackedEmailKey(`statement-resend-${f.id}`),
    ref: { type: "portal_request", id: f.id, tenantId: f.tenant_id, resend: true, requestedBy: uid, extra: { month: f.month } },
  });
  const configured = emailDeliveryConfigured();
  const { data: outcome, error: outErr } = await admin.rpc("statement_resend_outcome", {
    _request_id: f.id, _queued: r.ok, _delivery_configured: configured,
    _message_id: r.ok ? r.messageId : null, _detail: r.ok ? null : r.error,
  });
  if (outErr) console.error("[mportal-statement-resend] outcome not recorded", outErr.message);
  const status = (outcome as { status?: string } | null)?.status ?? "pending";

  if (!r.ok) return json({ ok: false, request_id: f.id, error: "email_not_queued", request_status: status }, 502);
  return json({ ok: true, request_id: f.id, status: "queued", emailed_to: f.email, delivery_configured: configured, request_status: status });
});

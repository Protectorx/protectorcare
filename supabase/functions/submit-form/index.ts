// Public form-engine intake endpoint (P1). Self-contained single-file deploy.
// The PRTCAS marketing site posts here UNAUTHENTICATED (verify_jwt=false); this is a
// public endpoint by design, so abuse controls stand in for auth: honeypot, strict
// server-side validation, size caps, and a per-IP hourly rate limit. Writes go through
// the SERVICE ROLE (no anon INSERT policy on the intake tables — see
// 20260718190000_ndis_form_engine_tables). Submissions are tenant-scoped to the
// canonical PRTCAS platform tenant (tenants.is_platform). No money moves here:
// reimbursement/invoice land as intake requests for a support coordinator to approve.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const FORM_TYPES = new Set([
  "enquiry", "reimbursement", "provider_invoice", "provider_registration", "feedback",
  "privacy_complaint", "incident", "plan_review", "whistleblower",
]);
const FEEDBACK_TYPES = new Set(["compliment", "feedback", "complaint"]);
const INVOLVEMENT = new Set(["participant", "family_or_carer", "provider", "worker", "member_of_public", "other"]);

const MAX_VALUE_LEN = 5000;
const MAX_PAYLOAD_BYTES = 20000;
const RATE_LIMIT_PER_HOUR = 10;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function clampStr(v: unknown): string {
  return String(v ?? "").trim().slice(0, MAX_VALUE_LEN);
}
function centsFrom(v: unknown): number {
  const n = parseFloat(String(v ?? "").replace(/[^0-9.]/g, ""));
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
}
function isoDateOrNull(v: unknown): string | null {
  const s = String(v ?? "").trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  try {
    const raw = await req.text();
    if (raw.length > MAX_PAYLOAD_BYTES) return json({ error: "payload_too_large" }, 413);
    let body: Record<string, unknown> = {};
    try { body = JSON.parse(raw || "{}"); } catch { return json({ error: "bad_json" }, 400); }

    // Honeypot: bots fill hidden fields. Pretend success and drop.
    if (clampStr(body.hp)) return json({ ok: true });

    const formType = String(body.formType || "");
    if (!FORM_TYPES.has(formType)) return json({ error: "invalid_form_type" }, 400);

    const fieldsIn = (body.fields && typeof body.fields === "object") ? body.fields as Record<string, unknown> : {};
    const fields: Record<string, string> = {};
    for (const [k, v] of Object.entries(fieldsIn)) {
      if (typeof k !== "string") continue;
      const val = clampStr(v);
      if (val) fields[k.slice(0, 60)] = val;
    }

    // Must carry at least one substantive free-text field.
    const substantive = ["message", "body", "description", "disclosure", "supports", "notes", "reason"];
    if (!substantive.some((f) => fields[f])) return json({ error: "empty_submission" }, 400);

    const email = fields.email ? fields.email.toLowerCase() : "";
    if (email && !EMAIL_RE.test(email)) return json({ error: "invalid_email" }, 400);

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );

    // Resolve the canonical PRTCAS platform tenant.
    const { data: tenantRow } = await supabase.from("tenants").select("id").eq("is_platform", true).maybeSingle();
    const tenantId = tenantRow?.id as string | undefined;
    if (!tenantId) { console.error("[submit-form] no platform tenant flagged"); return json({ error: "server_error" }, 500); }

    const ipHeader = req.headers.get("x-forwarded-for") || "";
    const ip = ipHeader.split(",")[0].trim() || null;
    const userAgent = clampStr(req.headers.get("user-agent")).slice(0, 500);

    // Per-IP hourly rate limit (best-effort; service-role read).
    if (ip) {
      const sinceIso = new Date(Date.now() - 3600_000).toISOString();
      const { count } = await supabase
        .from("form_submissions")
        .select("id", { count: "exact", head: true })
        .eq("ip", ip)
        .gte("submitted_at", sinceIso);
      if ((count ?? 0) >= RATE_LIMIT_PER_HOUR) return json({ error: "rate_limited" }, 429);
    }

    // ── feedback → dedicated table ──
    if (formType === "feedback") {
      const submissionType = FEEDBACK_TYPES.has(fields.feedback_type) ? fields.feedback_type : "feedback";
      const involvement = INVOLVEMENT.has(fields.involvement) ? fields.involvement : null;
      const { error } = await supabase.from("feedback_submissions").insert({
        tenant_id: tenantId,
        submission_type: submissionType,
        name: fields.name || null,
        email: email || null,
        phone: fields.phone || null,
        involvement,
        is_confidential: /^(true|on|yes|1)$/i.test(fields.confidential || ""),
        body: fields.message || fields.body || fields.description || "",
      });
      if (error) { console.error("[submit-form] feedback insert", error.code); return json({ error: "server_error" }, 500); }
      return json({ ok: true });
    }

    // ── everything else → form_submissions (intake + approval queue) ──
    const idempotencyKey = clampStr(body.idempotencyKey) || null;
    const insertRow: Record<string, unknown> = {
      tenant_id: tenantId,
      form_type: formType,
      submitted_by_email: email || null,
      payload: fields,
      status: "received",
      idempotency_key: idempotencyKey,
      ip,
      user_agent: userAgent || null,
    };
    const { data: sub, error: subErr } = await supabase
      .from("form_submissions").insert(insertRow).select("id").single();

    if (subErr) {
      // Duplicate idempotency key → treat as already-received (double submit).
      if ((subErr as { code?: string }).code === "23505") return json({ ok: true, deduped: true });
      console.error("[submit-form] form_submissions insert", (subErr as { code?: string }).code);
      return json({ error: "server_error" }, 500);
    }
    const submissionId = sub!.id as string;

    // Append-only intake event.
    await supabase.from("submission_events").insert({
      tenant_id: tenantId, submission_id: submissionId, event_type: "received", actor: "public",
      detail: { form_type: formType },
    });

    // Reimbursement: create the financial intake record (status 'submitted' = awaiting
    // coordinator approval). No payment is initiated here.
    if (formType === "reimbursement") {
      const { error: rErr } = await supabase.from("reimbursements").insert({
        tenant_id: tenantId,
        submission_id: submissionId,
        claimable_amount_cents: centsFrom(fields.amount),
        receipt_number: fields.receipt_number || fields.receipt || null,
        payment_date: isoDateOrNull(fields.service_date || fields.payment_date),
        reason: fields.description || fields.reason || null,
        submitted_by_email: email || null,
        submitted_by_name: fields.name || null,
        status: "submitted",
      });
      if (rErr) console.error("[submit-form] reimbursement insert (non-fatal)", (rErr as { code?: string }).code);
    }

    return json({ ok: true, id: submissionId });
  } catch (e) {
    console.error("[submit-form] unhandled", (e as Error)?.message);
    return json({ error: "server_error" }, 500);
  }
});

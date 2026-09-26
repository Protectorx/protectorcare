import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { serveWithSentry } from "../_shared/sentry-edge.ts";
import { callerIsAuditor, AUDITOR_READ_ONLY_ERROR } from "../_shared/auditor-guard.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*", // bearer-token auth; a pinned origin blocked every non-prod host (QA 2026-09-24)
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Vary": "Origin",
};

// Direct Twilio REST API.

// Per-tenant rate ceiling. Twilio A2P reputation, customer goodwill, and
// our wallet all benefit from this being conservative; tune per tenant
// later via a column on `tenants` if a legitimate user blows past it.
const MAX_SMS_PER_TENANT_PER_MINUTE = 30;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

async function sha256Hex(input: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

serveWithSentry("send-sms", async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }
  if (req.method !== "POST") return json(405, { error: "method_not_allowed" });

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader?.startsWith("Bearer ")) return json(401, { error: "unauthorized" });

    const anonClient = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_ANON_KEY")!,
      { global: { headers: { Authorization: authHeader } } },
    );

    const { data: { user } } = await anonClient.auth.getUser();
    if (!user) return json(401, { error: "unauthorized" });

    const TWILIO_ACCOUNT_SID = Deno.env.get("TWILIO_ACCOUNT_SID");
    const TWILIO_AUTH_TOKEN = Deno.env.get("TWILIO_AUTH_TOKEN");
    if (!TWILIO_ACCOUNT_SID || !TWILIO_AUTH_TOKEN) {
      console.error("send-sms: Twilio credentials missing (TWILIO_ACCOUNT_SID / TWILIO_AUTH_TOKEN)");
      return json(500, { error: "not_configured" });
    }

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );

    let body: Record<string, unknown>;
    try { body = await req.json(); } catch { return json(400, { error: "invalid_json" }); }

    const to = typeof body.to === "string" ? body.to.trim() : "";
    const message = typeof body.message === "string" ? body.message : "";
    const from_number = typeof body.from_number === "string" ? body.from_number : undefined;
    const triggered_by = typeof body.triggered_by === "string" ? body.triggered_by : "manual";
    const callerIdempotencyKey = typeof body.idempotency_key === "string" ? body.idempotency_key : undefined;

    // Body caps. SMS spec: 1600 chars across multiple segments. We cap
    // tighter to keep costs predictable.
    if (!to || !message) return json(400, { error: "missing_fields" });
    if (to.length > 32) return json(400, { error: "invalid_to" });
    if (message.length > 1600) return json(400, { error: "message_too_long", limit: 1600 });

    // Tenant resolution — derived from the caller, NEVER from the body.
    const { data: profile } = await supabase
      .from("profiles")
      .select("tenant_id")
      .eq("id", user.id)
      .maybeSingle();
    const tenantId = profile?.tenant_id as string | undefined;
    if (!tenantId) return json(403, { error: "no_tenant" });
    if (await callerIsAuditor(supabase, user.id)) return json(403, AUDITOR_READ_ONLY_ERROR);

    // ── Rate limit (per tenant per minute) ───────────────────────────
    const oneMinuteAgo = new Date(Date.now() - 60_000).toISOString();
    const { count: recentCount } = await supabase
      .from("sms_logs")
      .select("id", { count: "exact", head: true })
      .eq("tenant_id", tenantId)
      .gte("created_at", oneMinuteAgo);
    if ((recentCount ?? 0) >= MAX_SMS_PER_TENANT_PER_MINUTE) {
      return json(429, { error: "rate_limited", retry_after_seconds: 60 });
    }

    // ── Suppression check ────────────────────────────────────────────
    // Honour an opt-out table if the tenant has one. Defensive — table
    // may not exist in all installs; query failure is treated as "no
    // suppression list" and continues.
    try {
      const { data: suppressed } = await supabase
        .from("sms_suppression")
        .select("phone_number")
        .eq("tenant_id", tenantId)
        .eq("phone_number", to)
        .maybeSingle();
      if (suppressed) {
        return json(200, { skipped: true, reason: "suppressed" });
      }
    } catch {
      // table not configured — proceed
    }

    // ── Idempotency ─────────────────────────────────────────────────
    // Caller may supply an explicit key; otherwise we derive one from
    // (tenant + recipient + body-hash + UTC day) so a UI double-click
    // or workflow retry within the day collapses to a single send.
    const day = new Date().toISOString().slice(0, 10);
    const bodyHash = (await sha256Hex(message)).slice(0, 16);
    const idempotencyKey =
      callerIdempotencyKey ?? `${tenantId}:${to}:${bodyHash}:${day}`;

    const { data: existing } = await supabase
      .from("sms_logs")
      .select("id, status, provider_sid")
      .eq("tenant_id", tenantId)
      .eq("idempotency_key", idempotencyKey)
      .maybeSingle();
    if (existing) {
      return json(200, {
        success: existing.status !== "failed",
        sid: existing.provider_sid,
        replayed: true,
      });
    }

    // ── Insert log row + send ────────────────────────────────────────
    const { data: smsLog, error: logError } = await supabase.from("sms_logs").insert({
      tenant_id: tenantId,
      phone_number: to,
      message,
      direction: "outbound",
      status: "sending",
      triggered_by,
      created_by: user.id,
      idempotency_key: idempotencyKey,
    }).select().single();

    if (logError) {
      // Unique violation = a concurrent request beat us; treat as replay.
      if ((logError as { code?: string }).code === "23505") {
        const { data: winner } = await supabase
          .from("sms_logs")
          .select("id, status, provider_sid")
          .eq("tenant_id", tenantId)
          .eq("idempotency_key", idempotencyKey)
          .maybeSingle();
        if (winner) {
          return json(200, { success: winner.status !== "failed", sid: winner.provider_sid, replayed: true });
        }
      }
      console.error("send-sms: log insert failed:", logError);
      return json(500, { error: "internal_error" });
    }

    const fromNumber = from_number || Deno.env.get("TWILIO_FROM");
    if (!fromNumber) {
      console.error("send-sms: no from number (set TWILIO_FROM or pass from_number)");
      await supabase.from("sms_logs").update({ status: "failed", error_message: "no_from_number" }).eq("id", smsLog.id);
      return json(500, { error: "not_configured" });
    }

    const response = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${TWILIO_ACCOUNT_SID}/Messages.json`, {
      method: "POST",
      headers: {
        Authorization: `Basic ${btoa(`${TWILIO_ACCOUNT_SID}:${TWILIO_AUTH_TOKEN}`)}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        To: to,
        From: fromNumber,
        Body: message,
      }),
    });

    const twilioData = await response.json().catch(() => ({}));

    if (!response.ok) {
      // Persist a SCRUBBED error. Twilio errors include the account
      // SID and frequently include the API key prefix; do not echo to
      // the client and do not store verbatim in the DB row.
      const scrubbed = String((twilioData as { message?: string }).message ?? "twilio_error")
        .replace(/AC[A-Za-z0-9]{20,}/g, "[sid]")
        .replace(/SK[A-Za-z0-9]{20,}/g, "[key]")
        .slice(0, 500);
      await supabase.from("sms_logs").update({
        status: "failed",
        error_message: scrubbed,
      }).eq("id", smsLog.id);
      console.error("send-sms: twilio error", response.status, scrubbed);
      return json(502, { success: false, error: "send_failed", code: (twilioData as { code?: string }).code });
    }

    await supabase.from("sms_logs").update({
      status: "delivered",
      provider_sid: (twilioData as { sid?: string }).sid,
    }).eq("id", smsLog.id);

    return json(200, { success: true, sid: (twilioData as { sid?: string }).sid });
  } catch (error: unknown) {
    console.error("SMS send error:", error);
    return json(500, { success: false, error: "internal_error" });
  }
});

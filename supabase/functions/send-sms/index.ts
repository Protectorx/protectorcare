import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { serveWithSentry } from "../_shared/sentry-edge.ts";
import { callerIsAuditor, AUDITOR_READ_ONLY_ERROR } from "../_shared/auditor-guard.ts";
import { normalizeAuPhone } from "../_shared/twilio.ts";
import { isServiceRoleAuth } from "../_shared/service-auth.ts";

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
// Twilio "Attempt to send to unsubscribed recipient".
const TWILIO_UNSUBSCRIBED_RECIPIENT = 21610;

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

// The sms_logs id rides in the callback URL (Twilio signs the full URL, query included), so a status
// callback that arrives before this function has stored the provider SID still finds its row.
function statusCallbackUrl(logId: string): string {
  const u = new URL(Deno.env.get("TWILIO_STATUS_CALLBACK_URL") ||
    `${Deno.env.get("SUPABASE_URL")}/functions/v1/twilio-sms-webhook`);
  u.searchParams.set("log_id", logId);
  return u.toString();
}

serveWithSentry("send-sms", async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }
  if (req.method !== "POST") return json(405, { error: "method_not_allowed" });

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader?.startsWith("Bearer ")) return json(401, { error: "unauthorized" });

    // Two kinds of caller:
    //   * a signed-in user: the tenant is theirs (profiles), never taken from the body;
    //   * an internal server job (service_role JWT, verified by the gateway — this function keeps
    //     verify_jwt=true), e.g. billing/grace-sms: it names the tenant in body.tenant_id. The same
    //     opt-out list, rate limit, idempotency and sms_logs record apply.
    const serviceCaller = isServiceRoleAuth(req);
    let userId: string | null = null;
    if (!serviceCaller) {
      const anonClient = createClient(
        Deno.env.get("SUPABASE_URL")!,
        Deno.env.get("SUPABASE_ANON_KEY")!,
        { global: { headers: { Authorization: authHeader } } },
      );
      const { data: { user } } = await anonClient.auth.getUser();
      if (!user) return json(401, { error: "unauthorized" });
      userId = user.id;
    }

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

    const rawTo = typeof body.to === "string" ? body.to.trim() : "";
    // E.164 so the Twilio send, the opt-out list and STOP replies all key on the same number.
    const to = normalizeAuPhone(rawTo);
    const message = typeof body.message === "string" ? body.message : "";
    // body.from_number is deliberately ignored: the Twilio account is shared, so letting a caller
    // pick the sender let any tenant user send as any number on it.
    const triggered_by = typeof body.triggered_by === "string" ? body.triggered_by : "manual";
    const callerIdempotencyKey = typeof body.idempotency_key === "string" ? body.idempotency_key : undefined;

    // Body caps. SMS spec: 1600 chars across multiple segments. We cap
    // tighter to keep costs predictable.
    if (!to || !message) return json(400, { error: "missing_fields" });
    if (to.length > 32 || !/^\+?\d{6,16}$/.test(to)) return json(400, { error: "invalid_to" });
    if (message.length > 1600) return json(400, { error: "message_too_long", limit: 1600 });

    // Tenant resolution — for a user, derived from the caller, NEVER from the body.
    let tenantId: string | undefined;
    if (userId) {
      const { data: profile } = await supabase
        .from("profiles")
        .select("tenant_id")
        .eq("id", userId)
        .maybeSingle();
      tenantId = profile?.tenant_id as string | undefined;
      if (!tenantId) return json(403, { error: "no_tenant" });
      if (await callerIsAuditor(supabase, userId)) return json(403, AUDITOR_READ_ONLY_ERROR);
      // SEC6: an organisation whose trial or payment grace has run out sends nothing (its data is closed too). Server
      // jobs below are not held to it: the billing-grace texts are how such an organisation is told.
      const { data: accessOpen, error: accessErr } = await supabase.rpc("tenant_access_open", { _tenant_id: tenantId });
      if (accessErr) return json(500, { error: "entitlement_check_failed" });
      if (accessOpen !== true) return json(403, { error: "subscription_inactive" });
    } else {
      const bodyTenant = typeof body.tenant_id === "string" ? body.tenant_id : "";
      if (!/^[0-9a-f-]{36}$/i.test(bodyTenant)) return json(400, { error: "tenant_id_required" });
      const { data: t, error: tErr } = await supabase.from("tenants").select("id").eq("id", bodyTenant).maybeSingle();
      if (tErr) return json(500, { error: "tenant_lookup_failed" });
      if (!t) return json(404, { error: "tenant_not_found" });
      tenantId = bodyTenant;
    }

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

    // ── Suppression check (THIS tenant's opt-out list; a STOP is attributed to one tenant by
    //    twilio-sms-webhook → sms_record_opt_keyword_v2, so other tenants' opt-outs never block us) ──
    // Fail closed: if the opt-out list cannot be read, do not send.
    const { data: suppressed, error: suppressionErr } = await supabase
      .from("sms_suppression")
      .select("phone_number")
      .eq("tenant_id", tenantId)
      .in("phone_number", Array.from(new Set([to, rawTo])))
      .limit(1)
      .maybeSingle();
    if (suppressionErr) {
      console.error("send-sms: opt-out check failed — refusing to send", suppressionErr.message);
      return json(500, { error: "suppression_check_failed" });
    }
    if (suppressed) {
      return json(200, { success: false, skipped: true, reason: "suppressed" });
    }

    // ── Contact preference: a text to one of this tenant's clients who asked to be contacted another way
    //    (phone, email or written only) is not sent. Fail closed, like the opt-out check. ──
    const { data: withheldBy, error: preferenceErr } = await supabase.rpc("client_contact_withheld", {
      _tenant_id: tenantId,
      _channel: "sms",
      _address: to,
    });
    if (preferenceErr) {
      console.error("send-sms: contact preference check failed — refusing to send", preferenceErr.message);
      return json(500, { error: "contact_preference_check_failed" });
    }
    if (withheldBy) {
      return json(200, { success: false, skipped: true, reason: "contact_preference", preference: withheldBy });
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

    // TWILIO_FROM may be a number or an alphanumeric sender ID; send with it as configured, and record
    // the E.164 form (when it is a number) so inbound STOP/START to it can be attributed.
    const fromNumber = (Deno.env.get("TWILIO_FROM") ?? "").trim();
    const fromNumberE164 = /\d/.test(fromNumber) ? normalizeAuPhone(fromNumber) : fromNumber;
    if (!fromNumber) {
      console.error("send-sms: no from number (set TWILIO_FROM)");
      return json(500, { error: "not_configured" });
    }

    // ── Insert log row + send ────────────────────────────────────────
    const { data: smsLog, error: logError } = await supabase.from("sms_logs").insert({
      tenant_id: tenantId,
      phone_number: to,
      message,
      direction: "outbound",
      status: "sending",
      triggered_by,
      created_by: userId,
      idempotency_key: idempotencyKey,
      // Which number sent it: an inbound STOP/START to that number is attributed to the tenant that
      // most recently messaged the phone from it (sms_record_opt_keyword_v2).
      from_number: fromNumberE164,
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
        // Delivery receipts: twilio-sms-webhook verifies X-Twilio-Signature and moves the log row on
        // (sent → delivered / undelivered / failed).
        StatusCallback: statusCallbackUrl(smsLog.id),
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
      const twilioCode = Number((twilioData as { code?: number | string }).code ?? 0);
      // 21610: Twilio itself holds a STOP for this phone on the sending number (its own opt-out
      // handling, which is per number, not per tenant). Say so instead of a generic failure.
      const carrierOptOut = twilioCode === TWILIO_UNSUBSCRIBED_RECIPIENT;
      await supabase.from("sms_logs").update({
        status: "failed",
        error_message: carrierOptOut ? "recipient_opted_out_at_twilio (21610)" : scrubbed,
      }).eq("id", smsLog.id);
      console.error("send-sms: twilio error", response.status, twilioCode, scrubbed);
      if (carrierOptOut) {
        return json(409, { success: false, error: "recipient_opted_out_at_twilio", code: twilioCode });
      }
      return json(502, { success: false, error: "send_failed", code: (twilioData as { code?: string }).code });
    }

    // Twilio accepting the message is not delivery: record what Twilio reported (queued / accepted /
    // sent). The status callback records the real outcome later.
    // Only replaces our 'sending' placeholder: if a status callback already moved the row on (and
    // stored the SID), this must not drag it back to 'queued'.
    const acceptedStatus = String((twilioData as { status?: string }).status || "queued").toLowerCase();
    const { error: updErr } = await supabase.from("sms_logs").update({
      status: acceptedStatus,
      provider_sid: (twilioData as { sid?: string }).sid,
    }).eq("id", smsLog.id).eq("status", "sending");
    if (updErr) console.error("send-sms: could not record provider sid", updErr.message);

    return json(200, { success: true, status: acceptedStatus, sid: (twilioData as { sid?: string }).sid });
  } catch (error: unknown) {
    console.error("SMS send error:", error);
    return json(500, { success: false, error: "internal_error" });
  }
});

// Twilio → ProtectorCare webhook (deployed verify_jwt=false: Twilio sends no Supabase JWT).
//
// Every request must carry a valid X-Twilio-Signature (HMAC-SHA1 of the public URL + sorted form
// params with TWILIO_AUTH_TOKEN); anything else is 403. It handles two kinds of POST:
//   * Message status callbacks (send-sms sets StatusCallback to this URL): MessageSid + MessageStatus
//     → sms_apply_status_callback moves sms_logs forward (sent → delivered / undelivered / failed).
//   * Inbound messages (configure this URL as the Twilio number's "A message comes in" webhook):
//     STOP / UNSUBSCRIBE / … → sms_record_opt_keyword adds the sender to sms_suppression for every
//     tenant that has messaged them; START / UNSTOP lifts it. Other inbound text is acknowledged and
//     not stored (there is no inbound SMS inbox).
// Database errors answer 500 so Twilio retries the callback.
import { createClient } from "npm:@supabase/supabase-js@2";
import { serveWithSentry } from "../_shared/sentry-edge.ts";
import { classifyOptKeyword, normalizeAuPhone, verifyTwilioSignature } from "../_shared/twilio.ts";

const EMPTY_TWIML = '<?xml version="1.0" encoding="UTF-8"?><Response></Response>';

function publicUrl(req: Request): string {
  // Twilio signs the URL it called. Behind the Supabase gateway req.url is an internal address, so
  // rebuild the public one (override with TWILIO_WEBHOOK_PUBLIC_URL if a custom domain is used).
  const configured = Deno.env.get("TWILIO_WEBHOOK_PUBLIC_URL") ||
    `${Deno.env.get("SUPABASE_URL")}/functions/v1/twilio-sms-webhook`;
  const query = new URL(req.url).search;
  return configured + query;
}

serveWithSentry("twilio-sms-webhook", async (req) => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });

  const authToken = Deno.env.get("TWILIO_AUTH_TOKEN") ?? "";
  if (!authToken) {
    console.error("twilio-sms-webhook: TWILIO_AUTH_TOKEN not configured");
    return new Response("not configured", { status: 503 });
  }

  const raw = await req.text();
  const form = new URLSearchParams(raw);
  const params = Array.from(form.entries());
  const ok = await verifyTwilioSignature(authToken, publicUrl(req), params, req.headers.get("X-Twilio-Signature"));
  if (!ok) {
    console.warn("twilio-sms-webhook: signature verification failed");
    return new Response("invalid signature", { status: 403 });
  }

  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const messageStatus = form.get("MessageStatus") ?? form.get("SmsStatus") ?? "";
  const sid = form.get("MessageSid") ?? form.get("SmsSid") ?? "";
  const inboundBody = form.get("Body");

  // Inbound message (has a Body; status 'received').
  if (inboundBody !== null && messageStatus.toLowerCase() === "received") {
    const kind = classifyOptKeyword(inboundBody);
    if (kind) {
      const keyword = inboundBody.trim().toUpperCase().replace(/[^A-Z]/g, "");
      const { data, error } = await db.rpc("sms_record_opt_keyword", {
        p_from: normalizeAuPhone(form.get("From") ?? ""),
        p_keyword: keyword,
      });
      if (error) {
        console.error("twilio-sms-webhook: opt keyword not recorded", error.message);
        return new Response("error", { status: 500 });
      }
      console.log("twilio-sms-webhook: opt keyword", { kind, tenants: data });
    }
    return new Response(EMPTY_TWIML, { status: 200, headers: { "Content-Type": "text/xml" } });
  }

  // Status callback.
  if (sid && messageStatus) {
    // log_id is set by send-sms in the (signed) StatusCallback URL.
    const logId = new URL(req.url).searchParams.get("log_id");
    const { error } = await db.rpc("sms_apply_status_callback", {
      p_sid: sid,
      p_status: messageStatus,
      p_error_code: form.get("ErrorCode"),
      p_log_id: logId && /^[0-9a-f-]{36}$/i.test(logId) ? logId : null,
    });
    if (error) {
      console.error("twilio-sms-webhook: status not recorded", error.message);
      return new Response("error", { status: 500 });
    }
    return new Response(null, { status: 204 });
  }

  return new Response("unrecognised payload", { status: 400 });
});

// Amazon SES bounce / complaint feedback via SNS (deployed verify_jwt=false: SNS sends no JWT).
//
// Setup (AWS side): an SNS topic subscribed to this function's URL over HTTPS, and SES feedback
// (Bounce + Complaint notifications, or a configuration-set event destination) published to it. Set
// SES_SNS_TOPIC_ARN to that topic's ARN; messages from any other topic are refused.
//
// Every message's signature is verified against the SNS signing certificate (fetched only from
// https://sns.<region>.amazonaws.com/...pem). A SubscriptionConfirmation is confirmed by visiting its
// SubscribeURL. A Notification carrying a permanent bounce or a complaint adds each recipient to
// suppressed_emails, which send-transactional-email and process-email-queue both honour, and records a
// 'bounced' / 'complained' row in email_send_log attributed to the sending tenant (record_email_feedback,
// which also applies the per-tenant reputation guard). Database failures answer 500 so SNS retries.
import { createClient } from "npm:@supabase/supabase-js@2";
import { serveWithSentry } from "../_shared/sentry-edge.ts";
import {
  isValidSnsCertUrl, isValidSnsSubscribeUrl, parseSesFeedback, verifySnsSignature, type SnsMessage,
} from "../_shared/sns.ts";

const certCache = new Map<string, string>();

async function signingCert(url: string): Promise<string> {
  const hit = certCache.get(url);
  if (hit) return hit;
  const res = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`certificate fetch failed: HTTP ${res.status}`);
  const pem = await res.text();
  if (!pem.includes("BEGIN CERTIFICATE")) throw new Error("certificate fetch returned no PEM");
  certCache.set(url, pem);
  return pem;
}

const text = (status: number, body: string) => new Response(body, { status });

serveWithSentry("ses-sns-events", async (req) => {
  if (req.method !== "POST") return text(405, "Method not allowed");

  const topicArn = Deno.env.get("SES_SNS_TOPIC_ARN") ?? "";
  if (!topicArn) {
    console.error("ses-sns-events: SES_SNS_TOPIC_ARN not configured — refusing SNS traffic");
    return text(503, "not configured");
  }

  let msg: SnsMessage;
  try {
    msg = JSON.parse(await req.text()) as SnsMessage;
  } catch {
    return text(400, "invalid JSON");
  }
  if (!msg?.Type || !msg.Signature || !msg.SigningCertURL) return text(400, "not an SNS message");
  if (msg.TopicArn !== topicArn) {
    console.warn("ses-sns-events: message from unexpected topic", msg.TopicArn);
    return text(403, "unexpected topic");
  }
  if (!isValidSnsCertUrl(msg.SigningCertURL)) return text(403, "untrusted signing certificate URL");

  let valid = false;
  try {
    valid = await verifySnsSignature(msg, await signingCert(msg.SigningCertURL));
  } catch (e) {
    console.error("ses-sns-events: signature check failed", (e as Error).message);
    return text(500, "could not verify signature");
  }
  if (!valid) return text(403, "invalid signature");

  if (msg.Type === "SubscriptionConfirmation") {
    if (!msg.SubscribeURL || !isValidSnsSubscribeUrl(msg.SubscribeURL)) return text(400, "invalid SubscribeURL");
    const res = await fetch(msg.SubscribeURL, { redirect: "error", signal: AbortSignal.timeout(10_000) });
    if (!res.ok) {
      console.error("ses-sns-events: subscription confirmation failed", res.status);
      return text(502, "confirmation failed");
    }
    console.log("ses-sns-events: subscription confirmed", msg.TopicArn);
    return text(200, "confirmed");
  }
  if (msg.Type === "UnsubscribeConfirmation") {
    console.warn("ses-sns-events: topic unsubscribed this endpoint", msg.TopicArn);
    return text(200, "ok");
  }
  if (msg.Type !== "Notification") return text(400, "unsupported message type");

  const fb = parseSesFeedback(msg.Message);
  if (fb.kind === "other" || fb.suppress.length === 0) {
    // Deliveries, transient bounces etc.: nothing to suppress.
    return text(200, "ignored");
  }

  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const reason = fb.kind === "bounce" ? "bounce" : "complaint";
  const metadata = { source: "ses-sns", sns_message_id: msg.MessageId, ses_message_id: fb.sesMessageId, ...fb.detail };

  const { error: supErr } = await db.from("suppressed_emails").upsert(
    fb.suppress.map((email) => ({ email, reason, metadata })),
    // Update an existing row too: an address already on the list for a plain unsubscribe must be
    // re-marked as bounce/complaint, or auth mail (which ignores unsubscribes) keeps going to it.
    { onConflict: "email" },
  );
  if (supErr) {
    console.error("ses-sns-events: suppression write failed", supErr.message);
    return text(500, "suppression write failed");
  }
  // Feedback row, attributed to the sending tenant (by the SES MessageId stored when it was sent, else
  // the tenant_id message tag), deduplicated per message + recipient, and the tenant's 7-day bounce /
  // complaint rates re-evaluated — record_email_feedback pauses the tenant's sending domain when over
  // the limits (20261001030000). A failure here answers 500 so SNS redelivers; the suppression upsert
  // above is idempotent and the feedback row is deduplicated, so a retry does not double count.
  const { data: fbResult, error: logErr } = await db.rpc("record_email_feedback", {
    p_ses_message_id: fb.sesMessageId ?? msg.MessageId,
    p_kind: fb.kind,
    p_recipients: fb.suppress,
    p_metadata: metadata,
    p_tag_tenant: fb.tenantTag,
  });
  if (logErr) {
    console.error("ses-sns-events: feedback record failed (suppression recorded)", logErr.message);
    return text(500, "feedback record failed");
  }
  const evaluation = (fbResult as { evaluation?: { paused?: boolean; already?: boolean } } | null)?.evaluation;
  if (evaluation?.paused && !evaluation.already) {
    console.warn("ses-sns-events: tenant sending domain auto-paused", (fbResult as { tenant_id?: string }).tenant_id);
  }

  return text(200, `suppressed ${fb.suppress.length}`);
});

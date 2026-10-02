// Plan-manager invoice intake by email (Desktop design → Plan Manager → Invoice intake: "Invoices arrive
// by email"). Deployed verify_jwt=false: Amazon SNS sends no JWT; every message is signature-verified.
//
// AWS side (PRTCAS): an MX record for the inbound domain → SES; a receipt rule for that domain with an S3
// action (bucket PM_INBOUND_S3_BUCKET) whose SNS topic is PM_INBOUND_SNS_TOPIC_ARN (or an SNS action with
// the content inline, for messages under 150 KB); this function's URL subscribed to the topic over HTTPS.
// Then a platform admin turns it on with set_platform_inbound_email(domain, true) — until then every
// firm's workspace says email intake is off, and pm_email_intake_mailbox resolves nothing.
//
// Each firm has its own address (pm-xxxxxxxxxxxx@domain, pm_intake_mailbox). Every PDF/photo attachment
// becomes one intake row (source 'email', status 'received') for the firm's owners/admins to read, check
// and enter; the document is queued for malware scanning and can't be opened or read until it is clean.
// Messages SES marks as containing a virus are dropped. Database/storage failures answer 500 so SNS
// retries; a redelivered message is recognised by its Message-ID and filed once.
import { createClient } from "npm:@supabase/supabase-js@2";
import PostalMime from "npm:postal-mime@2.7.6";
import { AwsClient } from "npm:aws4fetch@1.0.20";
import { serveWithSentry } from "../_shared/sentry-edge.ts";
import { isValidSnsCertUrl, isValidSnsSubscribeUrl, verifySnsSignature, type SnsMessage } from "../_shared/sns.ts";
import { attachmentName, parseSesInbound, pickInvoiceAttachments, type SesInbound } from "../_shared/ses-inbound.ts";
import { DOMAIN_RE, inboundStatus } from "../_shared/pm-inbound-status.ts";

// The PRTCAS admin card's setup check (POST {action:"config_status", domain?} with the operator's JWT).
// SNS never sends this shape; it is answered before any SNS handling.
const cors = {
  "Access-Control-Allow-Origin": "*", // bearer-token auth
  "Vary": "Origin",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
async function configStatus(req: Request, body: { domain?: unknown }): Promise<Response> {
  const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
  const auth = req.headers.get("Authorization");
  if (!auth?.startsWith("Bearer ")) return json({ error: "unauthorised" }, 401);
  const userClient = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: auth } } });
  const { data: { user } } = await userClient.auth.getUser();
  if (!user) return json({ error: "unauthorised" }, 401);
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data: ok, error } = await admin.rpc("is_prtcas_operator", { _uid: user.id });
  if (error) return json({ error: "check_failed" }, 500);
  if (ok !== true) return json({ error: "not_authorised" }, 403);
  const domain = typeof body.domain === "string" ? body.domain.trim().toLowerCase() : "";
  if (domain && !DOMAIN_RE.test(domain)) return json({ error: "invalid_domain" }, 400);
  let mx: { records: string[] } | { error: string } | null = null;
  if (domain) {
    try {
      const recs = await Deno.resolveDns(domain, "MX");
      mx = { records: recs.map((r) => r.exchange) };
    } catch (e) {
      const name = (e as Error).name;
      mx = name === "NotFound" ? { records: [] } : { error: `MX lookup failed (${name || "error"})` };
    }
  }
  return json(inboundStatus((k) => Deno.env.get(k), domain || null, mx));
}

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

async function rawMessage(n: SesInbound): Promise<Uint8Array | null> {
  if (n.source.kind === "inline") {
    if (n.source.encoding === "BASE64") {
      const bin = atob(n.source.content);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    }
    return new TextEncoder().encode(n.source.content);
  }
  if (n.source.kind === "s3") {
    const expected = Deno.env.get("PM_INBOUND_S3_BUCKET");
    if (!expected || n.source.bucket !== expected) throw new Error(`unexpected S3 bucket ${n.source.bucket}`);
    const accessKeyId = Deno.env.get("SES_AWS_ACCESS_KEY_ID");
    const secretAccessKey = Deno.env.get("SES_AWS_SECRET_ACCESS_KEY");
    if (!accessKeyId || !secretAccessKey) throw new Error("AWS credentials not configured");
    const region = Deno.env.get("PM_INBOUND_S3_REGION") || Deno.env.get("SES_AWS_REGION") || "ap-southeast-2";
    const aws = new AwsClient({ accessKeyId, secretAccessKey, service: "s3", region });
    const key = n.source.key.split("/").map(encodeURIComponent).join("/");
    const res = await aws.fetch(`https://${n.source.bucket}.s3.${region}.amazonaws.com/${key}`, { signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw new Error(`S3 fetch failed: HTTP ${res.status}`);
    return new Uint8Array(await res.arrayBuffer());
  }
  return null;
}

serveWithSentry("pm-invoice-email-inbound", async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return text(405, "Method not allowed");
  let msg: SnsMessage;
  try { msg = JSON.parse(await req.text()) as SnsMessage; } catch { return text(400, "invalid JSON"); }
  if ((msg as unknown as { action?: unknown })?.action === "config_status") return configStatus(req, msg as unknown as { domain?: unknown });

  const topicArn = Deno.env.get("PM_INBOUND_SNS_TOPIC_ARN") ?? "";
  if (!topicArn) {
    console.error("pm-invoice-email-inbound: PM_INBOUND_SNS_TOPIC_ARN not configured — refusing SNS traffic");
    return text(503, "not configured");
  }
  if (!msg?.Type || !msg.Signature || !msg.SigningCertURL) return text(400, "not an SNS message");
  if (msg.TopicArn !== topicArn) return text(403, "unexpected topic");
  if (!isValidSnsCertUrl(msg.SigningCertURL)) return text(403, "untrusted signing certificate URL");
  let valid = false;
  try { valid = await verifySnsSignature(msg, await signingCert(msg.SigningCertURL)); } catch (e) {
    console.error("pm-invoice-email-inbound: signature check failed", (e as Error).message);
    return text(500, "could not verify signature");
  }
  if (!valid) return text(403, "invalid signature");

  if (msg.Type === "SubscriptionConfirmation") {
    if (!msg.SubscribeURL || !isValidSnsSubscribeUrl(msg.SubscribeURL)) return text(400, "invalid SubscribeURL");
    const res = await fetch(msg.SubscribeURL, { redirect: "error", signal: AbortSignal.timeout(10_000) });
    return res.ok ? text(200, "confirmed") : text(502, "confirmation failed");
  }
  if (msg.Type === "UnsubscribeConfirmation") return text(200, "ok");
  if (msg.Type !== "Notification") return text(400, "unsupported message type");

  const n = parseSesInbound(msg.Message);
  if (!n) return text(200, "ignored: not a received-mail notification");
  if (n.virusFailed) {
    console.warn("pm-invoice-email-inbound: dropped a message SES flagged as containing a virus", n.messageId);
    return text(200, "dropped: virus");
  }
  if (n.spamFailed) {
    console.warn("pm-invoice-email-inbound: dropped a message SES flagged as spam", n.messageId);
    return text(200, "dropped: spam");
  }
  const messageId = n.messageId || `sns:${msg.MessageId}`;

  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

  // Which firms (if any) this message is addressed to.
  const firms = new Map<string, string>();
  for (const r of n.recipients) {
    const { data, error } = await db.rpc("pm_email_intake_mailbox", { _recipient: r });
    if (error) { console.error("pm-invoice-email-inbound: mailbox lookup failed", error.message); return text(500, "lookup failed"); }
    for (const row of (data ?? []) as Array<{ entity_id: string; tenant_id: string }>) firms.set(row.entity_id, row.tenant_id);
  }
  if (firms.size === 0) return text(200, "ignored: no plan-manager mailbox for these recipients");

  let raw: Uint8Array | null;
  try { raw = await rawMessage(n); } catch (e) {
    console.error("pm-invoice-email-inbound: could not fetch the message", (e as Error).message);
    return text(500, "message fetch failed");
  }
  if (!raw) { console.error("pm-invoice-email-inbound: notification carried no content and no S3 action", messageId); return text(200, "ignored: no content"); }

  const email = await PostalMime.parse(raw);
  const atts = (email.attachments ?? []).map((a) => {
    const content = typeof a.content === "string" ? new TextEncoder().encode(a.content) : new Uint8Array(a.content as ArrayBuffer);
    return { filename: a.filename ?? null, mimeType: a.mimeType || "application/octet-stream", size: content.byteLength, content };
  });
  const picked = pickInvoiceAttachments(atts);
  const sender = n.sender ?? (email.from?.address ? email.from.address.toLowerCase() : null);
  const subject = n.subject ?? email.subject ?? null;

  let filed = 0;
  for (const entityId of firms.keys()) {
    // Redelivery: filed already → nothing to upload again.
    const { data: seen, error: seenErr } = await db.from("pm_invoice_intake").select("id").eq("entity_id", entityId).eq("email_message_id", messageId).limit(1);
    if (seenErr) { console.error("pm-invoice-email-inbound: dedupe check failed", seenErr.message); return text(500, "dedupe failed"); }
    if (seen && seen.length) continue;

    const files: Array<{ intake_id: string; path: string; mime: string; size: number; index: number }> = [];
    for (const i of picked) {
      const a = atts[i];
      const id = crypto.randomUUID();
      const path = `${entityId}/${id}/${attachmentName(a, i)}`;
      const { error: upErr } = await db.storage.from("pm-invoices").upload(path, a.content, { contentType: a.mimeType, upsert: false });
      if (upErr) {
        console.error("pm-invoice-email-inbound: upload failed", upErr.message);
        if (files.length) await db.storage.from("pm-invoices").remove(files.map((f) => f.path));
        return text(500, "upload failed");
      }
      files.push({ intake_id: id, path, mime: a.mimeType, size: a.size, index: i });
    }
    const { data: count, error } = await db.rpc("pm_record_email_intake", {
      _entity_id: entityId, _sender: sender, _subject: subject, _message_id: messageId, _files: files,
      // Only the envelope/From checked by SES counts — a From header parsed out of the body proves nothing.
      _sender_verified: n.senderVerified && !!n.sender,
    });
    if (error) {
      console.error("pm-invoice-email-inbound: filing failed", error.message);
      if (files.length) await db.storage.from("pm-invoices").remove(files.map((f) => f.path));
      return text(500, "filing failed");
    }
    filed += Number(count ?? 0);
  }
  return text(200, `filed ${filed}`);
});

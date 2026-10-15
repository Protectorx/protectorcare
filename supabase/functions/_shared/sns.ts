// Amazon SNS message verification + SES feedback parsing, for ses-sns-events. Pure (Web Crypto only)
// so vitest can exercise it with a locally generated certificate.
//
// Verification follows the SNS spec: the signing certificate must come from an sns.<region>.amazonaws.com
// HTTPS URL, the canonical "Key\nValue\n" string is built from the documented fields in order, and the
// signature is RSA PKCS#1 v1.5 with SHA1 (SignatureVersion 1) or SHA256 (SignatureVersion 2).

export interface SnsMessage {
  Type: string;
  MessageId: string;
  TopicArn: string;
  Message: string;
  Timestamp: string;
  SignatureVersion: string;
  Signature: string;
  SigningCertURL: string;
  Subject?: string;
  SubscribeURL?: string;
  Token?: string;
}

export function isValidSnsCertUrl(raw: string): boolean {
  let u: URL;
  try { u = new URL(raw); } catch { return false; }
  return u.protocol === "https:" &&
    /^sns\.[a-z0-9-]+\.amazonaws\.com(\.cn)?$/.test(u.hostname) &&
    u.pathname.endsWith(".pem") && !u.username && !u.password && (u.port === "" || u.port === "443");
}

export function isValidSnsSubscribeUrl(raw: string): boolean {
  let u: URL;
  try { u = new URL(raw); } catch { return false; }
  return u.protocol === "https:" && /^sns\.[a-z0-9-]+\.amazonaws\.com(\.cn)?$/.test(u.hostname) &&
    !u.username && !u.password;
}

/** The canonical string SNS signs for this message type, or null for an unknown type. */
export function snsStringToSign(m: SnsMessage): string | null {
  const keys = m.Type === "Notification"
    ? ["Message", "MessageId", "Subject", "Timestamp", "TopicArn", "Type"]
    : m.Type === "SubscriptionConfirmation" || m.Type === "UnsubscribeConfirmation"
    ? ["Message", "MessageId", "SubscribeURL", "Timestamp", "Token", "TopicArn", "Type"]
    : null;
  if (!keys) return null;
  let out = "";
  for (const k of keys) {
    const v = (m as unknown as Record<string, unknown>)[k];
    if (v === undefined || v === null) {
      if (k === "Subject") continue; // optional on notifications
      return null;
    }
    out += `${k}\n${String(v)}\n`;
  }
  return out;
}

export function pemToDer(pem: string): Uint8Array {
  const b64 = pem.replace(/-----BEGIN [^-]+-----/, "").replace(/-----END [^-]+-----/, "").replace(/\s+/g, "");
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

interface Tlv { tag: number; start: number; end: number; next: number }

function readTlv(buf: Uint8Array, offset: number): Tlv {
  if (offset + 2 > buf.length) throw new Error("DER: truncated");
  const tag = buf[offset];
  let len = buf[offset + 1];
  let hdr = 2;
  if (len & 0x80) {
    const n = len & 0x7f;
    if (n === 0 || n > 4) throw new Error("DER: unsupported length");
    len = 0;
    for (let i = 0; i < n; i++) len = len * 256 + buf[offset + 2 + i];
    hdr += n;
  }
  const start = offset + hdr;
  const end = start + len;
  if (end > buf.length) throw new Error("DER: length overflow");
  return { tag, start, end, next: end };
}

/** Extract the SubjectPublicKeyInfo (DER) from an X.509 certificate (DER). */
export function spkiFromCertificate(der: Uint8Array): Uint8Array {
  const cert = readTlv(der, 0);
  if (cert.tag !== 0x30) throw new Error("certificate is not a SEQUENCE");
  const tbs = readTlv(der, cert.start);
  if (tbs.tag !== 0x30) throw new Error("tbsCertificate is not a SEQUENCE");
  let p = tbs.start;
  let field = readTlv(der, p);
  if (field.tag === 0xa0) { p = field.next; field = readTlv(der, p); } // [0] version
  // serialNumber, signature, issuer, validity, subject
  for (let i = 0; i < 5; i++) { p = field.next; field = readTlv(der, p); }
  if (field.tag !== 0x30) throw new Error("subjectPublicKeyInfo is not a SEQUENCE");
  return der.slice(p, field.end);
}

function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Verify an SNS message against its signing certificate PEM. */
export async function verifySnsSignature(m: SnsMessage, certPem: string): Promise<boolean> {
  const toSign = snsStringToSign(m);
  if (!toSign) return false;
  const hash = m.SignatureVersion === "2" ? "SHA-256" : m.SignatureVersion === "1" ? "SHA-1" : null;
  if (!hash) return false;
  const spki = spkiFromCertificate(pemToDer(certPem));
  const key = await crypto.subtle.importKey("spki", spki, { name: "RSASSA-PKCS1-v1_5", hash }, false, ["verify"]);
  return await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64ToBytes(m.Signature), new TextEncoder().encode(toSign));
}

export interface SesFeedback {
  kind: "bounce" | "complaint" | "other";
  /** Addresses to add to the suppression list (permanent bounces and complaints only). */
  suppress: string[];
  sesMessageId: string | null;
  /** The tenant_id message tag (SES event publishing carries the tags we sent), when present. */
  tenantTag: string | null;
  detail: Record<string, unknown>;
}

/** Parse the SES event inside an SNS Notification (SES notifications or event publishing). */
export function parseSesFeedback(message: string): SesFeedback {
  let ev: Record<string, any>;
  try { ev = JSON.parse(message); } catch { return { kind: "other", suppress: [], sesMessageId: null, tenantTag: null, detail: {} }; }
  const type = String(ev.notificationType ?? ev.eventType ?? "");
  const sesMessageId = (ev.mail?.messageId as string) ?? null;
  const tagVals = ev.mail?.tags?.tenant_id;
  const tenantTag = Array.isArray(tagVals) && tagVals.length > 0 ? String(tagVals[0]) : null;
  const lower = (xs: Array<{ emailAddress?: string }> | undefined) =>
    Array.from(new Set((xs ?? []).map((r) => String(r.emailAddress ?? "").trim().toLowerCase()).filter(Boolean)));
  if (type === "Bounce") {
    const b = ev.bounce ?? {};
    const permanent = b.bounceType === "Permanent";
    return {
      kind: "bounce",
      suppress: permanent ? lower(b.bouncedRecipients) : [],
      sesMessageId,
      tenantTag,
      detail: { bounce_type: b.bounceType ?? null, bounce_sub_type: b.bounceSubType ?? null, feedback_id: b.feedbackId ?? null },
    };
  }
  if (type === "Complaint") {
    const c = ev.complaint ?? {};
    return {
      kind: "complaint",
      suppress: lower(c.complainedRecipients),
      sesMessageId,
      tenantTag,
      detail: { complaint_feedback_type: c.complaintFeedbackType ?? null, feedback_id: c.feedbackId ?? null },
    };
  }
  return { kind: "other", suppress: [], sesMessageId, tenantTag, detail: { type } };
}

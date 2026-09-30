// Amazon SES inbound mail (receipt rule → SNS notification). Pure helpers for pm-invoice-email-inbound,
// unit-tested in vitest: read the receipt notification, and choose which attachments are invoices.

export interface SesInbound {
  messageId: string;
  recipients: string[];
  /** Display sender: the From header's address when present, else the envelope sender. */
  sender: string | null;
  subject: string | null;
  spamFailed: boolean;
  virusFailed: boolean;
  /** The From domain passed DMARC. Anything else (FAIL, GRAY = no policy, PROCESSING_FAILED) can be spoofed,
   *  and the plan manager is told so before paying against the invoice. */
  senderVerified: boolean;
  /** Where the raw message is: inline (SNS action, ≤150 KB) or in S3 (S3 action + SNS topic). */
  source:
    | { kind: "inline"; content: string; encoding: "BASE64" | "UTF8" }
    | { kind: "s3"; bucket: string; key: string }
    | { kind: "none" };
}

const s = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
const addr = (v: string | null) => {
  if (!v) return null;
  const m = v.match(/<([^<>\s@]+@[^<>\s@]+)>/) ?? v.match(/([^\s<>"@]+@[^\s<>"@]+)/);
  return m ? m[1].toLowerCase() : null;
};

/** null = not an SES "Received" notification (e.g. a test message) — nothing to file. */
export function parseSesInbound(message: string): SesInbound | null {
  let m: Record<string, any>;
  try { m = JSON.parse(message); } catch { return null; }
  if (m?.notificationType !== "Received" || !m.mail || !m.receipt) return null;
  const mail = m.mail as Record<string, any>;
  const receipt = m.receipt as Record<string, any>;
  const headers = (mail.commonHeaders ?? {}) as Record<string, any>;
  const from = Array.isArray(headers.from) ? s(headers.from[0]) : null;
  const action = (receipt.action ?? {}) as Record<string, any>;
  let source: SesInbound["source"] = { kind: "none" };
  if (typeof m.content === "string" && m.content.length > 0) {
    source = { kind: "inline", content: m.content, encoding: action.encoding === "BASE64" ? "BASE64" : "UTF8" };
  } else if (action.type === "S3" && s(action.bucketName) && s(action.objectKey)) {
    source = { kind: "s3", bucket: action.bucketName, key: action.objectKey };
  }
  const recipients = (Array.isArray(receipt.recipients) ? receipt.recipients : Array.isArray(mail.destination) ? mail.destination : [])
    .map((r: unknown) => addr(s(r)))
    .filter((r: string | null): r is string => !!r);
  return {
    messageId: s(headers.messageId) ?? s(mail.messageId) ?? "",
    recipients: [...new Set<string>(recipients)],
    sender: addr(from) ?? addr(s(mail.source)),
    subject: s(headers.subject),
    spamFailed: receipt.spamVerdict?.status === "FAIL",
    virusFailed: receipt.virusVerdict?.status === "FAIL",
    senderVerified: receipt.dmarcVerdict?.status === "PASS",
    source,
  };
}

export interface MailAttachment { filename: string | null; mimeType: string; size: number }

const OK_TYPES: Record<string, string> = {
  "application/pdf": "pdf", "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp",
};
export const MAX_ATTACHMENT_BYTES = 15 * 1024 * 1024;
export const MAX_ATTACHMENTS = 5;

/** Indexes of the attachments to file as invoices: PDFs and photos up to 15 MB, at most five. */
export function pickInvoiceAttachments(atts: MailAttachment[]): number[] {
  const out: number[] = [];
  atts.forEach((a, i) => {
    const type = (a.mimeType || "").toLowerCase().split(";")[0].trim();
    const byExt = (a.filename ?? "").toLowerCase().match(/\.(pdf|jpe?g|png|webp)$/);
    if ((OK_TYPES[type] || (type === "application/octet-stream" && byExt)) && a.size > 0 && a.size <= MAX_ATTACHMENT_BYTES) out.push(i);
  });
  return out.slice(0, MAX_ATTACHMENTS);
}

/** Storage-safe file name that keeps a readable stem and the right extension. */
export function attachmentName(a: MailAttachment, i: number): string {
  const type = (a.mimeType || "").toLowerCase().split(";")[0].trim();
  const base = (a.filename ?? `attachment-${i + 1}`).replace(/[^\w.-]+/g, "_").replace(/^\.+/, "").slice(-100) || `attachment-${i + 1}`;
  const ext = OK_TYPES[type];
  return ext && !base.toLowerCase().endsWith(`.${ext}`) && !(ext === "jpg" && /\.jpe?g$/i.test(base)) ? `${base}.${ext}` : base;
}

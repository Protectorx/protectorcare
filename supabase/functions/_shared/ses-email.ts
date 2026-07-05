// AWS SES v2 email transport for ProtectorCare — SigV4-signed via aws4fetch,
// region-pinned to ap-southeast-2 (Sydney) so care-data email stays in Australia.
// Replaces the Lovable email gateway. Throws SesError with a `.status` property so
// process-email-queue's existing 429 (throttle) / 4xx handling keeps working.
import { AwsClient } from "npm:aws4fetch@1.0.20";

export interface SesEmailInput {
  to: string;
  from: string; // "Display Name <addr@verified-domain>"
  subject: string;
  html?: string;
  text?: string;
  replyTo?: string;
  headers?: Record<string, string>; // e.g. List-Unsubscribe
  configurationSet?: string;
}

export interface SesSendResult {
  messageId: string;
}

export class SesError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "SesError";
    this.status = status;
  }
}

export function sesRegion(): string {
  return Deno.env.get("SES_AWS_REGION") || "ap-southeast-2";
}

export function sesConfigured(): boolean {
  return !!(Deno.env.get("SES_AWS_ACCESS_KEY_ID") && Deno.env.get("SES_AWS_SECRET_ACCESS_KEY"));
}

let _client: AwsClient | null = null;
function client(): AwsClient {
  if (_client) return _client;
  const accessKeyId = Deno.env.get("SES_AWS_ACCESS_KEY_ID");
  const secretAccessKey = Deno.env.get("SES_AWS_SECRET_ACCESS_KEY");
  if (!accessKeyId || !secretAccessKey) throw new SesError("SES credentials not configured", 500);
  _client = new AwsClient({ accessKeyId, secretAccessKey, service: "ses", region: sesRegion() });
  return _client;
}

export async function sendSesEmail(input: SesEmailInput): Promise<SesSendResult> {
  const region = sesRegion();
  const url = `https://email.${region}.amazonaws.com/v2/email/outbound-emails`;

  const bodyBlock: Record<string, unknown> = {};
  if (input.html) bodyBlock.Html = { Data: input.html, Charset: "UTF-8" };
  if (input.text) bodyBlock.Text = { Data: input.text, Charset: "UTF-8" };

  const simple: Record<string, unknown> = {
    Subject: { Data: input.subject, Charset: "UTF-8" },
    Body: bodyBlock,
  };
  // SES v2 supports custom headers on Simple content (e.g. List-Unsubscribe).
  if (input.headers && Object.keys(input.headers).length > 0) {
    simple.Headers = Object.entries(input.headers).map(([Name, Value]) => ({ Name, Value }));
  }

  const payload: Record<string, unknown> = {
    FromEmailAddress: input.from,
    Destination: { ToAddresses: [input.to] },
    Content: { Simple: simple },
  };
  if (input.replyTo) payload.ReplyToAddresses = [input.replyTo];
  if (input.configurationSet) payload.ConfigurationSetName = input.configurationSet;

  let res: Response;
  try {
    res = await client().fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  } catch (e) {
    // Network/transport failure — transient, let the queue retry.
    throw new SesError(`SES request failed: ${e instanceof Error ? e.message : String(e)}`, 503);
  }

  if (res.ok) {
    const data = await res.json().catch(() => ({} as Record<string, unknown>));
    return { messageId: (data as { MessageId?: string }).MessageId || "" };
  }

  const errText = await res.text().catch(() => "");
  let status = res.status;
  // SES signals throttling as HTTP 429, or 400 with a Throttling/TooManyRequests __type.
  if (status === 400 && /throttl|TooManyRequests/i.test(errText)) status = 429;
  throw new SesError(`SES send failed (${res.status}): ${errText.slice(0, 500)}`, status);
}

// Self-contained deploy (no ../_shared imports) so this deploys as a single file via
// the Supabase API. AWS SES v2 transport (region-pinned ap-southeast-2) is inlined below
// — it mirrors _shared/ses-email.ts; keep them in sync if that file changes.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { AwsClient } from "https://esm.sh/aws4fetch@1.0.20";

class SesError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "SesError";
    this.status = status;
  }
}
function sesRegion(): string {
  return Deno.env.get("SES_AWS_REGION") || "ap-southeast-2";
}
function sesConfigured(): boolean {
  return !!(Deno.env.get("SES_AWS_ACCESS_KEY_ID") && Deno.env.get("SES_AWS_SECRET_ACCESS_KEY"));
}
let _sesClient: AwsClient | null = null;
function sesClient(): AwsClient {
  if (_sesClient) return _sesClient;
  const accessKeyId = Deno.env.get("SES_AWS_ACCESS_KEY_ID");
  const secretAccessKey = Deno.env.get("SES_AWS_SECRET_ACCESS_KEY");
  if (!accessKeyId || !secretAccessKey) throw new SesError("SES credentials not configured", 500);
  _sesClient = new AwsClient({ accessKeyId, secretAccessKey, service: "ses", region: sesRegion() });
  return _sesClient;
}
async function sendSesEmail(input: {
  to: string; from: string; subject: string; html?: string; text?: string;
  replyTo?: string; headers?: Record<string, string>; configurationSet?: string;
  tags?: Record<string, string>;
}): Promise<{ messageId: string }> {
  const region = sesRegion();
  const url = `https://email.${region}.amazonaws.com/v2/email/outbound-emails`;
  const bodyBlock: Record<string, unknown> = {};
  if (input.html) bodyBlock.Html = { Data: input.html, Charset: "UTF-8" };
  if (input.text) bodyBlock.Text = { Data: input.text, Charset: "UTF-8" };
  const simple: Record<string, unknown> = { Subject: { Data: input.subject, Charset: "UTF-8" }, Body: bodyBlock };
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
  // Message tags travel with SES event publishing (bounce / complaint via the configuration set's SNS
  // destination), so ses-sns-events can attribute feedback to the tenant.
  if (input.tags && Object.keys(input.tags).length > 0) {
    payload.EmailTags = Object.entries(input.tags).map(([Name, Value]) => ({ Name, Value }));
  }
  let res: Response;
  try {
    res = await sesClient().fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  } catch (e) {
    throw new SesError(`SES request failed: ${e instanceof Error ? e.message : String(e)}`, 503);
  }
  if (res.ok) {
    const data = await res.json().catch(() => ({} as Record<string, unknown>));
    return { messageId: (data as { MessageId?: string }).MessageId || "" };
  }
  const errText = await res.text().catch(() => "");
  let status = res.status;
  if (status === 400 && /throttl|TooManyRequests/i.test(errText)) status = 429;
  throw new SesError(`SES send failed (${res.status}): ${errText.slice(0, 500)}`, status);
}

// Tenant sending domains (20261001030000). resolve_email_sender() decides, at send time, whether a
// message carrying a tenant_id goes from the tenant's verified domain, from the platform sender, or is
// HELD (CRM mail of a paused tenant). formatFromHeader mirrors _shared/email-domain.ts — keep in sync.
const PLATFORM_LABEL_RE = /^(billing_grace_|trial-ending$)/
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
function utf8Base64(s: string): string {
  const bytes = new TextEncoder().encode(s)
  let bin = ''
  for (const b of bytes) bin += String.fromCharCode(b)
  return btoa(bin)
}
function formatFromHeader(name: string | null | undefined, address: string): string {
  const clean = String(name ?? '').replace(/[\r\n<>]/g, ' ').replace(/\s+/g, ' ').trim()
  if (!clean) return address
  if (/^[\x20-\x7e]*$/.test(clean)) return `"${clean.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}" <${address}>`
  return `=?UTF-8?B?${utf8Base64(clean)}?= <${address}>`
}
// Platform-sender guard (mirrors platformFromHeader in _shared/email-domain.ts — keep in sync). SES
// will send from ANY identity verified in the account, including every tenant's domain, so a From
// that is not the platform's own domain is only ever used when resolve_email_sender chose the
// tenant's verified domain for that same tenant. Otherwise the address is replaced with the
// platform sender (display name kept), so no producer bug can send as another organisation.
const PLATFORM_SENDER_ADDRESS = 'noreply@notify.prtcas.com.au'
const PLATFORM_FROM_DOMAINS = ['prtcas.com.au', 'protectorcare.com.au']
function platformFromHeader(from: unknown): { from: string; rewritten: boolean } {
  const raw = String(from ?? '').trim()
  const m = raw.match(/<([^<>\s@]+@[^<>\s@]+)>$/) ?? raw.match(/^([^<>\s@"]+@[^<>\s@"]+)$/)
  const domain = m ? m[1].split('@')[1].toLowerCase() : ''
  if (domain && PLATFORM_FROM_DOMAINS.some((p) => domain === p || domain.endsWith(`.${p}`))) {
    return { from: raw, rewritten: false }
  }
  const name = raw.includes('<') ? raw.slice(0, raw.lastIndexOf('<')).trim().replace(/^"(.*)"$/, '$1').replace(/\\(.)/g, '$1') : ''
  return { from: formatFromHeader(name, PLATFORM_SENDER_ADDRESS), rewritten: true }
}
interface ResolvedSender {
  mode: 'tenant' | 'platform' | 'hold'
  reason: string
  domain_id?: string
  from_name?: string
  from_address?: string
  reply_to?: string | null
  configuration_set?: string | null
}

const MAX_RETRIES = 5
const DEFAULT_BATCH_SIZE = 10
const DEFAULT_SEND_DELAY_MS = 200
const DEFAULT_AUTH_TTL_MINUTES = 15
const DEFAULT_TRANSACTIONAL_TTL_MINUTES = 60

// Check if an error is a rate-limit (429) response.
// Uses EmailAPIError.status when available (email-js >=0.x with structured errors),
// falls back to parsing the error message for older versions.
function isRateLimited(error: unknown): boolean {
  if (error && typeof error === 'object' && 'status' in error) {
    return (error as { status: number }).status === 429
  }
  return error instanceof Error && error.message.includes('429')
}

// Check if an error is a forbidden (403) response, which means emails are
// disabled for this project. Retrying won't help — move straight to DLQ.
function isForbidden(error: unknown): boolean {
  if (error && typeof error === 'object' && 'status' in error) {
    return (error as { status: number }).status === 403
  }
  return error instanceof Error && error.message.includes('403')
}

// Extract Retry-After seconds from a structured EmailAPIError, or default to 60s.
function getRetryAfterSeconds(error: unknown): number {
  if (error && typeof error === 'object' && 'retryAfterSeconds' in error) {
    return (error as { retryAfterSeconds: number | null }).retryAfterSeconds ?? 60
  }
  return 60
}

function parseJwtClaims(token: string): Record<string, unknown> | null {
  const parts = token.split('.')
  if (parts.length < 2) {
    return null
  }

  try {
    const payload = parts[1]
      .replaceAll('-', '+')
      .replaceAll('_', '/')
      .padEnd(Math.ceil(parts[1].length / 4) * 4, '=')

    return JSON.parse(atob(payload)) as Record<string, unknown>
  } catch {
    return null
  }
}

// One unsubscribe token per address (the same table send-transactional-email uses). Producers that
// enqueue directly (family access, payslips, reminders, reports, usign…) never minted one, so their
// mail went out without List-Unsubscribe. Returns null when no token can be obtained.
async function unsubscribeTokenFor(
  supabase: ReturnType<typeof createClient>,
  email: string,
): Promise<string | null> {
  const normalized = email.toLowerCase()
  const { data: existing, error } = await supabase
    .from('email_unsubscribe_tokens')
    .select('token, used_at')
    .eq('email', normalized)
    .maybeSingle()
  if (error) return null
  if (existing) return existing.used_at ? null : (existing.token as string)
  const bytes = new Uint8Array(32)
  crypto.getRandomValues(bytes)
  const token = Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('')
  const { error: upErr } = await supabase
    .from('email_unsubscribe_tokens')
    .upsert({ token, email: normalized }, { onConflict: 'email', ignoreDuplicates: true })
  if (upErr) return null
  const { data: stored } = await supabase
    .from('email_unsubscribe_tokens')
    .select('token')
    .eq('email', normalized)
    .maybeSingle()
  return (stored?.token as string) ?? null
}

// A dropped duplicate is recorded, so the message's status reads 'duplicate' instead of staying
// 'pending' forever (the Resend UI shows the latest row per message_id).
async function logDuplicate(
  supabase: ReturnType<typeof createClient>,
  queue: string,
  payload: Record<string, unknown>,
  reason: string,
): Promise<void> {
  if (!payload.message_id) return
  const { error } = await supabase.from('email_send_log').insert({
    message_id: payload.message_id,
    template_name: (payload.label || queue) as string,
    recipient_email: payload.to,
    status: 'duplicate',
    error_message: reason,
  })
  if (error) console.error('Could not log duplicate', { queue, error })
}

// Move a message to the dead letter queue and log the reason.
async function moveToDlq(
  supabase: ReturnType<typeof createClient>,
  queue: string,
  msg: { msg_id: number; message: Record<string, unknown> },
  reason: string
): Promise<void> {
  const payload = msg.message
  await supabase.from('email_send_log').insert({
    message_id: payload.message_id,
    template_name: (payload.label || queue) as string,
    recipient_email: payload.to,
    status: 'dlq',
    error_message: reason,
  })
  const { error } = await supabase.rpc('move_to_dlq', {
    source_queue: queue,
    dlq_name: `${queue}_dlq`,
    message_id: msg.msg_id,
    payload,
  })
  if (error) {
    console.error('Failed to move message to DLQ', { queue, msg_id: msg.msg_id, reason, error })
  }
}

Deno.serve(async (req) => {
  const supabaseUrl = Deno.env.get('SUPABASE_URL')
  const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')

  if (!supabaseUrl || !supabaseServiceKey) {
    console.error('Missing required Supabase environment variables')
    return new Response(
      JSON.stringify({ error: 'Server configuration error' }),
      { status: 500, headers: { 'Content-Type': 'application/json' } }
    )
  }

  const authHeader = req.headers.get('Authorization')
  if (!authHeader?.startsWith('Bearer ')) {
    return new Response(
      JSON.stringify({ error: 'Unauthorized' }),
      { status: 401, headers: { 'Content-Type': 'application/json' } }
    )
  }

  // Authorize the caller as service_role.
  //
  // verify_jwt=true (see deploy config) means the Supabase gateway has ALREADY
  // cryptographically verified this JWT's signature for our project before the function
  // runs. So decoding the (already-verified) claims and requiring role=service_role is
  // sufficient AND forgery-proof — and, unlike an exact-string match against the injected
  // SUPABASE_SERVICE_ROLE_KEY, it is robust to the pg_cron caller and the runtime env
  // holding two DIFFERENT-but-both-valid service_role tokens (legacy JWT vs new key),
  // which is exactly what caused this function's 403s. An exact match of the injected key
  // is also accepted as a fallback.
  //
  // SECURITY: this relies on verify_jwt=true. If that is ever disabled, restore a
  // signature-verifying check — parseJwtClaims only DECODES, it does not verify.
  const token = authHeader.slice('Bearer '.length).trim()
  const claims = parseJwtClaims(token)
  const isServiceRole = claims?.role === 'service_role'
  const exactMatch = token.length > 0 && token === supabaseServiceKey
  if (!isServiceRole && !exactMatch) {
    return new Response(
      JSON.stringify({ error: 'Forbidden' }),
      { status: 403, headers: { 'Content-Type': 'application/json' } }
    )
  }

  // SES not configured yet (pre-launch / missing secrets). A cron worker with no
  // email transport should no-op quietly, not 500 on every run and spam logs/Sentry.
  // Set SES_AWS_ACCESS_KEY_ID + SES_AWS_SECRET_ACCESS_KEY to enable outbound email.
  if (!sesConfigured()) {
    console.warn('SES not configured — skipping email queue drain (no-op). Set SES_AWS_ACCESS_KEY_ID / SES_AWS_SECRET_ACCESS_KEY to enable outbound email.')
    return new Response(
      JSON.stringify({ skipped: true, reason: 'ses_not_configured' }),
      { headers: { 'Content-Type': 'application/json' } }
    )
  }

  const supabase = createClient(supabaseUrl, supabaseServiceKey)

  // 1. Check rate-limit cooldown and read queue config
  const { data: state } = await supabase
    .from('email_send_state')
    .select('retry_after_until, batch_size, send_delay_ms, auth_email_ttl_minutes, transactional_email_ttl_minutes')
    .single()

  if (state?.retry_after_until && new Date(state.retry_after_until) > new Date()) {
    return new Response(
      JSON.stringify({ skipped: true, reason: 'rate_limited' }),
      { headers: { 'Content-Type': 'application/json' } }
    )
  }

  const batchSize = state?.batch_size ?? DEFAULT_BATCH_SIZE
  const sendDelayMs = state?.send_delay_ms ?? DEFAULT_SEND_DELAY_MS
  const ttlMinutes: Record<string, number> = {
    auth_emails: state?.auth_email_ttl_minutes ?? DEFAULT_AUTH_TTL_MINUTES,
    transactional_emails: state?.transactional_email_ttl_minutes ?? DEFAULT_TRANSACTIONAL_TTL_MINUTES,
  }

  let totalProcessed = 0

  // 2. Process auth_emails first (priority), then transactional_emails
  for (const queue of ['auth_emails', 'transactional_emails']) {
    const { data: messages, error: readError } = await supabase.rpc('read_email_batch', {
      queue_name: queue,
      batch_size: batchSize,
      vt: 30,
    })

    if (readError) {
      console.error('Failed to read email batch', { queue, error: readError })
      continue
    }

    if (!messages?.length) continue

    // Retry budget is based on real send failures, not pgmq read_ct.
    // read_ct increments for every message in a claimed batch, including
    // messages not attempted when a 429 stops processing early.
    const messageIds = Array.from(
      new Set(
        messages
          .map((msg) =>
            msg?.message?.message_id && typeof msg.message.message_id === 'string'
              ? msg.message.message_id
              : null
          )
          .filter((id): id is string => Boolean(id))
      )
    )
    const failedAttemptsByMessageId = new Map<string, number>()
    if (messageIds.length > 0) {
      const { data: failedRows, error: failedRowsError } = await supabase
        .from('email_send_log')
        .select('message_id')
        .in('message_id', messageIds)
        .eq('status', 'failed')

      if (failedRowsError) {
        console.error('Failed to load failed-attempt counters', {
          queue,
          error: failedRowsError,
        })
      } else {
        for (const row of failedRows ?? []) {
          const messageId = row?.message_id
          if (typeof messageId !== 'string' || !messageId) continue
          failedAttemptsByMessageId.set(
            messageId,
            (failedAttemptsByMessageId.get(messageId) ?? 0) + 1
          )
        }
      }
    }

    for (let i = 0; i < messages.length; i++) {
      const msg = messages[i]
      const payload = msg.message
      const failedAttempts =
        payload?.message_id && typeof payload.message_id === 'string'
          ? (failedAttemptsByMessageId.get(payload.message_id) ?? 0)
          : msg.read_ct ?? 0

      // Drop expired messages (TTL exceeded).
      // Prefer payload.queued_at when present; fall back to PGMQ's enqueued_at
      // which is always set by the queue.
      const queuedAt = payload.queued_at ?? msg.enqueued_at
      if (queuedAt) {
        const ageMs = Date.now() - new Date(queuedAt).getTime()
        const maxAgeMs = ttlMinutes[queue] * 60 * 1000
        if (ageMs > maxAgeMs) {
          console.warn('Email expired (TTL exceeded)', {
            queue,
            msg_id: msg.msg_id,
            queued_at: queuedAt,
            ttl_minutes: ttlMinutes[queue],
          })
          await moveToDlq(supabase, queue, msg, `TTL exceeded (${ttlMinutes[queue]} minutes)`)
          continue
        }
      }

      // Move to DLQ if max failed send attempts reached.
      if (failedAttempts >= MAX_RETRIES) {
        await moveToDlq(supabase, queue, msg, `Max retries (${MAX_RETRIES}) exceeded (attempted ${failedAttempts} times)`)
        continue
      }

      // Guard: skip if another worker already sent this message (VT expired race)
      if (payload.message_id) {
        const { data: alreadySent } = await supabase
          .from('email_send_log')
          .select('id')
          .eq('message_id', payload.message_id)
          .eq('status', 'sent')
          .maybeSingle()

        if (alreadySent) {
          console.warn('Skipping duplicate send (already sent)', {
            queue,
            msg_id: msg.msg_id,
            message_id: payload.message_id,
          })
          const { error: dupDelError } = await supabase.rpc('delete_email', {
            queue_name: queue,
            message_id: msg.msg_id,
          })
          if (dupDelError) {
            console.error('Failed to delete duplicate message from queue', { queue, msg_id: msg.msg_id, error: dupDelError })
          }
          continue
        }
      }

      const idempotencyKey = typeof payload.idempotency_key === 'string' && payload.idempotency_key
        ? payload.idempotency_key
        : null

      // Guard: the same logical email (idempotency key) was already delivered under another
      // message_id — a Stripe/webhook retry or a repeated click that enqueued twice.
      if (idempotencyKey) {
        const { data: keySent, error: keyErr } = await supabase
          .from('email_send_log')
          .select('id')
          .eq('idempotency_key', idempotencyKey)
          .eq('status', 'sent')
          .limit(1)
          .maybeSingle()
        if (keyErr) {
          console.error('Idempotency check failed — leaving message queued', { queue, msg_id: msg.msg_id, error: keyErr })
          continue
        }
        if (keySent) {
          await logDuplicate(supabase, queue, payload, 'an email with this idempotency key was already sent')
          console.warn('Skipping duplicate send (idempotency key already sent)', { queue, msg_id: msg.msg_id })
          const { error: dupDelError } = await supabase.rpc('delete_email', { queue_name: queue, message_id: msg.msg_id })
          if (dupDelError) console.error('Failed to delete duplicate message from queue', { queue, msg_id: msg.msg_id, error: dupDelError })
          continue
        }
      }

      // Suppression list, for EVERY producer (only send-transactional-email used to check it).
      // Auth mail (password reset, sign-up) ignores plain unsubscribes but not bounces/complaints.
      const recipient = String(payload.to ?? '').toLowerCase()
      const { data: suppressedRow, error: suppressionError } = await supabase
        .from('suppressed_emails')
        .select('reason')
        .eq('email', recipient)
        .maybeSingle()
      if (suppressionError) {
        console.error('Suppression check failed — leaving message queued', { queue, msg_id: msg.msg_id, error: suppressionError })
        continue
      }
      if (suppressedRow && (queue !== 'auth_emails' || suppressedRow.reason !== 'unsubscribe')) {
        await supabase.from('email_send_log').insert({
          message_id: payload.message_id,
          template_name: payload.label || queue,
          recipient_email: payload.to,
          status: 'suppressed',
          error_message: `recipient suppressed (${suppressedRow.reason})`,
          idempotency_key: idempotencyKey,
        })
        const { error: supDelError } = await supabase.rpc('delete_email', { queue_name: queue, message_id: msg.msg_id })
        if (supDelError) console.error('Failed to delete suppressed message from queue', { queue, msg_id: msg.msg_id, error: supDelError })
        continue
      }

      // Sender for tenant-originated mail (auth mail always stays on the platform sender).
      const tenantId = typeof payload.tenant_id === 'string' && UUID_RE.test(payload.tenant_id) ? payload.tenant_id : null
      let fromHeader = payload.from as string
      let replyTo = typeof payload.reply_to === 'string' && payload.reply_to ? payload.reply_to : undefined
      let configurationSet = Deno.env.get('SES_CONFIGURATION_SET') || undefined
      let senderKind: 'tenant' | 'platform' = 'platform'
      // Platform notices that carry a tenant_id only for bookkeeping (billing-grace reminders about the
      // tenant's ProtectorCare subscription) stay on the platform sender.
      const category = typeof payload.email_category === 'string'
        ? payload.email_category
        : (typeof payload.label === 'string' && PLATFORM_LABEL_RE.test(payload.label) ? 'platform' : 'transactional')
      if (tenantId && queue !== 'auth_emails') {
        const { data: senderData, error: senderErr } = await supabase.rpc('resolve_email_sender', {
          p_tenant_id: tenantId,
          p_category: category,
        })
        if (senderErr || !senderData) {
          // Never guess the sender: leave it queued (it becomes visible again and is retried).
          console.error('Sender lookup failed — leaving message queued', { queue, msg_id: msg.msg_id, error: senderErr })
          continue
        }
        const sender = senderData as ResolvedSender
        if (sender.mode === 'hold') {
          const { error: holdErr } = await supabase.rpc('hold_tenant_email', {
            p_tenant_id: tenantId, p_queue: queue, p_payload: payload, p_domain_id: sender.domain_id ?? null,
          })
          if (holdErr) {
            console.error('Could not hold message for paused domain — leaving it queued', { queue, msg_id: msg.msg_id, error: holdErr })
            continue
          }
          const { error: holdDelErr } = await supabase.rpc('delete_email', { queue_name: queue, message_id: msg.msg_id })
          if (holdDelErr) console.error('Failed to delete held message from queue', { queue, msg_id: msg.msg_id, error: holdDelErr })
          continue
        }
        if (sender.mode === 'tenant' && sender.from_address) {
          fromHeader = formatFromHeader(sender.from_name, sender.from_address)
          if (sender.configuration_set) configurationSet = sender.configuration_set
          senderKind = 'tenant'
        }
        if (!replyTo && sender.reply_to) replyTo = sender.reply_to
      }
      if (senderKind === 'platform') {
        const guarded = platformFromHeader(fromHeader)
        if (guarded.rewritten) {
          console.warn('From address is not on the platform domain — sending from the platform sender', { queue, msg_id: msg.msg_id, from: fromHeader })
          fromHeader = guarded.from
        }
      }

      try {
        // RFC 8058 one-click unsubscribe headers, handled by handle-email-unsubscribe. Non-auth mail
        // from producers that did not mint a token gets one here.
        const unsubHeaders: Record<string, string> = {}
        if (!payload.unsubscribe_token && queue !== 'auth_emails' && recipient) {
          payload.unsubscribe_token = await unsubscribeTokenFor(supabase, recipient)
          if (!payload.unsubscribe_token) {
            console.warn('No unsubscribe token available; sending without List-Unsubscribe', { queue, msg_id: msg.msg_id })
          }
        }
        if (payload.unsubscribe_token) {
          const unsubUrl = `${supabaseUrl}/functions/v1/handle-email-unsubscribe?token=${payload.unsubscribe_token}`
          unsubHeaders['List-Unsubscribe'] = `<${unsubUrl}>`
          unsubHeaders['List-Unsubscribe-Post'] = 'List-Unsubscribe=One-Click'
        }

        const sent = await sendSesEmail({
          to: payload.to,
          from: fromHeader,
          subject: payload.subject,
          html: payload.html,
          text: payload.text,
          replyTo,
          headers: unsubHeaders,
          configurationSet,
          tags: tenantId ? { tenant_id: tenantId } : undefined,
        })

        // Log success — with the idempotency key, so send-transactional-email's dedupe and the
        // guard above can recognise a repeat of this email — and with the tenant + SES MessageId so a
        // later bounce / complaint is attributed to the tenant (reputation guard).
        const { error: sentLogError } = await supabase.from('email_send_log').insert({
          message_id: payload.message_id,
          template_name: payload.label || queue,
          recipient_email: payload.to,
          status: 'sent',
          idempotency_key: idempotencyKey,
          tenant_id: tenantId,
          provider_message_id: sent.messageId || null,
          sender_kind: senderKind,
        })
        if (sentLogError) {
          console.error('Sent email but could not log it', { queue, msg_id: msg.msg_id, error: sentLogError })
        }

        // Delete from queue
        const { error: delError } = await supabase.rpc('delete_email', {
          queue_name: queue,
          message_id: msg.msg_id,
        })
        if (delError) {
          console.error('Failed to delete sent message from queue', { queue, msg_id: msg.msg_id, error: delError })
        }
        totalProcessed++
      } catch (error) {
        const errorMsg = error instanceof Error ? error.message : String(error)
        console.error('Email send failed', {
          queue,
          msg_id: msg.msg_id,
          read_ct: msg.read_ct,
          failed_attempts: failedAttempts,
          error: errorMsg,
        })

        if (isRateLimited(error)) {
          await supabase.from('email_send_log').insert({
            message_id: payload.message_id,
            template_name: payload.label || queue,
            recipient_email: payload.to,
            status: 'rate_limited',
            error_message: errorMsg.slice(0, 1000),
          })

          const retryAfterSecs = getRetryAfterSeconds(error)
          await supabase
            .from('email_send_state')
            .update({
              retry_after_until: new Date(
                Date.now() + retryAfterSecs * 1000
              ).toISOString(),
              updated_at: new Date().toISOString(),
            })
            .eq('id', 1)

          // Stop processing — remaining messages stay in queue (VT expires, retried next cycle)
          return new Response(
            JSON.stringify({ processed: totalProcessed, stopped: 'rate_limited' }),
            { headers: { 'Content-Type': 'application/json' } }
          )
        }

        // 403 means emails are disabled for this project — retrying won't help.
        // Move straight to DLQ and stop processing the rest of the batch.
        if (isForbidden(error)) {
          await moveToDlq(supabase, queue, msg, 'Emails disabled for this project')
          return new Response(
            JSON.stringify({ processed: totalProcessed, stopped: 'emails_disabled' }),
            { headers: { 'Content-Type': 'application/json' } }
          )
        }

        // Log non-429 failures to track real retry attempts.
        await supabase.from('email_send_log').insert({
          message_id: payload.message_id,
          template_name: payload.label || queue,
          recipient_email: payload.to,
          status: 'failed',
          error_message: errorMsg.slice(0, 1000),
        })
        if (payload?.message_id && typeof payload.message_id === 'string') {
          failedAttemptsByMessageId.set(payload.message_id, failedAttempts + 1)
        }

        // Non-429 errors: message stays invisible until VT expires, then retried
      }

      // Small delay between sends to smooth bursts
      if (i < messages.length - 1) {
        await new Promise((r) => setTimeout(r, sendDelayMs))
      }
    }
  }

  return new Response(
    JSON.stringify({ processed: totalProcessed }),
    { headers: { 'Content-Type': 'application/json' } }
  )
})

import { serveWithSentry } from "../_shared/sentry-edge.ts";
import { maskEmail } from "../_shared/log.ts";
import * as React from 'npm:react@18.3.1'
import { renderAsync } from 'npm:@react-email/components@0.0.22'
import { createClient } from 'npm:@supabase/supabase-js@2'
import { TEMPLATES } from '../_shared/transactional-email-templates/registry.ts'
import { isTrustedServiceCaller } from '../_shared/service-auth.ts'
import { appUrlOrResponse } from '../_shared/app-url.ts'

// Configuration baked in at scaffold time — do NOT change these manually.
// To update, re-run the email domain setup flow.
const SITE_NAME = "ProtectorCare"
// Outbound delivery only happens once process-email-queue has SES credentials; until then every
// message sits in the queue. Callers get this flag back so the UI never claims "sent" for mail
// that cannot leave (worker invites fall back to a copyable setup link).
const DELIVERY_CONFIGURED = !!(Deno.env.get('SES_AWS_ACCESS_KEY_ID') && Deno.env.get('SES_AWS_SECRET_ACCESS_KEY'))
// SENDER_DOMAIN is the verified sender subdomain FQDN (e.g., "notify.example.com").
// It MUST be a domain/identity verified in AWS SES (DKIM CNAMEs added to DNS) in
// region ap-southeast-2, or SES rejects the send with "Email address not verified".
const SENDER_DOMAIN = "notify.prtcas.com.au"
// FROM_DOMAIN is the domain shown in the From: header (e.g., "example.com").
// When display_from_root is enabled, this can be the root domain for cleaner branding,
// even though actual sending uses the subdomain above.
const FROM_DOMAIN = "notify.prtcas.com.au"

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers':
    'authorization, x-client-info, apikey, content-type',
}

// Generate a cryptographically random 32-byte hex token
function generateToken(): string {
  const bytes = new Uint8Array(32)
  crypto.getRandomValues(bytes)
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

serveWithSentry("send-transactional-email", async (req) => {
  // Handle CORS preflight
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders })
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL')
  const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')

  if (!supabaseUrl || !supabaseServiceKey) {
    console.error('Missing required environment variables')
    return new Response(
      JSON.stringify({ error: 'Server configuration error' }),
      {
        status: 500,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      }
    )
  }

  // Parse request body
  let templateName: string
  let recipientEmail: string
  let idempotencyKey: string
  let messageId: string
  let templateData: Record<string, any> = {}
  let demoRequestId = ''
  let bodyTenantId = ''
  try {
    const body = await req.json()
    bodyTenantId = String(body.tenantId || body.tenant_id || '')
    demoRequestId = String(body.demoRequestId || body.demo_request_id || '')
    templateName = body.templateName || body.template_name
    recipientEmail = body.recipientEmail || body.recipient_email
    messageId = crypto.randomUUID()
    // Real idempotency: prefer the caller's explicit key. If absent,
    // derive a stable one from (template + recipient + payload-hash +
    // UTC day) so retries within a day collapse instead of double-
    // sending. The previous fallback to a fresh UUID meant a workflow
    // that re-fires after a transient error always sent a second copy.
    if (body.idempotencyKey || body.idempotency_key) {
      idempotencyKey = body.idempotencyKey || body.idempotency_key
    } else {
      const recipientForKey = (body.recipientEmail || body.recipient_email || "").toLowerCase()
      const payloadStr = JSON.stringify(body.templateData ?? {})
      const payloadBytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(payloadStr))
      const payloadHash = Array.from(new Uint8Array(payloadBytes))
        .slice(0, 8)
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("")
      const day = new Date().toISOString().slice(0, 10)
      idempotencyKey = `${templateName}:${recipientForKey}:${payloadHash}:${day}`
    }
    if (body.templateData && typeof body.templateData === 'object') {
      templateData = body.templateData
    }
  } catch {
    return new Response(
      JSON.stringify({ error: 'Invalid JSON in request body' }),
      {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      }
    )
  }

  if (!templateName) {
    return new Response(
      JSON.stringify({ error: 'templateName is required' }),
      {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      }
    )
  }

  // 1. Look up template from registry (early — needed to resolve recipient)
  const template = TEMPLATES[templateName]

  if (!template) {
    console.error('Template not found in registry', { templateName })
    return new Response(
      JSON.stringify({
        error: `Template '${templateName}' not found. Available: ${Object.keys(TEMPLATES).join(', ')}`,
      }),
      {
        status: 404,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      }
    )
  }

  // Public (anon-key) callers may invoke ONLY explicitly public templates. The
  // gateway's verify_jwt=true is satisfied by the frontend-embedded anon key, so
  // it is authentication, not authorization: without this check anyone with that
  // key could relay high-trust mail (invoices, compliance access codes, worker
  // invites) to arbitrary recipients for phishing/brand-spoofing. Authenticated
  // flows send a real user JWT; the public demo form legitimately sends anon.
  const PUBLIC_TEMPLATES = new Set(['demo-invitation'])
  const authHeader = req.headers.get('Authorization') || ''
  const bearer = authHeader.toLowerCase().startsWith('bearer ') ? authHeader.slice(7).trim() : ''
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY') || ''
  const isAnonCaller = !bearer || bearer === anonKey
  if (isAnonCaller && !PUBLIC_TEMPLATES.has(templateName)) {
    return new Response(
      JSON.stringify({ error: 'Authentication required for this template' }),
      { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
    )
  }

  // Service-role client (bypasses RLS). Also used to authorise internal callers.
  const supabase = createClient(supabaseUrl, supabaseServiceKey)

  // Non-public templates also require a real authenticated staff caller. Internal service calls
  // (payments-webhook, worker/entity invites, compliance codes) present the vault service_role JWT
  // or the runtime key; this function runs verify_jwt=false, so that is an exact, constant-time
  // comparison — decoded claims are never trusted here.
  const STAFF_ROLES = new Set(['platform_admin', 'company_admin', 'manager'])
  let staffCallerId: string | null = null
  if (!PUBLIC_TEMPLATES.has(templateName) && !(await isTrustedServiceCaller(req, supabase))) {
    const { data: { user: callerUser }, error: callerErr } = await supabase.auth.getUser(bearer)
    if (callerErr || !callerUser) {
      return new Response(
        JSON.stringify({ error: 'Authentication required for this template' }),
        { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
      )
    }
    const { data: roleRows } = await supabase
      .from('user_roles')
      .select('role')
      .eq('user_id', callerUser.id)
    const isStaff = (roleRows ?? []).some((r: { role: string }) => STAFF_ROLES.has(r.role))
    if (!isStaff) {
      return new Response(
        JSON.stringify({ error: 'Not authorised to send this template' }),
        { status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
      )
    }
    staffCallerId = callerUser.id
  }

  // Free-text staff message: only a signed-in staff member may send it, and the organisation shown
  // in the email is the caller's own tenant (looked up here), never a name from the request.
  if (templateName === 'staff-message') {
    if (!staffCallerId) {
      return new Response(JSON.stringify({ error: 'Only signed-in staff can send a message' }),
        { status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' } })
    }
    const { data: prof } = await supabase.from('profiles').select('tenant_id').eq('id', staffCallerId).maybeSingle()
    const { data: ten } = prof?.tenant_id
      ? await supabase.from('tenants').select('name').eq('id', prof.tenant_id).maybeSingle()
      : { data: null }
    const body = String(templateData?.body ?? '').trim()
    if (!body) {
      return new Response(JSON.stringify({ error: 'The message is empty' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } })
    }
    // Free text to any address: anyone can self-sign-up as the admin of a trial tenant, so without a
    // throttle this is an open relay on the platform's sending domain. Per sender and per tenant;
    // fail closed if the limiter is unavailable.
    const [userOk, tenantOk] = await Promise.all([
      supabase.rpc('check_rate_limit_window', { p_identifier: staffCallerId, p_endpoint: 'staff-message:user', p_max: 30, p_window_seconds: 3600 }),
      supabase.rpc('check_rate_limit_window', { p_identifier: String(prof?.tenant_id ?? staffCallerId), p_endpoint: 'staff-message:tenant', p_max: 200, p_window_seconds: 86400 }),
    ])
    if (userOk.error || tenantOk.error) {
      console.error('staff-message rate limit unavailable', userOk.error ?? tenantOk.error)
      return new Response(JSON.stringify({ error: 'Could not check the sending limit — the message was not sent. Try again shortly.' }),
        { status: 503, headers: { ...corsHeaders, 'Content-Type': 'application/json' } })
    }
    if (userOk.data !== true || tenantOk.data !== true) {
      return new Response(JSON.stringify({ error: 'Sending limit reached (30 messages an hour per person, 200 a day per organisation). The message was not sent.' }),
        { status: 429, headers: { ...corsHeaders, 'Content-Type': 'application/json', 'Retry-After': '3600' } })
    }
    templateData = {
      subject: String(templateData?.subject ?? ''),
      body,
      organisation: (ten as { name?: string } | null)?.name || SITE_NAME,
    }
  }

  // The anonymous demo invitation is not a relay: it can only answer a demo request that was just
  // recorded (demo_requests is itself rate-limited per email), it goes to THAT request's email, it
  // carries no caller-supplied text, and it is throttled per client IP and per recipient.
  if (templateName === 'demo-invitation') {
    // Its sign-up link is the app's (the APP_URL secret: board task CFG2). Checked first, so a missing setting is
    // answered app_url_not_configured before any limit is counted.
    const app = appUrlOrResponse(corsHeaders)
    if (app instanceof Response) return app
    const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
    if (!UUID_RE.test(demoRequestId)) {
      return new Response(JSON.stringify({ error: 'demoRequestId is required' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } })
    }
    const { data: demoReq, error: demoErr } = await supabase
      .from('demo_requests')
      .select('id, email, created_at')
      .eq('id', demoRequestId)
      .maybeSingle()
    if (demoErr) {
      console.error('demo request lookup failed', demoErr)
      return new Response(JSON.stringify({ error: 'Could not verify the demo request' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } })
    }
    const DEMO_REQUEST_MAX_AGE_MS = 30 * 60_000
    if (!demoReq?.email || Date.now() - new Date(demoReq.created_at).getTime() > DEMO_REQUEST_MAX_AGE_MS) {
      return new Response(JSON.stringify({ error: 'Unknown or expired demo request' }),
        { status: 404, headers: { ...corsHeaders, 'Content-Type': 'application/json' } })
    }
    const clientIp = req.headers.get('cf-connecting-ip')
      || (req.headers.get('x-forwarded-for') || '').split(',')[0].trim()
      || 'unknown'
    const recipientKey = String(demoReq.email).toLowerCase()
    const [ipOk, rcptOk] = await Promise.all([
      supabase.rpc('check_rate_limit_window', { p_identifier: clientIp, p_endpoint: 'demo-invitation:ip', p_max: 5, p_window_seconds: 3600 }),
      supabase.rpc('check_rate_limit_window', { p_identifier: recipientKey, p_endpoint: 'demo-invitation:recipient', p_max: 3, p_window_seconds: 86400 }),
    ])
    if (ipOk.error || rcptOk.error) {
      // Fail closed: an unthrottled anonymous sender is exactly the abuse this guards against.
      console.error('demo-invitation rate limit unavailable', ipOk.error ?? rcptOk.error)
      return new Response(JSON.stringify({ error: 'Rate limit check failed' }),
        { status: 503, headers: { ...corsHeaders, 'Content-Type': 'application/json' } })
    }
    if (ipOk.data !== true || rcptOk.data !== true) {
      return new Response(JSON.stringify({ error: 'rate_limited' }),
        { status: 429, headers: { ...corsHeaders, 'Content-Type': 'application/json', 'Retry-After': '3600' } })
    }
    recipientEmail = String(demoReq.email)
    templateData = {}
    idempotencyKey = `demo-invite-${demoReq.id}`
  }

  // Resolve effective recipient: template-level `to` takes precedence over
  // the caller-provided recipientEmail. This allows notification templates
  // to always send to a fixed address (e.g., site owner from env var).
  const effectiveRecipient = template.to || recipientEmail

  if (!effectiveRecipient) {
    return new Response(
      JSON.stringify({
        error: 'recipientEmail is required (unless the template defines a fixed recipient)',
      }),
      {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      }
    )
  }

  // 2. Check suppression list (fail-closed: if we can't verify, don't send)
  const { data: suppressed, error: suppressionError } = await supabase
    .from('suppressed_emails')
    .select('id')
    .eq('email', effectiveRecipient.toLowerCase())
    .maybeSingle()

  if (suppressionError) {
    console.error('Suppression check failed — refusing to send', {
      error: suppressionError,
      effectiveRecipient,
    })
    return new Response(
      JSON.stringify({ error: 'Failed to verify suppression status' }),
      {
        status: 500,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      }
    )
  }

  // Dedup check — if this idempotency key has already been sent (or suppressed), return without
  // re-sending. The key is written on the pending/sent/suppressed log rows (idempotency_key column,
  // 20260929010000); a lookup error is a real failure, not a reason to send twice.
  const { data: priorSend, error: priorErr } = await supabase
    .from('email_send_log')
    .select('id, status, message_id')
    .eq('idempotency_key', idempotencyKey)
    .in('status', ['sent', 'suppressed'])
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (priorErr) {
    console.error('Idempotency lookup failed', { error: priorErr })
    return new Response(
      JSON.stringify({ error: 'Failed to check for a previous send' }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
    )
  }
  if (priorSend) {
    return new Response(
      JSON.stringify({
        success: priorSend.status === 'sent',
        replayed: true,
        queued: false,
        already_sent: priorSend.status === 'sent',
        reason: priorSend.status === 'suppressed' ? 'email_suppressed' : undefined,
        message_id: priorSend.message_id,
        status: priorSend.status,
      }),
      { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
    )
  }

  if (suppressed) {
    // Log the suppressed attempt
    await supabase.from('email_send_log').insert({
      message_id: messageId,
      template_name: templateName,
      recipient_email: effectiveRecipient,
      status: 'suppressed',
      idempotency_key: idempotencyKey,
    })

    console.log('Email suppressed', { effectiveRecipient, templateName })
    return new Response(
      JSON.stringify({ success: false, reason: 'email_suppressed' }),
      {
        status: 200,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      }
    )
  }

  // 3. Get or create unsubscribe token (one token per email address)
  const normalizedEmail = effectiveRecipient.toLowerCase()
  let unsubscribeToken: string

  // Check for existing token for this email
  const { data: existingToken, error: tokenLookupError } = await supabase
    .from('email_unsubscribe_tokens')
    .select('token, used_at')
    .eq('email', normalizedEmail)
    .maybeSingle()

  if (tokenLookupError) {
    console.error('Token lookup failed', {
      error: tokenLookupError,
      email: normalizedEmail,
    })
    await supabase.from('email_send_log').insert({
      message_id: messageId,
      template_name: templateName,
      recipient_email: effectiveRecipient,
      status: 'failed',
      error_message: 'Failed to look up unsubscribe token',
    })
    return new Response(
      JSON.stringify({ error: 'Failed to prepare email' }),
      {
        status: 500,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      }
    )
  }

  if (existingToken && !existingToken.used_at) {
    // Reuse existing unused token
    unsubscribeToken = existingToken.token
  } else if (!existingToken) {
    // Create new token — upsert handles concurrent inserts gracefully
    unsubscribeToken = generateToken()
    const { error: tokenError } = await supabase
      .from('email_unsubscribe_tokens')
      .upsert(
        { token: unsubscribeToken, email: normalizedEmail },
        { onConflict: 'email', ignoreDuplicates: true }
      )

    if (tokenError) {
      console.error('Failed to create unsubscribe token', {
        error: tokenError,
      })
      await supabase.from('email_send_log').insert({
        message_id: messageId,
        template_name: templateName,
        recipient_email: effectiveRecipient,
        status: 'failed',
        error_message: 'Failed to create unsubscribe token',
      })
      return new Response(
        JSON.stringify({ error: 'Failed to prepare email' }),
        {
          status: 500,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        }
      )
    }

    // If another request raced us, our upsert was silently ignored.
    // Re-read to get the actual stored token.
    const { data: storedToken, error: reReadError } = await supabase
      .from('email_unsubscribe_tokens')
      .select('token')
      .eq('email', normalizedEmail)
      .maybeSingle()

    if (reReadError || !storedToken) {
      console.error('Failed to read back unsubscribe token after upsert', {
        error: reReadError,
        email: normalizedEmail,
      })
      await supabase.from('email_send_log').insert({
        message_id: messageId,
        template_name: templateName,
        recipient_email: effectiveRecipient,
        status: 'failed',
        error_message: 'Failed to confirm unsubscribe token storage',
      })
      return new Response(
        JSON.stringify({ error: 'Failed to prepare email' }),
        {
          status: 500,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        }
      )
    }
    unsubscribeToken = storedToken.token
  } else {
    // Token exists but is already used — email should have been caught by suppression check above.
    // This is a safety fallback; log and skip sending.
    console.warn('Unsubscribe token already used but email not suppressed', {
      email: normalizedEmail,
    })
    await supabase.from('email_send_log').insert({
      message_id: messageId,
      template_name: templateName,
      recipient_email: effectiveRecipient,
      status: 'suppressed',
      error_message:
        'Unsubscribe token used but email missing from suppressed list',
    })
    return new Response(
      JSON.stringify({ success: false, reason: 'email_suppressed' }),
      {
        status: 200,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      }
    )
  }

  // 4. Render React Email template to HTML and plain text
  const html = await renderAsync(
    React.createElement(template.component, templateData)
  )
  const plainText = await renderAsync(
    React.createElement(template.component, templateData),
    { plainText: true }
  )

  // Resolve subject — supports static string or dynamic function
  const resolvedSubject =
    typeof template.subject === 'function'
      ? template.subject(templateData)
      : template.subject

  // Tenant sending domain (20261001030000). Templates a tenant sends to its own contacts carry the
  // tenant_id, so process-email-queue sends them from the tenant's verified domain (or the platform
  // sender when it has none / is not verified / is paused). The tenant is the signed-in caller's own —
  // never one named in the request — except for trusted internal service callers. Every other
  // template (sign-up, invites, compliance purchase, trial) is platform mail.
  const TENANT_TEMPLATE_CATEGORY: Record<string, 'crm' | 'transactional'> = {
    'staff-message': 'crm',
    'invoice-notification': 'transactional',
  }
  let senderTenantId: string | null = null
  const tenantCategory = TENANT_TEMPLATE_CATEGORY[templateName]
  if (tenantCategory) {
    if (staffCallerId) {
      const { data: callerProfile } = await supabase.from('profiles').select('tenant_id').eq('id', staffCallerId).maybeSingle()
      senderTenantId = (callerProfile?.tenant_id as string | null) ?? null
    } else if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(bodyTenantId)) {
      senderTenantId = bodyTenantId
    }
  }

  // Contact preference (20261223140200): an organisation's email to one of its own clients who asked to be
  // contacted by phone or SMS is not sent. Written-only allows email. Fail closed, like the suppression check.
  if (senderTenantId) {
    const { data: withheldBy, error: preferenceError } = await supabase.rpc('client_contact_withheld', {
      _tenant_id: senderTenantId,
      _channel: 'email',
      _address: effectiveRecipient,
    })
    if (preferenceError) {
      console.error('Contact preference check failed — refusing to send', { error: preferenceError })
      return new Response(
        JSON.stringify({ error: 'Failed to verify the client contact preference' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }
    if (withheldBy) {
      return new Response(
        JSON.stringify({ success: false, queued: false, reason: 'contact_preference', preference: withheldBy }),
        { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }
  }

  // 5. Enqueue the pre-rendered email for async processing by the dispatcher.
  // The dispatcher (process-email-queue) handles sending, retries, and rate-limit backoff.

  // Log pending BEFORE enqueue so we have a record even if enqueue crashes
  await supabase.from('email_send_log').insert({
    message_id: messageId,
    template_name: templateName,
    recipient_email: effectiveRecipient,
    status: 'pending',
    idempotency_key: idempotencyKey,
  })

  const { error: enqueueError } = await supabase.rpc('enqueue_email', {
    queue_name: 'transactional_emails',
    payload: {
      message_id: messageId,
      to: effectiveRecipient,
      from: `${SITE_NAME} <noreply@${FROM_DOMAIN}>`,
      sender_domain: SENDER_DOMAIN,
      subject: resolvedSubject,
      html,
      text: plainText,
      purpose: 'transactional',
      label: templateName,
      idempotency_key: idempotencyKey,
      unsubscribe_token: unsubscribeToken,
      queued_at: new Date().toISOString(),
      ...(senderTenantId
        ? { tenant_id: senderTenantId, email_category: tenantCategory }
        : { email_category: 'platform' }),
    },
  })

  if (enqueueError) {
    console.error('Failed to enqueue email', {
      error: enqueueError,
      templateName,
      effectiveRecipient,
    })

    await supabase.from('email_send_log').insert({
      message_id: messageId,
      template_name: templateName,
      recipient_email: effectiveRecipient,
      status: 'failed',
      error_message: 'Failed to enqueue email',
      idempotency_key: idempotencyKey,
    })

    return new Response(JSON.stringify({ error: 'Failed to enqueue email' }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  }

  console.log('Transactional email enqueued', { templateName, effectiveRecipient: maskEmail(effectiveRecipient), deliveryConfigured: DELIVERY_CONFIGURED })
  if (!DELIVERY_CONFIGURED) {
    console.warn('Email queued but SES is not configured — it will not be delivered until SES_AWS_ACCESS_KEY_ID / SES_AWS_SECRET_ACCESS_KEY are set', { templateName })
  }

  return new Response(
    JSON.stringify({ success: true, queued: true, delivery_configured: DELIVERY_CONFIGURED }),
    {
      status: 200,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    }
  )
})

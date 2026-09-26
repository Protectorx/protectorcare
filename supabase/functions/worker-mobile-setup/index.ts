import { serveWithSentry } from "../_shared/sentry-edge.ts";
// Mobile setup: validate magic-link token + complete setup (PIN + session).
import { createClient } from 'npm:@supabase/supabase-js@2'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers':
    'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}

// PBKDF2-SHA256 with employee_id as salt. PIN keyspace is small (10k),
// so we use 200k iterations to make brute force expensive.
async function hashPin(pin: string, employeeId: string): Promise<string> {
  const enc = new TextEncoder()
  const keyMaterial = await crypto.subtle.importKey(
    'raw', enc.encode(pin), 'PBKDF2', false, ['deriveBits'],
  )
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: enc.encode(`pc-worker-pin-v1:${employeeId}`),
      iterations: 200_000,
      hash: 'SHA-256',
    },
    keyMaterial,
    256,
  )
  const bytes = new Uint8Array(bits)
  return `pbkdf2$200000$${Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('')}`
}

async function codeHash(token: string, code: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`pc-invite-code-v1:${token}:${code}`))
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('')
}

// 0412 336 902 → +61412336902
function toE164(phone: string): string {
  const d = phone.replace(/\D/g, '')
  if (phone.trim().startsWith('+') || d.startsWith('61')) return `+${d}`
  if (d.startsWith('0')) return `+61${d.slice(1)}`
  return `+61${d}`
}

serveWithSentry("worker-mobile-setup", async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders })

  const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
  const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
  const admin = createClient(SUPABASE_URL, SERVICE_KEY)

  const url = new URL(req.url)
  const path = url.pathname.replace(/^.*\/worker-mobile-setup/, '') || '/'

  // GET /validate?token=...
  if (req.method === 'GET' && path.startsWith('/validate')) {
    const token = url.searchParams.get('token') || ''
    if (!token) return json({ error: 'token required' }, 400)
    const { data, error } = await admin.rpc('worker_mobile_validate_invite', { _token: token })
    if (error) return json({ error: 'lookup failed' }, 500)
    const invite = Array.isArray(data) ? data[0] : data
    if (!invite) return json({ error: 'invalid_or_expired' }, 404)
    // Look up tenant name (non-sensitive)
    const { data: tenant } = await admin.from('tenants').select('name').eq('id', invite.tenant_id).maybeSingle()
    return json({
      ok: true,
      employee_name: invite.employee_name,
      email_sent_to: invite.email_sent_to,
      tenant_name: tenant?.name || null,
      expires_at: invite.expires_at,
    })
  }

  // POST /complete  body: { token, pin, device_info? }
  if (req.method === 'POST' && path.startsWith('/complete')) {
    let body: { token?: string; pin?: string; device_info?: Record<string, unknown> }
    try { body = await req.json() } catch { return json({ error: 'Invalid JSON' }, 400) }
    const token = body.token || ''
    const pin = body.pin || ''
    if (!token) return json({ error: 'token required' }, 400)
    if (!/^\d{4}$/.test(pin)) return json({ error: 'pin must be 4 digits' }, 400)

    // Validate invite first to get employee_id (for salt)
    const { data: vData, error: vErr } = await admin.rpc('worker_mobile_validate_invite', { _token: token })
    if (vErr) return json({ error: 'lookup failed' }, 500)
    const invite = Array.isArray(vData) ? vData[0] : vData
    if (!invite) return json({ error: 'invalid_or_expired' }, 404)

    const pinHash = await hashPin(pin, invite.employee_id)

    const ip = req.headers.get('x-forwarded-for')?.split(',')[0].trim()
      || req.headers.get('cf-connecting-ip') || ''
    const ua = req.headers.get('user-agent') || ''
    const deviceInfo = { ...(body.device_info || {}), ip, user_agent: ua }

    const { data: cData, error: cErr } = await admin.rpc('worker_mobile_complete_setup', {
      _token: token,
      _pin_hash: pinHash,
      _device_info: deviceInfo,
    })
    if (cErr) {
      console.error('complete_setup error', cErr)
      return json({ error: cErr.message || 'setup failed' }, 400)
    }
    const row = Array.isArray(cData) ? cData[0] : cData
    if (!row) return json({ error: 'setup failed' }, 500)
    return json({
      ok: true,
      session_token: row.session_token,
      employee_id: row.employee_id,
      expires_at: row.expires_at,
    })
  }

  // POST /send-code  body: { token } — onboarding step 1: text a 6-digit code to the mobile on file.
  if (req.method === 'POST' && path.startsWith('/send-code')) {
    let body: { token?: string }
    try { body = await req.json() } catch { return json({ error: 'Invalid JSON' }, 400) }
    const token = body.token || ''
    if (!token) return json({ error: 'token required' }, 400)
    const SID = Deno.env.get('TWILIO_ACCOUNT_SID'), AUTH = Deno.env.get('TWILIO_AUTH_TOKEN'), FROM = Deno.env.get('TWILIO_FROM')
    if (!SID || !AUTH || !FROM) return json({ ok: true, sent: false, reason: 'sms_unavailable' })
    const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000).padStart(6, '0')
    const { data: phone, error } = await admin.rpc('worker_mobile_invite_code_issue', { _token: token, _code_hash: await codeHash(token, code) })
    if (error) {
      const m = error.message || ''
      if (m.includes('no_phone')) return json({ ok: true, sent: false, reason: 'no_phone' })
      if (m.includes('code_recently_sent')) return json({ ok: true, sent: true, reason: 'recently_sent' })
      return json({ error: m.includes('invalid_or_expired') ? 'invalid_or_expired' : 'send failed' }, 400)
    }
    const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${SID}/Messages.json`, {
      method: 'POST',
      headers: { Authorization: `Basic ${btoa(`${SID}:${AUTH}`)}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ To: toE164(String(phone)), From: FROM, Body: `Your ProtectorCare code is ${code}. It expires in 10 minutes.` }),
    })
    if (!res.ok) { console.error('twilio send failed', res.status); return json({ ok: true, sent: false, reason: 'send_failed' }) }
    return json({ ok: true, sent: true })
  }

  // POST /verify-code  body: { token, code }
  if (req.method === 'POST' && path.startsWith('/verify-code')) {
    let body: { token?: string; code?: string }
    try { body = await req.json() } catch { return json({ error: 'Invalid JSON' }, 400) }
    const token = body.token || '', code = (body.code || '').replace(/\D/g, '')
    if (!token || code.length !== 6) return json({ error: 'Enter the 6-digit code.' }, 400)
    const { data, error } = await admin.rpc('worker_mobile_invite_code_verify', { _token: token, _code_hash: await codeHash(token, code) })
    if (error) {
      const m = error.message || ''
      return json({ error: m.includes('code_expired') ? 'That code has expired — send a new one.'
        : m.includes('too_many_attempts') ? 'Too many wrong codes — send a new one.' : 'Couldn’t check the code.' }, 400)
    }
    return data ? json({ ok: true }) : json({ error: 'That code isn’t right — check the text and try again.' }, 400)
  }

  // POST /set-pin  body: { session_token, pin } — the PIN for this phone after an email + password sign-in.
  if (req.method === 'POST' && path.startsWith('/set-pin')) {
    let body: { session_token?: string; pin?: string }
    try { body = await req.json() } catch { return json({ error: 'Invalid JSON' }, 400) }
    const sessionToken = body.session_token || '', pin = body.pin || ''
    if (!sessionToken) return json({ error: 'session_token required' }, 400)
    if (!/^\d{4}$/.test(pin)) return json({ error: 'pin must be 4 digits' }, 400)
    const { data: sData, error: sErr } = await admin.rpc('worker_mobile_validate_session', { _session_token: sessionToken })
    const sess = Array.isArray(sData) ? sData[0] : sData
    if (sErr || !sess?.employee_id) return json({ error: 'invalid_session' }, 401)
    const { error } = await admin.rpc('worker_mobile_set_pin', { _session_token: sessionToken, _pin_hash: await hashPin(pin, sess.employee_id) })
    if (error) { console.error('set_pin error', error); return json({ error: 'Couldn’t save your PIN.' }, 400) }
    return json({ ok: true })
  }

  return json({ error: 'Not found' }, 404)
})

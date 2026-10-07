import { serveWithSentry } from "../_shared/sentry-edge.ts";
// Verify a worker's PIN (re-auth flow). Accepts { employee_id | email, pin }.
// On success, issues a fresh 30-day session token and returns it.
import { createClient } from 'npm:@supabase/supabase-js@2'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers':
    'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}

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

serveWithSentry("worker-mobile-pin-verify", async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders })
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)

  const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
  const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
  const admin = createClient(SUPABASE_URL, SERVICE_KEY)

  let body: { employee_id?: string; email?: string; pin?: string }
  try { body = await req.json() } catch { return json({ error: 'Invalid JSON' }, 400) }

  let employeeId = body.employee_id || ''
  const pin = body.pin || ''
  const email = (body.email || '').trim()

  if (!/^\d{4}$/.test(pin)) return json({ error: 'pin must be 4 digits' }, 400)

  // Per-IP throttle (L2/L5). The DB verify_pin already locks a single employee
  // after 5 tries, but without an IP ceiling a caller with employee UUIDs could
  // distribute brute force across employees or deliberately lock workers out
  // (DoS). Cap verification attempts per source IP over a rolling window.
  const ip = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown'
  const IP_WINDOW_MS = 15 * 60 * 1000
  const IP_MAX_ATTEMPTS = 20
  const ipSince = new Date(Date.now() - IP_WINDOW_MS).toISOString()
  const { count: ipAttempts } = await admin
    .from('worker_mobile_pin_ip_attempts')
    .select('*', { count: 'exact', head: true })
    .eq('ip_address', ip)
    .gte('attempted_at', ipSince)
  if ((ipAttempts ?? 0) >= IP_MAX_ATTEMPTS) {
    return json({ ok: false, reason: 'rate_limited', remaining_attempts: 0, locked_until: null }, 429)
  }

  if (!employeeId && email) {
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
      return json({ error: 'invalid email' }, 400)
    }
    const { data: lookup, error: lookErr } = await admin.rpc('worker_mobile_lookup_by_email', { _email: email })
    if (lookErr) {
      console.error('lookup error', lookErr)
      return json({ error: 'lookup failed' }, 500)
    }
    const row = Array.isArray(lookup) ? lookup[0] : lookup
    if (!row?.employee_id) {
      // Generic message — don't leak whether email exists.
      return json({ ok: false, reason: 'invalid_credentials', remaining_attempts: 0, locked_until: null })
    }
    employeeId = row.employee_id
  }

  if (!/^[0-9a-f-]{36}$/i.test(employeeId)) return json({ error: 'employee_id or email required' }, 400)

  const pinHash = await hashPin(pin, employeeId)

  const { data, error } = await admin.rpc('worker_mobile_verify_pin', {
    _employee_id: employeeId,
    _pin_hash: pinHash,
  })
  if (error) {
    console.error('verify_pin error', error)
    return json({ error: 'verify failed' }, 500)
  }
  const row = Array.isArray(data) ? data[0] : data
  const ok = !!row?.ok

  // Record the attempt for the per-IP throttle (best-effort; never block on it).
  admin
    .from('worker_mobile_pin_ip_attempts')
    .insert({ ip_address: ip, employee_id: employeeId || null, success: ok })
    .then(() => {}, () => {})

  let session: { token: string; expires_at: string; employee_id: string } | null = null
  if (ok) {
    const { data: sess, error: sessErr } = await admin.rpc('worker_mobile_issue_session', {
      _employee_id: employeeId,
      _device_info: { ua: req.headers.get('user-agent') || null },
    })
    if (sessErr) {
      // Portals → Suspend blocks new sessions for this worker (trigger worker_session_not_suspended).
      if (String(sessErr.message ?? '').includes('worker_app_suspended')) {
        return json({ ok: false, reason: 'suspended', remaining_attempts: null, locked_until: null }, 403)
      }
      console.error('issue_session error', sessErr)
      return json({ error: 'session issue failed' }, 500)
    }
    const s = Array.isArray(sess) ? sess[0] : sess
    session = { token: s.session_token, expires_at: s.expires_at, employee_id: employeeId }
  }

  return json({
    ok,
    reason: row?.reason || (ok ? 'ok' : 'unknown'),
    remaining_attempts: row?.remaining_attempts ?? 0,
    locked_until: row?.locked_until || null,
    session,
  })
})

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

  return json({ error: 'Not found' }, 404)
})

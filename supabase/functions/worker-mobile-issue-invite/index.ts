import { serveWithSentry } from "../_shared/sentry-edge.ts";
// Issue a magic-link mobile invite for a worker. Admin-only.
import { createClient } from 'npm:@supabase/supabase-js@2'
import { invokeInternalFunction } from '../_shared/service-auth.ts'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers':
    'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

// APP_URL is the deployed app origin (set in function secrets at go-live);
// this was the last hardcoded link generator — every other function already
// reads APP_URL / PUBLIC_SITE_ORIGIN with the same fallback.
const SETUP_URL_BASE = (Deno.env.get('APP_URL') ?? 'https://prtcas.com.au') + '/m/setup'

function generateToken(): string {
  const bytes = new Uint8Array(32)
  crypto.getRandomValues(bytes)
  // URL-safe base64
  let bin = ''
  for (const b of bytes) bin += String.fromCharCode(b)
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}

serveWithSentry("worker-mobile-issue-invite", async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders })
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)

  const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
  const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
  const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!

  const authHeader = req.headers.get('Authorization') || ''
  const accessToken = authHeader.replace(/^Bearer\s+/i, '')
  if (!accessToken) return json({ error: 'Missing authorization' }, 401)

  // Identify caller
  const userClient = createClient(SUPABASE_URL, ANON_KEY, {
    global: { headers: { Authorization: `Bearer ${accessToken}` } },
  })
  const { data: userData, error: userErr } = await userClient.auth.getUser()
  if (userErr || !userData.user) return json({ error: 'Invalid session' }, 401)
  const callerId = userData.user.id

  let body: { employee_id?: string }
  try { body = await req.json() } catch { return json({ error: 'Invalid JSON' }, 400) }
  const employeeId = body.employee_id
  if (!employeeId || !/^[0-9a-f-]{36}$/i.test(employeeId)) {
    return json({ error: 'employee_id required' }, 400)
  }

  const admin = createClient(SUPABASE_URL, SERVICE_KEY)

  // Fetch caller tenant + role
  const [{ data: tenantId }, { data: isCompanyAdmin }, { data: isPlatformAdmin }] = await Promise.all([
    admin.rpc('get_user_tenant_id', { _user_id: callerId }),
    admin.rpc('has_role', { _user_id: callerId, _role: 'company_admin' }),
    admin.rpc('has_role', { _user_id: callerId, _role: 'platform_admin' }),
  ])
  if (!tenantId) return json({ error: 'No tenant' }, 403)
  if (!isCompanyAdmin && !isPlatformAdmin) return json({ error: 'Admin role required' }, 403)

  // Fetch employee (must be in same tenant)
  const { data: employee, error: empErr } = await admin
    .from('employees')
    .select('id, tenant_id, full_name, email')
    .eq('id', employeeId)
    .is('deleted_at', null)
    .maybeSingle()
  if (empErr || !employee) return json({ error: 'Employee not found' }, 404)
  if (employee.tenant_id !== tenantId) return json({ error: 'Employee not in your tenant' }, 403)
  if (!employee.email) return json({ error: 'Employee has no email on file' }, 400)

  // Fetch tenant name
  const { data: tenant } = await admin.from('tenants').select('name').eq('id', tenantId).maybeSingle()

  // Generate token + insert invite
  const token = generateToken()
  const { data: invite, error: inviteErr } = await admin
    .from('worker_mobile_invites')
    .insert({
      tenant_id: tenantId,
      employee_id: employee.id,
      invite_token: token,
      email_sent_to: employee.email,
      created_by: callerId,
    })
    .select('id')
    .single()
  if (inviteErr || !invite) {
    console.error('invite insert failed', inviteErr)
    return json({ error: 'Failed to create invite' }, 500)
  }

  // Queue email via send-transactional-email. The invite row exists regardless, so the admin can
  // always hand the setup link over directly — that is what `setup_url` in the response is for.
  const setupUrl = `${SETUP_URL_BASE}/${token}`
  const firstName = (employee.full_name || '').split(' ')[0] || ''
  let emailQueued = false
  let emailError: string | null = null
  // Outbound email only leaves the queue once SES credentials exist (process-email-queue no-ops
  // without them). Tell the UI, so it never claims "sent" for mail that cannot go anywhere.
  let deliveryConfigured = !!(Deno.env.get('SES_AWS_ACCESS_KEY_ID') && Deno.env.get('SES_AWS_SECRET_ACCESS_KEY'))
  // Internal call with the vault service token: the runtime service key was rejected (401) here and
  // the invite still reported success.
  const emailRes = await invokeInternalFunction<{ queued?: boolean; delivery_configured?: boolean; reason?: string }>(
    admin, 'send-transactional-email', {
      templateName: 'worker-mobile-invite',
      recipientEmail: employee.email,
      idempotencyKey: `wmi-${invite.id}`,
      templateData: {
        employee_first_name: firstName,
        employee_name: employee.full_name,
        tenant_name: tenant?.name || '',
        setup_url: setupUrl,
      },
    },
  )
  if (!emailRes.ok) {
    emailError = emailRes.error
    console.error('email queue error', emailRes.error)
  } else {
    emailQueued = emailRes.data?.queued === true
    if (!emailQueued) emailError = emailRes.data?.reason ? `email not queued: ${emailRes.data.reason}` : 'email not queued'
    const dc = emailRes.data?.delivery_configured
    if (typeof dc === 'boolean') deliveryConfigured = dc
  }

  return json({
    ok: true,
    invite_id: invite.id,
    email_sent_to: employee.email,
    email_queued: emailQueued,
    email_error: emailError,
    delivery_configured: deliveryConfigured,
    setup_url: setupUrl,
  })
})

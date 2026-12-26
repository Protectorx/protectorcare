import { serveWithSentry } from "../_shared/sentry-edge.ts";
// Issue a magic-link mobile invite for a worker. Tenant staff only (manager / company_admin /
// platform_admin) — workers join via a manager's invite — and only for the caller's own tenant.
// BR-1 space (owner decision 2): a subcontractor working in a PRTCAS-managed space has no tenant; its active
// owner/admin may invite its OWN workers (employees.subcontractor_entity_id) and nobody else.
import { createClient } from 'npm:@supabase/supabase-js@2'
import { invokeInternalFunction } from '../_shared/service-auth.ts'
import { appUrlOrResponse } from '../_shared/app-url.ts'
import { checkTenantWritable } from '../_shared/tenant-access.ts'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers':
    'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}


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

  // Fetch the employee first, then decide whose invite this is.
  const { data: employee, error: empErr } = await admin
    .from('employees')
    .select('id, tenant_id, full_name, email, subcontractor_entity_id')
    .eq('id', employeeId)
    .is('deleted_at', null)
    .maybeSingle()
  if (empErr || !employee) return json({ error: 'Employee not found' }, 404)

  let tenantId: string | null = null
  let tenantLabel: string | null = null
  if (employee.subcontractor_entity_id) {
    // BR-1 space worker: only an active owner/admin of THAT subcontractor (approved space, not exited) may invite.
    const [{ data: mem }, { data: ent }] = await Promise.all([
      admin.from('business_entity_members').select('role').eq('entity_id', employee.subcontractor_entity_id)
        .eq('user_id', callerId).eq('active', true).maybeSingle(),
      admin.from('business_entities').select('id, tenant_id, own_tenant_id, space_activated_at, exited_at, trading_name, legal_name')
        .eq('id', employee.subcontractor_entity_id).maybeSingle(),
    ])
    if (!mem || !['owner', 'admin'].includes(mem.role) || !ent || ent.own_tenant_id || !ent.space_activated_at || ent.exited_at
        || ent.tenant_id !== employee.tenant_id) {
      return json({ error: 'Only the subcontractor\'s owner can invite its workers' }, 403)
    }
    tenantId = employee.tenant_id
    tenantLabel = (ent.trading_name || ent.legal_name) as string
  } else {
    const [{ data: callerTenant }, { data: isStaff }] = await Promise.all([
      admin.rpc('get_user_tenant_id', { _user_id: callerId }),
      admin.rpc('is_tenant_staff', { _uid: callerId }),
    ])
    if (!callerTenant) return json({ error: 'No tenant' }, 403)
    if (!isStaff) return json({ error: 'Manager or admin role required' }, 403)
    if (employee.tenant_id !== callerTenant) return json({ error: 'Employee not in your tenant' }, 403)
    tenantId = callerTenant as string
  }
  // SEC6: not while the organisation's subscription has ended (read-only or closed)
  const writable = await checkTenantWritable(admin, tenantId)
  if (!writable.ok) return json(writable.body, writable.status)
  if (!employee.email) return json({ error: 'Employee has no email on file' }, 400)

  // Fetch tenant name
  const { data: tenant } = tenantLabel
    ? { data: { name: tenantLabel } }
    : await admin.from('tenants').select('name').eq('id', tenantId).maybeSingle()

  // The setup link goes to the app (the APP_URL secret; no fallback: board task CFG2). Checked before the invite
  // is created, so a missing setting makes no invite rather than one whose link goes nowhere.
  const app = appUrlOrResponse(corsHeaders)
  if (app instanceof Response) return app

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
  const setupUrl = `${app}/m/setup/${token}`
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

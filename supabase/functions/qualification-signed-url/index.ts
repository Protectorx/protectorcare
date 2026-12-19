import { serveWithSentry } from "../_shared/sentry-edge.ts";
// Admin/auditor: get a 15-min signed URL for a qualification document.
// Validates JWT, checks the user is either tenant admin/manager OR an active
// auditor for the tenant that owns the document, then returns a signed URL.
import { createClient } from 'npm:@supabase/supabase-js@2'
import { qualificationPathOk } from '../_shared/storage-path.ts'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}

serveWithSentry("qualification-signed-url", async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders })
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)

  const auth = req.headers.get('Authorization') || ''
  if (!auth.startsWith('Bearer ')) return json({ error: 'Unauthorized' }, 401)
  const accessToken = auth.replace('Bearer ', '').trim()

  const url = Deno.env.get('SUPABASE_URL')!
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY')!

  const userClient = createClient(url, anonKey, {
    global: { headers: { Authorization: `Bearer ${accessToken}` } },
  })
  const { data: userRes, error: userErr } = await userClient.auth.getUser()
  if (userErr || !userRes?.user) return json({ error: 'Invalid session' }, 401)
  const userId = userRes.user.id

  let body: { qualification_id?: string }
  try { body = await req.json() } catch { return json({ error: 'Invalid JSON' }, 400) }
  const qualificationId = body.qualification_id
  if (!qualificationId || !/^[0-9a-f-]{36}$/i.test(qualificationId)) {
    return json({ error: 'qualification_id required' }, 400)
  }

  const admin = createClient(url, serviceKey)
  const { data: qual, error: qualErr } = await admin
    .from('employee_qualifications')
    .select('id, tenant_id, employee_id, document_url')
    .eq('id', qualificationId)
    .is('deleted_at', null)
    .maybeSingle()
  if (qualErr || !qual) return json({ error: 'Qualification not found' }, 404)
  if (!qual.document_url) return json({ error: 'No document on this qualification' }, 404)

  // Authorisation: tenant admin/manager OR active auditor for the tenant
  const [{ data: roles }, { data: assigns }] = await Promise.all([
    admin.from('user_roles').select('role, tenant_id').eq('user_id', userId),
    admin.from('auditor_assignments').select('tenant_id, status, expires_at').eq('auditor_user_id', userId).eq('status', 'active'),
  ])
  const isTenantAdmin = (roles ?? []).some((r: { role: string; tenant_id: string | null }) =>
    r.tenant_id === qual.tenant_id &&
    ['company_admin', 'manager', 'platform_admin'].includes(r.role),
  )
  // An auditor only while the assignment is unexpired and the organisation has the Auditor Portal on: the same rule
  // as public._auditor_active_tenant_ids() (20261218100000), which the qualification-documents bucket uses.
  const now = Date.now()
  const assignedHere = (assigns ?? []).some((a: { tenant_id: string; expires_at: string | null }) =>
    a.tenant_id === qual.tenant_id && (!a.expires_at || new Date(a.expires_at).getTime() > now),
  )
  let isAuditor = false
  if (assignedHere) {
    const { data: portalOn, error: portalErr } = await admin.rpc('auditor_portal_enabled', { _tenant_id: qual.tenant_id })
    isAuditor = !portalErr && portalOn === true
  }
  if (!isTenantAdmin && !isAuditor) return json({ error: 'Forbidden' }, 403)
  // Only the qualification's own {tenant}/{employee}/ folder (task #12 round 4): the path comes from the row, and the
  // service role signs any path.
  if (!qualificationPathOk(qual.document_url, qual.tenant_id, qual.employee_id)) {
    return json({ error: 'Document path does not belong to this qualification' }, 409)
  }

  const { data: signed, error: signErr } = await admin.storage
    .from('qualification-documents')
    .createSignedUrl(qual.document_url, 900)
  if (signErr || !signed?.signedUrl) {
    console.error('sign failed', signErr)
    return json({ error: 'Could not generate signed URL' }, 500)
  }
  return json({ signed_url: signed.signedUrl, expires_in: 900 })
})

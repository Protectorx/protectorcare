import { serveWithSentry } from "../_shared/sentry-edge.ts";
// Worker mobile: get a 15-min signed URL to view their own qualification document.
// Body: { session_token, qualification_id }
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

serveWithSentry("worker-mobile-qualification-signed-url", async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders })
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)

  const admin = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  )

  let body: { session_token?: string; qualification_id?: string }
  try { body = await req.json() } catch { return json({ error: 'Invalid JSON' }, 400) }
  const { session_token, qualification_id } = body
  if (!session_token) return json({ error: 'session_token required' }, 400)
  if (!qualification_id || !/^[0-9a-f-]{36}$/i.test(qualification_id)) {
    return json({ error: 'qualification_id required' }, 400)
  }

  const { data, error } = await admin.rpc('worker_mobile_get_qualification_meta', {
    _session_token: session_token, _qualification_id: qualification_id,
  })
  if (error) return json({ error: error.message }, 401)
  const row = Array.isArray(data) ? data[0] : null
  if (!row?.document_url) return json({ error: 'No document on this qualification' }, 404)
  // only the worker's own {tenant}/{employee}/ folder (task #12 round 4: the path comes from the row)
  if (!qualificationPathOk(row.document_url, row.tenant_id, row.employee_id)) {
    return json({ error: 'Document path does not belong to this qualification' }, 409)
  }

  const { data: signed, error: signErr } = await admin.storage
    .from('qualification-documents')
    .createSignedUrl(row.document_url, 900)
  if (signErr || !signed?.signedUrl) {
    console.error('sign failed', signErr)
    return json({ error: 'Could not generate signed URL' }, 500)
  }
  return json({ signed_url: signed.signedUrl, expires_in: 900 })
})

import { serveWithSentry } from "../_shared/sentry-edge.ts";
// Worker mobile: upload a qualification document using a custom session token.
// Body: multipart form-data with `session_token`, `qualification_id`, `file`.
import { createClient } from 'npm:@supabase/supabase-js@2'
import { platformVisionConfigured, resolveTenantAi, visionRead } from '../_shared/tenant-ai.ts'
import { qualificationPathOk } from '../_shared/storage-path.ts'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

const ALLOWED = new Set([
  'application/pdf', 'image/jpeg', 'image/png', 'image/heic', 'image/heif',
])
const MAX = 10 * 1024 * 1024

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}

serveWithSentry("worker-mobile-qualification-upload", async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders })
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)

  const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
  const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
  const admin = createClient(SUPABASE_URL, SERVICE_KEY)

  let form: FormData
  try { form = await req.formData() } catch { return json({ error: 'Invalid form data' }, 400) }

  const sessionToken = String(form.get('session_token') || '')
  const qualId = String(form.get('qualification_id') || '')
  const file = form.get('file') as File | null

  if (!sessionToken) return json({ error: 'session_token required' }, 400)
  if (!/^[0-9a-f-]{36}$/i.test(qualId)) return json({ error: 'qualification_id required' }, 400)
  if (!file) return json({ error: 'file required' }, 400)
  if (file.size > MAX) return json({ error: 'File too large (max 10MB)' }, 400)
  if (!ALLOWED.has(file.type)) return json({ error: 'File type not allowed' }, 400)

  // Resolve & authorise via the worker session token.
  const { data: meta, error: metaErr } = await admin.rpc(
    'worker_mobile_get_qualification_meta',
    { _session_token: sessionToken, _qualification_id: qualId },
  )
  if (metaErr) return json({ error: metaErr.message }, 401)
  const row = Array.isArray(meta) ? meta[0] : null
  if (!row?.tenant_id || !row?.employee_id) return json({ error: 'Qualification not found or not yours' }, 404)

  const safeName = file.name.replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 80)
  const path = `${row.tenant_id}/${row.employee_id}/${qualId}/${Date.now()}-${safeName}`

  const buf = new Uint8Array(await file.arrayBuffer())
  const { error: upErr } = await admin.storage
    .from('qualification-documents')
    .upload(path, buf, { contentType: file.type, upsert: false })
  if (upErr) {
    console.error('upload failed', upErr)
    return json({ error: 'Upload failed' }, 500)
  }

  // If there was a previous file, remove it - only from this worker's own folder (task #12 round 4: the old path comes
  // from the row, and the service role removes any path).
  if (row.document_url && row.document_url !== path && qualificationPathOk(row.document_url, row.tenant_id, row.employee_id)) {
    await admin.storage.from('qualification-documents').remove([row.document_url])
  }

  const { error: setErr } = await admin.rpc(
    'worker_mobile_set_qualification_document_url',
    { _session_token: sessionToken, _qualification_id: qualId, _document_url: path },
  )
  if (setErr) {
    console.error('set url failed', setErr)
    await admin.storage.from('qualification-documents').remove([path])
    return json({ error: setErr.message }, 500)
  }

  // Read the certificate (expiry / issue date / number) with the tenant's AI connection or the
  // platform key. Best-effort: the upload stands even when nothing can read it, and a manager ticks
  // the details off either way.
  let aiRead: Record<string, unknown> | null = null
  try {
    const isPdf = file.type === 'application/pdf'
    const conn = await resolveTenantAi(admin, row.tenant_id)
    if ((conn || platformVisionConfigured()) && buf.length <= 6 * 1024 * 1024) {
      let bin = ''
      for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000))
      const vr = await visionRead(conn, {
        prompt: 'You read Australian workforce certificates (first aid, CPR, NDIS worker screening, police check, WWCC, licences). ' +
          'Return ONLY a JSON object with keys: document (string, what it is), holder_name (string), number (string), ' +
          'issue_date (YYYY-MM-DD), expiry_date (YYYY-MM-DD), confidence (0-1). Use null for anything not clearly legible. No prose.',
        b64: btoa(bin), mediaType: file.type, isPdf, maxTokens: 400, label: 'qualification-read', svc: admin, tenantId: row.tenant_id,
      })
      if ('text' in vr && vr.text) {
        const m = vr.text.match(/\{[\s\S]*\}/)
        if (m) {
          const p = JSON.parse(m[0])
          const d = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null)
          aiRead = {
            document: typeof p.document === 'string' ? p.document.slice(0, 120) : null,
            holder_name: typeof p.holder_name === 'string' ? p.holder_name.slice(0, 120) : null,
            number: typeof p.number === 'string' ? p.number.slice(0, 60) : null,
            issue_date: d(p.issue_date), expiry_date: d(p.expiry_date),
            confidence: typeof p.confidence === 'number' ? p.confidence : null,
          }
          await admin.rpc('worker_mobile_set_qualification_ai_read', { _session_token: sessionToken, _qualification_id: qualId, _read: aiRead })
        }
      }
    }
  } catch (e) {
    console.error('qualification read failed', e)
  }

  return json({ ok: true, document_url: path, ai_read: aiRead })
})

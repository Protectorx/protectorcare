import { serveWithSentry } from "../_shared/sentry-edge.ts";
// Worker mobile: file an "Other document" (licence, car insurance, rego, visa, contract…) from the
// phone. Multipart form-data: `session_token`, `document_type`, `document_name`, `file`, optional
// `expiry_date` / `issued_date` (YYYY-MM-DD).
//
// The worker's PIN session is checked first, the file is checked by size, type and magic bytes, then
// stored in the private worker-documents bucket (its own, not the compliance-docs template bucket) under
// {tenant}/{employee}/worker-uploads/ (the storage quarantine trigger queues it for the AV scan), then worker_mobile_add_document records it as 'pending_review' and tells
// the managers. If recording fails the stored file is removed, and the error is returned — the phone
// never shows "filed" for something that wasn't.
import { createClient } from 'npm:@supabase/supabase-js@2'
import { platformVisionConfigured, resolveTenantAi, visionRead } from '../_shared/tenant-ai.ts'
import { checkWorkerDocument, isWorkerDocumentType, WORKER_DOCUMENT_BUCKET, workerDocumentError, workerDocumentPath } from '../_shared/worker-document.ts'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const BUCKET = WORKER_DOCUMENT_BUCKET
const ISO = /^\d{4}-\d{2}-\d{2}$/

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } })
}

serveWithSentry("worker-mobile-document-upload", async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders })
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)

  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)

  let form: FormData
  try { form = await req.formData() } catch { return json({ error: 'Invalid form data' }, 400) }
  const sessionToken = String(form.get('session_token') || '')
  const docType = String(form.get('document_type') || '')
  const docName = String(form.get('document_name') || '').trim()
  const expiry = String(form.get('expiry_date') || '')
  const issued = String(form.get('issued_date') || '')
  const file = form.get('file') as File | null

  if (!sessionToken) return json({ error: 'Your session has ended — sign in again.' }, 401)
  if (!isWorkerDocumentType(docType)) return json({ error: 'Choose what kind of document this is.' }, 400)
  if (docName.length < 2 || docName.length > 120) return json({ error: 'Give the document a name (2–120 characters).' }, 400)
  if ((expiry && !ISO.test(expiry)) || (issued && !ISO.test(issued))) return json({ error: 'Dates must be YYYY-MM-DD.' }, 400)
  if (!file) return json({ error: 'Choose a file to upload.' }, 400)

  // Session before touching storage.
  const { data: rows, error: sessErr } = await admin.rpc('worker_mobile_validate_session', { _session_token: sessionToken })
  const sess = Array.isArray(rows) ? rows[0] : null
  if (sessErr || !sess?.employee_id || !sess?.tenant_id) return json({ error: 'Your session has ended — sign in again.' }, 401)

  const buf = new Uint8Array(await file.arrayBuffer())
  const check = checkWorkerDocument({ size: buf.length, type: file.type }, buf)
  if ("error" in check) return json({ error: check.error }, 400)

  const path = workerDocumentPath(sess.tenant_id, sess.employee_id, check.ext, file.name || docName)
  const { error: upErr } = await admin.storage.from(BUCKET).upload(path, buf, { contentType: file.type, upsert: false })
  if (upErr) {
    console.error('document upload failed', upErr)
    return json({ error: 'Upload failed — try again.' }, 500)
  }

  // Best-effort read of the dates the worker didn't type, with the tenant's AI connection or the
  // platform key. A manager checks the details either way; nothing is filed as verified from this.
  let aiRead: Record<string, unknown> | null = null
  if ((!expiry || !issued) && buf.length <= 6 * 1024 * 1024) {
    try {
      const conn = await resolveTenantAi(admin, sess.tenant_id)
      if (conn || platformVisionConfigured()) {
        let bin = ''
        for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000))
        const vr = await visionRead(conn, {
          prompt: 'You read Australian identity, vehicle, insurance and employment documents. ' +
            'Return ONLY a JSON object with keys: document (string, what it is), holder_name (string), number (string), ' +
            'issue_date (YYYY-MM-DD), expiry_date (YYYY-MM-DD), confidence (0-1). Use null for anything not clearly legible. No prose.',
          b64: btoa(bin), mediaType: file.type, isPdf: check.ext === 'pdf', maxTokens: 400, label: 'worker-document-read', svc: admin, tenantId: sess.tenant_id,
        })
        if ('text' in vr && vr.text) {
          const m = vr.text.match(/\{[\s\S]*\}/)
          if (m) {
            const p = JSON.parse(m[0])
            const d = (v: unknown) => (typeof v === 'string' && ISO.test(v) ? v : null)
            aiRead = {
              document: typeof p.document === 'string' ? p.document.slice(0, 120) : null,
              issue_date: d(p.issue_date), expiry_date: d(p.expiry_date),
              confidence: typeof p.confidence === 'number' ? p.confidence : null,
            }
          }
        }
      }
    } catch (e) {
      console.error('document read failed', e)
    }
  }

  const { data: id, error: addErr } = await admin.rpc('worker_mobile_add_document', {
    _session_token: sessionToken, _document_type: docType, _document_name: docName, _file_path: path,
    _file_type: file.type, _file_size: buf.length, _issued_date: issued || null, _expiry_date: expiry || null, _ai_read: aiRead,
  })
  if (addErr || !id) {
    console.error('add document failed', addErr)
    const { error: rmErr } = await admin.storage.from(BUCKET).remove([path])
    if (rmErr) console.error('orphan cleanup failed', path, rmErr)
    return json({ error: workerDocumentError(addErr?.message ?? '') }, 400)
  }

  const { data: row } = await admin.from('document_compliance').select('expiry_date, issued_date').eq('id', id).maybeSingle()
  return json({ ok: true, id, expiry_date: row?.expiry_date ?? null, issued_date: row?.issued_date ?? null, ai_read: aiRead })
})

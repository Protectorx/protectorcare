import { serveWithSentry } from "../_shared/sentry-edge.ts";
import * as React from 'npm:react@18.3.1'
import { renderAsync } from 'npm:@react-email/components@0.0.22'
import { TEMPLATES } from '../_shared/transactional-email-templates/registry.ts'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, content-type',
}

// Renders all registered templates with their previewData.
// Gated by LOVABLE_API_KEY — only the Go API calls this.

serveWithSentry("preview-transactional-email", async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders })
  }

  // ── Production gate ──────────────────────────────────────────────
  // This function renders every transactional template (including
  // PII-rich ones) with seeded preview data and returns the full HTML.
  // It must not be reachable in production unless explicitly opted in.
  //
  // Two ways to enable:
  //   * ENVIRONMENT != "production"
  //   * ALLOW_EMAIL_PREVIEW == "true"
  const environment =
    Deno.env.get('ENVIRONMENT') ?? Deno.env.get('DENO_DEPLOYMENT_ENV') ?? 'production'
  const allowOverride = Deno.env.get('ALLOW_EMAIL_PREVIEW') === 'true'
  if (environment === 'production' && !allowOverride) {
    return new Response(JSON.stringify({ error: 'not_found' }), {
      status: 404,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  }

  // Dedicated preview API key so we can rotate it independently of
  // LOVABLE_API_KEY (which is also used for outbound sending — leaking
  // it via the preview surface used to also leak send capability).
  // Backwards-compat: fall back to LOVABLE_API_KEY when PREVIEW_API_KEY
  // isn't set, but log a warning so the operator notices.
  const previewKey = Deno.env.get('PREVIEW_API_KEY') ?? Deno.env.get('LOVABLE_API_KEY')
  if (!previewKey) {
    return new Response(
      JSON.stringify({ error: 'Server configuration error' }),
      {
        status: 500,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      }
    )
  }
  if (!Deno.env.get('PREVIEW_API_KEY')) {
    console.warn(
      'preview-transactional-email: PREVIEW_API_KEY not set; falling back to LOVABLE_API_KEY. Set PREVIEW_API_KEY to a dedicated value.'
    )
  }

  const authHeader = req.headers.get('Authorization')
  const token = authHeader?.replace(/^Bearer\s+/i, '')
  // Constant-time string comparison so wrong-key attempts don't leak
  // timing info about the secret length.
  const eq = (a: string, b: string) => {
    if (a.length !== b.length) return false
    let diff = 0
    for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
    return diff === 0
  }
  if (!token || !eq(token, previewKey)) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  }

  const templateNames = Object.keys(TEMPLATES)
  const results: Array<{
    templateName: string
    displayName: string
    subject: string
    html: string
    status: 'ready' | 'preview_data_required' | 'render_failed'
    errorMessage?: string
  }> = []

  for (const name of templateNames) {
    const entry = TEMPLATES[name]
    const displayName = entry.displayName || name

    if (!entry.previewData) {
      results.push({
        templateName: name,
        displayName,
        subject: '',
        html: '',
        status: 'preview_data_required',
      })
      continue
    }

    try {
      const html = await renderAsync(
        React.createElement(entry.component, entry.previewData)
      )
      const resolvedSubject =
        typeof entry.subject === 'function'
          ? entry.subject(entry.previewData)
          : entry.subject

      results.push({
        templateName: name,
        displayName,
        subject: resolvedSubject,
        html,
        status: 'ready',
      })
    } catch (err) {
      console.error('Failed to render template for preview', {
        template: name,
        error: err,
      })
      results.push({
        templateName: name,
        displayName,
        subject: '',
        html: '',
        status: 'render_failed',
        errorMessage: err instanceof Error ? err.message : String(err),
      })
    }
  }

  return new Response(JSON.stringify({ templates: results }), {
    status: 200,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
})

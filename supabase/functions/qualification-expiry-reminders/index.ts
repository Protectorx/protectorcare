import { serveWithSentry } from "../_shared/sentry-edge.ts";
/**
 * Daily reminder cron for qualification expiries.
 *
 * Status: SCAFFOLDED — actual email sending is GATED behind the per-tenant
 * `expiry_reminders_enabled` setting (default false) until Bundle D's email
 * pipeline ships. Until then this function logs to `email_send_log` for the
 * audit trail but never calls a real provider.
 *
 * Body: none. Triggered daily by pg_cron (or callable manually).
 */
import { createClient } from 'npm:@supabase/supabase-js@2'
import { isServiceRoleAuth } from '../_shared/service-auth.ts'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

serveWithSentry("qualification-expiry-reminders", async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders })

  // Cron/service-role only — this sweeps ALL tenants under the service role; a logged-in
  // user must not be able to trigger it (it previously had no auth gate at all).
  if (!isServiceRoleAuth(req)) {
    return new Response(JSON.stringify({ error: 'forbidden' }), {
      status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  }

  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  )

  const today = new Date()
  today.setUTCHours(0, 0, 0, 0)

  // Worker design: reminders at 90, 30 and 7 days before expiry (and on the day).
  const targets = [
    { offset: 90, label: '90_days' },
    { offset: 30, label: '30_days' },
    { offset: 7, label: '7_days' },
    { offset: 0, label: 'today' },
  ]

  const results: any[] = []

  for (const t of targets) {
    const target = new Date(today)
    target.setUTCDate(today.getUTCDate() + t.offset)
    const dateStr = target.toISOString().split('T')[0]

    const { data: quals, error } = await supabase
      .from('employee_qualifications')
      .select('id, qualification_type, expiry_date, employee_id, tenant_id')
      .eq('expiry_date', dateStr)
      .is('deleted_at', null)
    if (error) { console.error('query error', error); continue }
    if (!quals?.length) continue

    for (const q of quals as any[]) {
      const { data: emp } = await supabase
        .from('employees')
        .select('first_name:full_name, full_name, email, user_id')
        .eq('id', q.employee_id)
        .maybeSingle()
      if (!emp) continue

      const { data: settingsRow } = await supabase
        .from('tenant_settings')
        .select('settings')
        .eq('tenant_id', q.tenant_id)
        .maybeSingle()
      const enabled = Boolean((settingsRow?.settings as any)?.expiry_reminders_enabled)

      const when = t.label === 'today' ? 'today' : `in ${t.offset} days`

      // In-app reminder: the worker (web login) gets a notification; the phone app shows the same
      // reminder on Today from the qualification's expiry date.
      if (emp.user_id) {
        await supabase.rpc('_notify_user', {
          _tenant: q.tenant_id, _user: emp.user_id,
          _title: 'Document expiring', _msg: `Your ${String(q.qualification_type).replace(/_/g, ' ')} expires ${when}. Upload the renewal from your profile.`,
          _type: t.offset <= 7 ? 'warning' : 'info', _link: '/worker',
        }).then(() => {}, (e: unknown) => console.error('notify failed', e))
      }

      const recipient = emp.email
      if (!recipient) continue

      const subject = `${emp.full_name}'s ${q.qualification_type} expires ${when}`

      // NOTHING is actually sent: the email pipeline (Bundle D) is not built,
      // so there is no real send here regardless of the per-tenant flag. We log
      // every reminder to the audit trail as 'suppressed' and report sent:false
      // so we never claim a delivery that didn't happen. The reason distinguishes
      // a tenant who hasn't opted in from the pipeline simply not existing yet.
      const suppressReason = enabled
        ? 'email_pipeline_not_implemented'
        : 'feature_flag_disabled'

      await supabase.from('email_send_log').insert({
        message_id: `qual-expiry-${q.id}-${t.label}-${dateStr}`,
        template_name: 'qualification_expiry_reminder',
        recipient_email: recipient,
        status: 'suppressed',
        metadata: {
          qualification_id: q.id,
          tenant_id: q.tenant_id,
          target_label: t.label,
          subject,
          reason_if_suppressed: suppressReason,
        },
      })

      results.push({ qual_id: q.id, label: t.label, sent: false, suppressed: suppressReason })
    }
  }

  return new Response(JSON.stringify({ processed: results.length, results }), {
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
})

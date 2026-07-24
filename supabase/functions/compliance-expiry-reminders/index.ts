// Daily escalating reminders for expiring compliance documents (NDIS Worker Compliance Hub).
// Fires at 90 / 60 / 30 days before expiry, and on the expiry day itself. Enqueues real emails
// via the transactional queue (drained by process-email-queue). Deduped per doc+bucket+date by
// message_id so daily re-runs never double-send.
//
// Body: none. Triggered daily by pg_cron (or callable manually with the service-role key).
import { createClient } from "npm:@supabase/supabase-js@2";
import { serveWithSentry } from "../_shared/sentry-edge.ts";
import { isServiceRoleAuth } from "../_shared/service-auth.ts";

const SENDER_DOMAIN = "notify.prtcas.com.au";
const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const BUCKETS: { offset: number; label: string; urgency: string }[] = [
  { offset: 90, label: "90_days", urgency: "in 90 days" },
  { offset: 60, label: "60_days", urgency: "in 60 days" },
  { offset: 30, label: "30_days", urgency: "in 30 days" },
  { offset: 0, label: "expired", urgency: "today" },
];

serveWithSentry("compliance-expiry-reminders", async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  // Internal-only: this queues emails, so only the pg_cron job (which passes the service-role
  // key) may trigger it — not the public anon key. Shared verified-JWT claims check
  // (verify_jwt=true) — the previous exact-match against the env key 403'd every nightly
  // cron run (the vault key differs from the runtime env key).
  if (!isServiceRoleAuth(req)) {
    return new Response(JSON.stringify({ error: "forbidden" }), {
      status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const admin = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  );

  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);

  const tenantNames = new Map<string, string>();
  const getTenantName = async (tenantId: string): Promise<string> => {
    if (tenantNames.has(tenantId)) return tenantNames.get(tenantId)!;
    const { data } = await admin.from("tenants").select("name").eq("id", tenantId).maybeSingle();
    const name = (data?.name as string) || "ProtectorCare";
    tenantNames.set(tenantId, name);
    return name;
  };

  const results: unknown[] = [];

  for (const b of BUCKETS) {
    const target = new Date(today);
    target.setUTCDate(today.getUTCDate() + b.offset);
    const dateStr = target.toISOString().split("T")[0];

    // Documents whose expiry lands exactly on this bucket's date, that still block shifts.
    const { data: docs, error } = await admin
      .from("document_compliance")
      .select("id, tenant_id, employee_id, document_type, document_name, expiry_date, blocks_shifts")
      .eq("expiry_date", dateStr);
    if (error) { console.error("query error", error); continue; }
    if (!docs?.length) continue;

    for (const d of docs as Record<string, unknown>[]) {
      const employeeId = d.employee_id as string;
      const tenantId = d.tenant_id as string;
      const { data: emp } = await admin
        .from("employees")
        .select("full_name, email")
        .eq("id", employeeId)
        .maybeSingle();
      const recipient = emp?.email as string | undefined;
      if (!recipient) { results.push({ doc: d.id, bucket: b.label, skipped: "no_email" }); continue; }

      const tenantName = await getTenantName(tenantId);
      const docLabel = String(d.document_type ?? "document").replace(/_/g, " ");
      const name = (emp?.full_name as string) || "there";
      const isExpired = b.offset === 0;
      const subject = isExpired
        ? `Action needed: your ${docLabel} expires today`
        : `Reminder: your ${docLabel} expires ${b.urgency}`;
      const blockNote = d.blocks_shifts
        ? " Once it expires you cannot be rostered onto shifts until it is renewed."
        : "";
      const html =
        `<p>Hi ${name},</p>` +
        `<p>Your <strong>${docLabel}</strong> (${String(d.document_name ?? "")}) ` +
        `${isExpired ? "expires <strong>today</strong>" : `expires ${b.urgency}`} on ${String(d.expiry_date)}.${blockNote}</p>` +
        `<p>Please upload a renewed copy in your ${tenantName} worker portal to stay compliant.</p>`;
      const text =
        `Hi ${name}, your ${docLabel} (${String(d.document_name ?? "")}) ${isExpired ? "expires today" : `expires ${b.urgency}`} on ${String(d.expiry_date)}.` +
        `${blockNote} Please upload a renewed copy in your ${tenantName} worker portal.`;

      const messageId = `doc-expiry-${d.id}-${b.label}-${dateStr}`;
      const { error: enqErr } = await admin.rpc("enqueue_email", {
        queue_name: "transactional_emails",
        payload: {
          message_id: messageId,
          to: recipient,
          from: `${tenantName} <noreply@${SENDER_DOMAIN}>`,
          sender_domain: SENDER_DOMAIN,
          subject,
          html,
          text,
          purpose: "transactional",
          tenant_id: tenantId,
        },
      });
      if (enqErr) { console.error("enqueue error", enqErr); results.push({ doc: d.id, bucket: b.label, error: enqErr.message }); continue; }

      // Mark last reminder time (best-effort; the message_id dedupes the actual send).
      await admin.from("document_compliance").update({ reminder_sent_at: new Date().toISOString() }).eq("id", d.id as string);
      results.push({ doc: d.id, bucket: b.label, queued: true });
    }
  }

  return new Response(JSON.stringify({ processed: results.length, results }), {
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
});

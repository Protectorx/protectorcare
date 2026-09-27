import { serveWithSentry } from "../_shared/sentry-edge.ts";
/**
 * Sends the SMS part of the failed-payment grace notices (20260929090400).
 *
 * public.run_billing_grace_notices() (pg_cron "billing-grace-notices", hourly at :35) writes the in-app
 * notices, queues the emails, and records one 'pending' SMS row per company admin with a mobile
 * number. It then calls this function through pg_net. This function:
 *   1. claims pending SMS rows (billing_grace_pending_sms: at most 3 attempts per row, SKIP LOCKED);
 *   2. sends each through send-sms as an internal service caller (same opt-out list, rate limit,
 *      sms_logs record and Twilio status callbacks as every other SMS), with an idempotency key per notice
 *      so a retry never texts twice;
 *   3. records the outcome truthfully (record_billing_grace_sms): 'sent' means Twilio accepted it, not
 *      that it was delivered.
 * Service-role callers only. An RPC error is a 500, never an empty success.
 */
import { createClient } from "npm:@supabase/supabase-js@2";
import { invokeInternalFunction, isServiceRoleAuth } from "../_shared/service-auth.ts";
import { smsOutcome, type SendSmsInvoke } from "../_shared/billing-grace-sms.ts";

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

serveWithSentry("billing-grace-sms", async (req) => {
  if (req.method !== "POST") return json(405, { error: "method_not_allowed" });
  if (!isServiceRoleAuth(req)) return json(403, { error: "forbidden" });

  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data: rows, error } = await admin.rpc("billing_grace_pending_sms", { _limit: 50 });
  if (error) {
    console.error("billing_grace_pending_sms failed", error.message);
    return json(500, { error: "claim_failed", detail: error.message });
  }

  const counts: Record<string, number> = { sent: 0, suppressed: 0, failed: 0, pending: 0 };
  const recordErrors: string[] = [];
  for (const row of (rows ?? []) as Array<{ id: string; tenant_id: string; recipient: string; message: string; attempts: number }>) {
    const res = await invokeInternalFunction<SendSmsInvoke["data"]>(admin, "send-sms", {
      to: row.recipient,
      message: row.message,
      tenant_id: row.tenant_id,
      triggered_by: "billing_grace",
      idempotency_key: `billing-grace-${row.id}`,
    });
    const outcome = smsOutcome(res as SendSmsInvoke);
    counts[outcome.status] = (counts[outcome.status] ?? 0) + 1;
    const { error: recErr } = await admin.rpc("record_billing_grace_sms", { _id: row.id, _status: outcome.status, _detail: outcome.detail });
    if (recErr) recordErrors.push(`${row.id}: ${recErr.message}`);
  }

  if (recordErrors.length) {
    console.error("record_billing_grace_sms failed", recordErrors);
    return json(500, { error: "record_failed", detail: recordErrors.slice(0, 5), counts });
  }
  return json(200, { claimed: (rows ?? []).length, ...counts });
});
